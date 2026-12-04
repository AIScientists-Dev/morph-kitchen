"""The dish model on a CPU: load, generate, repair, predict_outcome, encode/decode.

Needs only numpy and onnxruntime. The model takes one token at a time and passes its attention cache in and out,
so a dish costs one small step per token. A grammar (model/vocab.json) says which token may follow which; sampling
only ever picks a token the grammar allows, so every script the model writes can be read back as steps.

Three tasks share one network, told apart by the first token of the sequence:
    <gen> TAGS <script> STEPS <end>                               write a script for the tags
    <fix> TAGS <bad> STEPS <fault> V_x <good> STEPS <end>          name what went wrong and write a repaired script
    <out> TAGS <script> STEPS <outcome> V_x SEV_n LIQ_b THK_b SALT_b (ITEM I_x DONE_b BRN_b)* <end>
                                                                  predict how the dish turns out
"""
import json, os
import numpy as np
from .safety import short_of_heat

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_MODEL_DIR = os.path.normpath(os.path.join(HERE, '..', '..', 'model'))
EGG_FORMS = {'egg': ['egg_custard', 'whole_egg'], 'noodles': ['fresh_noodles']}      # forms that count as the base ingredient


class Grammar:
    """The script grammar as two tables over (state, token): allowed, and the state it leads to."""

    def __init__(self, g):
        self.vocab = g['vocab']; self.id = {t: i for i, t in enumerate(self.vocab)}; V = len(self.vocab)
        rules = g['grammar']; states = list(rules) + ['END']; self.st = {s: i for i, s in enumerate(states)}
        self.ok = np.zeros((len(states), V), bool); self.nxt = np.zeros((len(states), V), np.int64)
        cls = g['classes']; start_rules = rules['S0']

        def allow(a, c, b):
            for t in cls.get(c, []): self.ok[self.st[a], t] = True; self.nxt[self.st[a], t] = self.st[b]
        for a, tr in rules.items():
            if tr.get('free') or a == 'S0':      # a state marked free also accepts whatever starts a new step, or the end
                for c, b in start_rules.items(): allow(a, c, b)
                self.ok[self.st[a], self.id['<end>']] = True; self.nxt[self.st[a], self.id['<end>']] = self.st['END']
            for c, b in tr.items():
                if c != 'free': allow(a, c, b)
        self.main = set(cls.get('IMAIN', [])); self.food = set(cls.get('IF', [])); self.liquid = set(cls.get('IA', []))
        self.secs = np.array([float(t[2:]) if t.startswith('S_') else 0.0 for t in self.vocab]); self.is_s = np.array([t.startswith('S_') for t in self.vocab])
        self.limited = np.array([t.startswith('I_') or t.startswith('PAN_') for t in self.vocab])
        self.naming = {self.st[s] for s in ('A1', 'G1', 'P1', 'Q1', 'W1')}      # states whose next token names an ingredient being added
        self.base = {self.id['I_' + v]: self.id['I_' + b] for b, vs in EGG_FORMS.items() for v in vs}

    def valid(self, ids):
        s = self.st['START']
        for t in ids:
            if not self.ok[s, t]: return False
            s = self.nxt[s, t]
        return bool(self.ok[s, self.id['<end>']])

    def prompt_mask(self, tag_ids):
        """Ingredients and pans the tags allow: only what is listed after HAVE, only the vessels listed."""
        m = ~self.limited.copy()
        for t in tag_ids:
            n = self.vocab[t]
            if n.startswith('I_'):
                m[t] = True
                for v in EGG_FORMS.get(n[2:], []): m[self.id['I_' + v]] = True
            if n.startswith('VES_'): m[self.id['PAN_' + n[4:]]] = True
        if not m[list(self.food)].any(): m[[self.id[x] for x in ('ADD', 'GARNISH', 'CUT')]] = False
        if not m[list(self.liquid)].any(): m[[self.id[x] for x in ('POUR', 'DRESS', 'WITH')]] = False
        return m


class DishModel:
    """dm = DishModel(); scripts = dm.generate(tags, n=8). Tags are token strings (see tags.tags_to_tokens)."""

    def __init__(self, model_dir=None, int8=True, threads=1):
        import onnxruntime as ort
        d = model_dir or DEFAULT_MODEL_DIR
        self.cfg = json.load(open(os.path.join(d, 'config.json')))
        self.gr = Grammar(json.load(open(os.path.join(d, 'vocab.json')))); self.vocab = self.gr.vocab; self.id = self.gr.id
        so = ort.SessionOptions(); so.intra_op_num_threads = threads; so.log_severity_level = 3
        f = self.cfg['files']['int8' if int8 else 'fp32']
        self.sess = ort.InferenceSession(os.path.join(d, f), so, providers=['CPUExecutionProvider'])
        L, H, dm = self.cfg['layers'], self.cfg['heads'], self.cfg['width']; self._empty = np.zeros((L, 1, H, 0, dm // H), np.float32)

    # ---- tokens ------------------------------------------------------------------------------------------------------------
    def encode(self, tokens):
        """token strings -> ids (raises KeyError on a token the model does not know)"""
        return [self.id[t] for t in tokens]

    def decode(self, ids):
        return [self.vocab[i] for i in ids]

    # ---- one step of the network ---------------------------------------------------------------------------------------------
    def _feed(self, ids, k=None, v=None):
        k = self._empty if k is None else k; v = self._empty if v is None else v; lg = None
        for t in ids: lg, k, v = self.sess.run(None, {'token': np.array([[t]], np.int64), 'keys': k, 'values': v})
        return lg[0].astype(np.float64), k, v

    def _sample(self, prompt, n, temperature, constraints, rng, max_new, fix=False):
        gr = self.gr; END = self.id['<end>']; lg0, k0, v0 = self._feed(prompt); pm = gr.prompt_mask(prompt); names = [self.vocab[t] for t in prompt]
        need0 = {t for t in prompt if t in gr.main}
        budget0 = next((60.0 * float(x[5:]) for x in names if x.startswith('TIME_') and x != 'TIME_max'), 1e9)
        deep = 'METH_deep' in names; steam = 'METH_steam' in names; outs = []
        is_v = np.array([t.startswith('V_') for t in self.vocab])
        for _ in range(n):
            lg, k, v, state, out, need, budget = lg0, k0, v0, gr.st['START'], [], set(need0), budget0; stage = 0 if fix else 2
            while len(out) < max_new + 3:
                if stage == 0: ok = is_v.copy()
                elif stage == 1: ok = np.zeros(len(self.vocab), bool); ok[self.id['<good>']] = True
                else:
                    ok = gr.ok[state] & pm
                    if not fix and constraints:
                        ok = ok.copy()
                        if 'cover' in constraints and need: ok[END] = False      # every main ingredient given must be used before the end
                        if 'time' in constraints: ok &= ~gr.is_s | (gr.secs <= budget + 1e-6); ok[self.id['WAIT']] &= budget >= 5
                        if 'meth' in constraints: ok[self.id['FRYING']] &= deep; ok[self.id['RACK']] &= steam
                        if 'safe' in constraints and (ok[END] or ok[self.id['SERVE']]) and len(out) < max_new and short_of_heat(self.decode(out)):
                            ok[END] = False; ok[self.id['SERVE']] = False      # a safety food has not had enough heat yet: keep cooking
                    if len(out) >= max_new and gr.ok[state][END]: ok = np.zeros_like(ok); ok[END] = True
                    if not ok.any(): break
                x = np.where(ok, lg, -1e30)
                if temperature > 0: p = np.exp((x - x.max()) / temperature); p /= p.sum(); t = int(rng.choice(len(p), p=p))
                else: t = int(x.argmax())
                out.append(t)
                if stage < 2: stage += 1
                else:
                    if state in gr.naming: need.discard(gr.base.get(t, t))
                    budget -= gr.secs[t]; state = gr.nxt[state, t]
                    if state == gr.st['END']: break
                lg, k, v = self._feed([t], k, v)
            outs.append(out)
        return outs

    def _tag_ids(self, tags):
        tags = [t for t in tags if t not in ('<gen>', '<fix>', '<out>', '<script>')]; return self.encode(tags)

    # ---- the three tasks -------------------------------------------------------------------------------------------------------
    def generate(self, tags, n=8, temperature=0.5, constraints=('cover', 'time', 'meth', 'safe'), seed=None, max_new=300):
        """Write n scripts for the tags. Constraints: cover (use every main ingredient given), time (stay within the time tag),
        meth (deep-fry or steam only when tagged), safe (do not finish while a safety food has had too little heat; see safety.py).
        Returns lists of token strings (the steps, without <end>); a script that hit the length
        limit without ending is returned with a trailing '<cut>' marker so the caller can drop it."""
        rng = np.random.default_rng(seed); prompt = [self.id['<gen>']] + self._tag_ids(tags) + [self.id['<script>']]
        res = []
        for o in self._sample(prompt, n, temperature, tuple(constraints or ()), rng, max_new):
            s = self.decode(o); res.append(s[:-1] if s and s[-1] == '<end>' else s + ['<cut>'])
        return res

    def repair(self, script, tags, temperature=0.0, seed=None, max_new=300):
        """Name what is most likely wrong with a script and write a repaired one: {'fault': key, 'script': tokens}."""
        rng = np.random.default_rng(seed); prompt = [self.id['<fix>']] + self._tag_ids(tags) + [self.id['<bad>']] + self.encode(script) + [self.id['<fault>']]
        o = self.decode(self._sample(prompt, 1, temperature, (), rng, max_new, fix=True)[0])
        body = o[2:]; ended = bool(body) and body[-1] == '<end>'
        return {'fault': o[0][2:] if o else None, 'script': body[:-1] if ended else body + ['<cut>']}

    def predict_outcome(self, script, tags):
        """How the dish is likely to turn out, as the model guesses it (no simulator involved):
        {'verdict', 'severity', 'pass_prob', 'liquid', 'thickness', 'salt', 'items': [{'ingredient', 'done', 'brown'}]}.
        Bins are small integers (see data/outcome_bins.json for what each step means). pass_prob is the model's probability
        that nothing serious goes wrong (severity 0 or 1)."""
        V = self.vocab; ids = [self.id['<out>']] + self._tag_ids(tags) + [self.id['<script>']] + self.encode(script) + [self.id['<outcome>']]
        lg, k, v = self._feed(ids)
        pick = lambda lg, pre: max((i for i, t in enumerate(V) if t.startswith(pre)), key=lambda i: lg[i])
        verdict = pick(lg, 'V_'); lg, k, v = self._feed([verdict], k, v)
        p = np.exp(lg - lg.max()); p /= p.sum(); pass_prob = float(p[self.id['SEV_0']] + p[self.id['SEV_1']])
        sev = pick(lg, 'SEV_'); seq = [verdict, sev]; lg, k, v = self._feed([sev], k, v); out = {}
        for key, pre in (('liquid', 'LIQ_'), ('thickness', 'THK_'), ('salt', 'SALT_')):
            t = pick(lg, pre); out[key] = int(V[t].split('_')[1]); seq.append(t); lg, k, v = self._feed([t], k, v)
        used = {self.id[t] for t in script if t.startswith('I_')}; used |= {self.gr.base.get(t, t) for t in used}
        mains = [t for t in used if t in self.gr.main]; items = []
        for _ in range(6):
            if not mains: break
            if lg[self.id['<end>']] >= lg[self.id['ITEM']]: break
            lg, k, v = self._feed([self.id['ITEM']], k, v); ing = max(mains, key=lambda i: lg[i]); mains.remove(ing)
            lg, k, v = self._feed([ing], k, v); d = pick(lg, 'DONE_'); lg, k, v = self._feed([d], k, v); b = pick(lg, 'BRN_'); lg, k, v = self._feed([b], k, v)
            items.append({'ingredient': V[ing][2:], 'done': int(V[d].split('_')[1]), 'brown': int(V[b].split('_')[1])}); seq += [self.id['ITEM'], ing, d, b]
        return {'verdict': V[verdict][2:], 'severity': int(V[sev][4:]), 'pass_prob': round(pass_prob, 4), **out, 'items': items, 'tokens': self.decode(seq)}

    def valid(self, script):
        try: return self.gr.valid(self.encode(script))
        except KeyError: return False
