<div align="center">

<img src="assets/banner.svg" alt="魔幻厨房 Morph Kitchen：一个 10 MB 的开源模型，根据你家里有什么写出一步步的做菜脚本；以及一套会随着烹饪变化的开源 3D 食材模型" width="860">

[![license](https://img.shields.io/badge/代码_·_权重_·_skill-MIT-2f8f57?style=flat-square)](LICENSE)
&nbsp;[![assets](https://img.shields.io/badge/3D_素材-CC_BY_4.0-2f8f57?style=flat-square)](library/LICENSE)
&nbsp;![model](https://img.shields.io/badge/模型-10_MB，CPU_或浏览器里跑-2f8f57?style=flat-square)
&nbsp;![pieces](https://img.shields.io/badge/3D_食材模型-115_种-1c1a15?style=flat-square)
&nbsp;![languages](https://img.shields.io/badge/菜谱-中文_·_English-555?style=flat-square)
&nbsp;[![stars](https://img.shields.io/github/stars/AIScientists-Dev/morph-kitchen?style=flat-square&color=1c1a15)](https://github.com/AIScientists-Dev/morph-kitchen/stargazers)

[English](README.md) · [在线演示](examples/web/index.html) · [食材模型图库](library/index.html) · [Morph Class](https://morphclass.com)

</div>

**魔幻厨房（Morph Kitchen）** 包括三样东西：

1. **一个 10 MB 的开源模型**：告诉它家里有什么、有多少时间，它写出一步步的做菜脚本。在笔记本 CPU 上一道菜不到一秒，也能在浏览器里跑。
2. **一个 skill**：让任何大模型助手来驱动它：把一句话变成模型的标签，运行模型，检查结果，用中文或英文讲清做法，再画出这盘菜。
3. **一套开源的 3D 食材模型，共 115 种**：每种有几种切法、生和熟两层颜色、烹饪时的形变，另附一个简短的 three.js 材质，用五个数字把任何一块食材从生调到熟再到焦。

它由 MorphMind 制作（我们也做 [Morph Class](https://morphclass.com)），目的是帮大家把菜做得好一点，也看懂做菜背后的道理。

> [!WARNING]
> **菜谱是一个小模型写的，会出错。** 对没见过的菜，第一次写对的大约只有三分之一。工具包按普通的厨房常识加了安全检查（鸡鸭、猪肉、肉末、鱼虾、鸡蛋和四季豆，按切的大小必须加热够时间），找不到安全的做法时就不给菜谱。即便如此，这也不是食品安全的保证。肉、蛋、豆角一定要熟透，有温度计就用上，过敏原请自己检查。小朋友请和大人一起做。

## 看看效果

一句大白话的要求、模型写的做法、以及根据做法画出的这盘菜。这是真实输出，来自 [`test-results/`](test-results/cli_10_requests.txt) 里的十个测试请求之一；那十个里有两个因为不安全被拒绝了。

<img src="assets/see-it-work-zh.png" alt="排骨和玉米，炖个汤，四个人：做法和盘子" width="860">

四种食材，每种从生到焦的五个样子，由五个数字控制（熟度、上色、焦黑、酱汁、光泽）：

<img src="assets/raw-to-burnt.png" alt="番茄、炒蛋、西兰花、五花肉，各自从生到焦" width="640">

## 为什么做这个

我们做互动的做菜课，背后有一个烹饪模拟器，检查学生的每一步。我们想知道，一个很小的模型单靠自己能走多远：没有模拟器，没有服务器，只有模型，跑在笔记本或浏览器里。于是从零训练了一个，教它三件事：写菜谱、修一个做坏了的菜谱、猜一道菜会做成什么样。

它有时候做得对，出错的方式也有意思，所以拿出来分享。想用它做菜的可以用；研究小型结构化模型的、做 3D 美食场景的，可以拿走模型、检查规则和食材模型。模拟器本身不开放，它用在 [Morph Class](https://morphclass.com) 的厨房里。

## 效果到底怎样

“做得好”的意思是：做得成、没有真正的毛病，用上了给的主料、没用没给的，时间够，做法对。我们在 25 道模型没见过的菜上测，每道写 16 份，跑三遍，每个结果都用我们内部的模拟器来判（模拟器不在这个仓库里）：

| 怎么选出一份 | 最后做得好的菜 | 给出去的不安全或没熟的菜谱 |
|---|---|---|
| 只写一份，不检查 | 约 31% | 没统计 |
| 本工具包的早先版本（没有安全规则，旧模型） | 约 45% | 75 份里 9 份 |
| **现在发布的版本（安全规则打开）** | **约 29%** | **58 份里 0 份**（75 道里拒绝了 17 道） |
| 我们的模拟器从同样的 16 份里挑 | 约 84% | 它本身就是裁判 |

安全规则是拿“做得好”换“安全”：现在大约每四道菜里有一道，工具包会说“没找到安全的做法”，而不是给出一份有风险的。给出菜谱时，模拟器判为做得好的约占 38%。只有 25 道菜，几个百分点的差别属于噪声。和训练菜谱接近的菜，效果好得多。

## 安装

```bash
git clone https://github.com/AIScientists-Dev/morph-kitchen
cd morph-kitchen
pip install numpy onnxruntime
```

## 使用

```bash
python examples/cook.py "有五花肉，想吃红烧的，时间不赶"
python examples/cook.py "Quick dinner for one: eggs, spinach, garlic. Ten minutes." --no-llm
python -m http.server 8000             # 然后打开 http://localhost:8000/examples/web/index.html
```

设置了 `ANTHROPIC_API_KEY` 时，由参考的大模型适配器来读你的话，对随口的说法和模型不认识的食材处理得更好（我们测试时每次约 0.006 美元）。没有 key 就按关键词读。助手也可以自己写好标签，用 `--tags '{...}'` 传进来，见 [`skill/SKILL.md`](skill/SKILL.md)。

## 3D 食材模型

<img src="assets/library-pieces.png" alt="115 种食材模型中的 16 种" width="860">

[`library/`](library/) 里有 115 种食材，每种一个小 `.glb`，带它的各种切法（共 464 种）和有名字的形变（`cook` 熟、`slump` 塌、`shrink` 缩、`wilt` 蔫、`limp` 软、`curl` 卷、`dry` 干、`sheet` 摊成片、`clump` 结块），生、熟两张颜色图和一张预览图。[`library/catalog.json`](library/catalog.json) 列出每一种的中英文名、类别、切法、毫米尺寸、三角面数、颜色层和形变。[`library/state-material.js`](library/state-material.js) 是一个简短的 three.js 材质，用五个数字从生调到熟，再加上色、焦黑、酱汁和光泽。用 http 打开 [`library/index.html`](library/index.html)，可以在转台上看任何一种、拖动滑块、下载 `.glb`。

许可见 [`library/LICENSE`](library/LICENSE)。使用时请注明 “Morph Kitchen by MorphMind” 并附上 https://morphclass.com 的链接。

## 厨房翻车现场

模型在任何检查之前写出的真实版本，由工具包画出来，配上我们模拟器的判定：

<img src="assets/kitchen-disasters.png" alt="四盘翻车：烧焦的番茄炒蛋、没熟的排骨汤、油冒烟的西兰花牛肉、嚼不动的红烧肉" width="860">

前三盘，模型自己的结果预测也说出了同样的毛病。第二盘这种，工具包的安全检查不会放行。

## 改成你自己的

- **换一个大模型**：`request_to_tags(request, llm)` 接受任何 `llm(system, user, schema) -> dict` 的函数。
- **规则更严或更松**：安全规则就是 [`python/dishkit/safety.py`](python/dishkit/safety.py) 里的几行，[`js/dishkit.js`](js/dishkit.js) 里有同样一份。
- **自己的摆盘**：[`viewer/plate.js`](viewer/plate.js) 按简单的规则摆放食材，盘子、摆法、食材集都可以换。
- **只用食材模型**：`library/` 可以放进任何 three.js、Blender 或游戏项目。

## 怎么做到的

模型是一个只有解码器的 transformer（1023 万参数，8 层，宽 320，词表 428 个 token），从零在做菜脚本上训练。脚本写成 token：锅、火候、翻炒、下料、倒入、等待、切法和用量。有一套语法保证它写出的每个脚本都能读成步骤。同一个网络做三件事，由第一个 token 区分：按标签写脚本、修一个做坏的脚本、猜结果。工具包写 16 份，把违反安全规则或漏了主料的放到一边，让模型修那些不安全的，再挑模型最有把握的一份。细节见 [`MODEL_CARD.md`](MODEL_CARD.md) 和 [`model/TOKENS.md`](model/TOKENS.md)。

## 仓库里有什么、没有什么

有：模型（ONNX，32 位和 8 位）、Python 和浏览器代码、安全检查、读请求的适配器、skill、摆盘查看器、浏览器演示、115 种食材模型和图库、我们的测试输出。没有：给训练数据打标签、算出上面这些数字的烹饪模拟器和裁判，数据生成器，以及制作食材模型的工具。`verify(script, tags)` 是一个预留给在线检查服务的空接口，现在回答 “not configured”。

## 去完整的厨房

想在完整的厨房里一步步动手做、由真正的模拟器检查每一步，请去 **[Morph Class](https://morphclass.com)**。

如果它帮你做成了一道菜或一个作品，给仓库点个星，能让更多人找到它。

## 致谢与许可

- 训练用的菜谱来自 **[HowToCook](https://github.com/Anduin2017/HowToCook)**（The Unlicense）。早先的模型还用了几份 Wikibooks Cookbook 的菜谱（CC BY-SA），现在发布的模型已去掉它们重新训练。
- 浏览器部分用了 [three.js](https://threejs.org) 和 [ONNX Runtime Web](https://onnxruntime.ai)，都是 MIT 许可。
- 代码、skill 和模型权重：MIT（[`LICENSE`](LICENSE)）。食材模型：[`library/LICENSE`](library/LICENSE)。

魔幻厨房由 MorphMind 制作 · [morphclass.com](https://morphclass.com)
