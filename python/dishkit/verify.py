"""Optional: a hosted checker. Not needed to use the kit, and not configured by default.

verify(script, tags) -> {'configured': bool, 'verdict': str or None, 'severity': int or None, 'message': str}

Today it always answers "not configured". The interface exists so that a hosted checking service, if one is offered later,
can be plugged in with set_verifier(fn) without any other change to the kit. Nothing in this file talks to a network.
"""
_VERIFIER = None


def set_verifier(fn):
    """fn(script_tokens, tag_tokens) -> {'verdict': str, 'severity': int, 'message': str}; None switches it off again."""
    global _VERIFIER
    _VERIFIER = fn


def verify(script, tags):
    if _VERIFIER is None:
        return {'configured': False, 'verdict': None, 'severity': None, 'message': 'not configured: no hosted checker is set up; the kit chose with the model and open checks only'}
    r = _VERIFIER(list(script), list(tags))
    return {'configured': True, 'verdict': r.get('verdict'), 'severity': r.get('severity'), 'message': r.get('message', '')}
