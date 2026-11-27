# 内容呈现与理解：给 AI 回复呈现与图表 mod 的设计依据

- 日期：2026-11-27
- 用途：(1) 写系统提示里的「呈现规则」；(2) 决定图表 mod 下一步支持哪些可视化 / 呈现形式
- 方法：WebSearch / WebFetch 共 37 次调用。关键结论尽量追到论文出处（DOI / 出版社 / arXiv）；只读到摘要或二手转述的，在条目里写明
- 置信度：**高** = 有元分析或多次独立重复；**中** = 有实证，但样本、情境有限，或从理论推到「AI 回复」这一步是推断；**低** = 单个小样本、预印本、厂商自测，或只看到摘要片段

---

## 1. 一页结论：AI 回复呈现规则（15 条）

| # | 规则（可直接改写进系统提示） | 依据（理论 + 出处） | 置信度 |
|---|---|---|---|
| R1 | **结论先行**：第一句直接回答问题或给出结论，然后再展开理由和细节。 | 扫读研究：读者先看顶部，再顺着左侧往下扫（F 型、层饼型，NN/g 2017）。前组织者（Ausubel）：先给框架，元分析效应 d≈0.2–0.4（Luiten 1980；Stone 1983；Hattie 汇总 d=0.41）。Datawrapper 的规范是「标题写结论」。 | 中高 |
| R2 | **结构提示要按需加**：回复超过约 3 段，或包含多个子主题时，才加小标题；短回答不加标题，也不加分隔线。 | 信号原则元分析：保持 g=0.53，迁移 g=0.33，文内信号（标题、加粗）对保持 g=0.71（Schneider 等 2018）。Lorch 1989 的综述结论一致。层饼型扫读要靠小标题才能成立（NN/g 2017）。另一面：过度格式化会抬高偏好分，但不等于更好懂（Zhang 等 ACL 2025）。OpenAI 2026-06 也把默认模型改成格式「少一些模板化、更克制」。 | 高（信号有效）/ 中（「3 段」是经验阈值） |
| R3 | **强调要少而准**：加粗只用于关键结论或关键术语，每段最多 1 处；不要整句、整段加粗。 | 信号只能提升「被标出的那部分」的记忆，未标出的部分得不到好处（Lorch 1989）。预注意特征要靠「少数目标与背景有差异」才突出（Healey & Enns 2012）。显著但与任务无关的特征会把注意力引走（Hegarty 2011）。 | 中 |
| R4 | **列表和段落分工**：并列项、步骤、条件、清单用列表；因果推理、权衡、解释「为什么」用连贯的段落，并写出连接词（因为、所以、但是）。 | 对离散信息，列表的理解和回忆优于段落（Seki & Akahori 1994；Morrow 等 1998，后者见于老年人用药说明）。建构-整合模型和连贯性研究表明，局部连贯（句间衔接）对先备知识少的读者很关键（Kintsch 1988；McNamara 等 1996）。把推理链拆成碎列表会丢掉连接词。2026 年的小样本研究里，有参与者反馈「大量列表让人难以保持注意」（Aura，arXiv 2608.24224，只读到摘要和片段）。 | 中 |
| R5 | **每块 3–5 个要点**：一个列表或一组并列项超过约 5 条时，先分组，再给每组加小标题。 | 工作记忆约 4±1 个组块（Cowan 2001）。分段原则元分析：分段对保持和迁移都有小到中等的正效应，并降低认知负荷（Rey 等 2019）。 | 中（容量结论为高；「列表条数」是推断） |
| R6 | **删掉无关内容**：不写客套、复述问题、空泛的总结段、「有趣但无关」的背景故事。 | 诱人细节效应（seductive details）元分析 g=−0.33（Sundararajan & Adesope 2020）。一致性原则在 Mayer 实验室数据里 d=0.86（Mayer 2024）。独立元分析认为 Mayer 系列的整体效应更温和（g=0.37），但「去除诱人细节」仍属效应最大的几类之一（Educational Research Review 2025）。 | 高 |
| R7 | **图文不要互相复述**：图表旁的文字不逐个念图里的数，只说图要传达的结论，以及应该看哪里。 | 冗余原则（Mayer 2024 的原则清单）。Datawrapper 把标题、描述、注释的分工写进了规范（标题 = 主要发现，注释 = 指出关键点）。 | 中 |
| R8 | **图文紧邻、直接标注**：说明图的那句话紧挨着图；图内关键点直接标注，少用远处的图例。 | 空间邻近元分析 g=0.63，58 组比较（Schroeder & Cenkci 2018）。Gestalt 邻近原则：离得近 = 属于同一组（NN/g）。 | 高 |
| R9 | **按任务选表示**：比较离散类别用柱状图或表；看趋势用折线；查精确值、多属性对比用表；流程和顺序用编号步骤或流程图；精确比较时不要用角度或面积编码（饼图、气泡）。 | 编码精度排序：位置 > 长度 > 角度 > 面积（Cleveland & McGill 1984；Heer & Bostock 2010 众包复现）。柱对应离散比较、线对应趋势（Zacks & Tversky 1999）。认知契合：空间型任务用图，符号型任务用表（Vessey 1991）。 | 高（感知排序）/ 中（认知契合在混合任务上有争议） |
| R10 | **按读者水平调节**：从用户的措辞判断水平。新手给定义、背景、例子和更连贯的解释；专家给精简版，省掉铺垫。判断不准时，正文写精简版，背景放进可折叠区。 | 专长反转效应元分析（Tetzlaff 等 2025）：效应可靠但**不对称**，给新手补辅助的收益，大于给专家去掉冗余的收益。反向连贯效应：高知识读者读低连贯文本反而理解更深（McNamara 等 1996）。 | 高（效应）/ 中（落地方式） |
| R11 | **长度由信息量决定**：不要用加长或加格式来显得可靠；对结论的把握程度要明说（「确定」「可能」「未核实」）。 | 解释越长，用户对 LLM 答案的信心越高，但准确率并不随之提高；用不确定性措辞校准后，信心与真实准确率的差距缩小（Steyvers 等，Nature Machine Intelligence 2025）。人类和 LLM 评审都偏好列表、加粗和长回答（LMSYS 2024；Zhang 等 2025）。 | 高 |
| R12 | **长内容渐进展开**：先给 3–5 行摘要，推导、原始数据、边缘情况放进可折叠的详情。 | 分段原则（Rey 等 2019）、专长反转（同 R10）。2026 年 IJHCS 的生成式 AI 探索式搜索研究里，56% 的参与者首选「渐进展开 + 高主动性」条件（只读到摘要级转述，正文未能打开）。 | 中 |
| R13 | **以「看懂」为目标，不以「看起来专业」为目标**：格式和流畅度会让人「觉得懂了」「觉得可信」，但不保证真懂。评估回复质量时要测理解，不要只测满意度。 | 流畅性错觉：讲得流畅的讲者让学生自评学得更多，实际学得并不更多（Carpenter 等 2013）。易读的字色让陈述更容易被判为真（Reber & Schwarz 1999）。2026 年的 RCT 中，纯文本聊天机器人被评为比教材检索工具更吸引人、更好用，测验成绩却最低；图文版测验成绩和体验都最好（Taneja 等，arXiv 2604.02221）。用户偏好的推理呈现格式，不一定是让决策校准更好的格式（Graphionale，arXiv 2608.27932）。 | 高 |
| R14 | **不按「学习风格」定制**：不要因为用户自称「视觉型」才给图；图文结合对所有人都有帮助，用不用图由内容类型决定（R9）。 | 学习风格「匹配假说」缺乏支持（Pashler 等 2008）。多媒体原则：文字加相关图优于纯文字（Mayer 2024）。 | 高 |
| R15 | **图表标题写结论，并标出看点**：例如「2025 年后营收下降 30%」，不写「营收趋势」；用颜色或标注突出与问题相关的那条线、那个点，其余用中性色。 | Datawrapper 规范；Hegarty 2011 关于「让任务相关特征最显著」的论述；信号原则（同 R2）。 | 中 |

**给系统提示编写者的一句话总结**：先结论，后展开；结构按需，强调要少；离散的东西用列表，推理用段落；图表放在合适位置，并写清看点；长度和格式服从理解，不为了显得专业或可信而加长、加格式。

---

## 2. 理论与证据

### 2.1 认知科学：阅读理解、图式与图表理解（重点）

#### 2.1.1 建构-整合模型与情境模型（Kintsch）

- **结论**：读者理解文本分两步。先自下而上激活词义、组成命题、产生联想，这一步不受语境约束（建构）；再通过扩散激活把相关项整合成连贯的网络（整合）（Kintsch 1988，*Psychological Review* 95(2):163–182，[DOI](https://doi.org/10.1037/0033-295X.95.2.163)）。理解有三个层次：表层文字、文本基础（命题）、情境模型（读者对「文中所描述情境」的心理表征）。情境模型的概念来自 van Dijk & Kintsch 1983，需要读者调用已有知识。时间、空间、因果、意图、主角这几个维度，各自独立地影响情境模型的建立。
- **启示**：
  1. 模型的回复是「文本基础」，用户真正要建立的是「情境模型」。所以要把因果和条件关系写明（「因为 A，所以 B；除非 C」），不要只罗列事实。
  2. 建构阶段会无差别地激活联想，多余的信息会在整合阶段造成干扰，这也是 R6 的认知机制。
- **置信度**：高（经典理论，被大量引用）；落到具体写作规则这一步为中。

#### 2.1.2 文本连贯性 × 读者先备知识（McNamara 等）

- **结论**：McNamara, Kintsch, Songer & Kintsch 1996（*Cognition and Instruction* 14(1):1–43，[JSTOR](https://www.jstor.org/stable/3233687)）：
  - 先备知识少的读者从高连贯文本中学得更多。
  - 先备知识多的读者读**低连贯**文本时，在需要推理的深层理解测验上表现更好，因为文本迫使他们做「补偿性加工」。这就是「反向连贯效应」。
  - 不过在表层回忆上，高连贯文本对所有人都更好。
- **启示**：给新手的解释要补全衔接：写出连接词、交代省略的步骤、术语先定义。对专家，过度铺垫不只是浪费时间，还可能削弱深层理解。这与专长反转效应是同一类现象（R10）。
- **适用边界**：反向效应只在「深层理解 / 推理」测验上出现；在 AI 助手「帮人完成任务」的场景里，多数时候表层理解更重要。因此**默认偏向高连贯**，只对明显的专家收短。
- **置信度**：中高（经典研究，但单篇原始实验样本为初中生）。

#### 2.1.3 图式、前组织者与结构提示

- **前组织者（Ausubel）**：学习前先给一个更概括的框架，帮助新信息挂到已有图式上。元分析结果是正效应但幅度小、波动大：
  - Luiten, Ames & Ackerson 1980：大学生 0.26，中学生 0.17。
  - Stone 1983：112 个研究，总体为正，但部分特征与 Ausubel 的理论预测不符。
  - 后续综述报告的效应量从 −1.02 到 2.04 不等。
  - Hattie 汇总为 d=0.41。
  - 一个与常识相反的发现：高能力者受益反而接近低能力者的两倍（Luiten 等 1980）。
  - 置信度：中。
- **文本信号（Lorch 1989）**：信号指「强调内容或结构、但不增加内容的写作手段」，包括标题、小标题、预览、概述、总结、排版强调、数字标号（「三个原因」）、重要性提示等。几乎所有类型都能提升被标示信息的记忆，**但未被标示的信息通常不受益**（*Educational Psychology Review* 1(3):209–234，[DOI](https://doi.org/10.1007/BF01320135)）。置信度：高。
- **信号原则元分析（Schneider, Beege, Nebel & Rey 2018）**：103 个研究、12,201 人。
  - 保持 g=0.53 [0.42, 0.64]，迁移 g=0.33 [0.22, 0.43]。
  - 还能降低认知负荷（g=0.25），并让注视更多落在相关内容上。
  - 文内信号（标题、加粗）对保持的效应为 0.71。
  - 数学领域没有可靠效应。
  - 先备知识**不是**调节变量：高知识组的效应量反而更大。
  - 出处：*Educational Research Review* 23:1–24，[DOI](https://doi.org/10.1016/j.edurev.2017.11.001)；调节变量数字来自 TUM Clearinghouse 的二手汇总。置信度：高。
- **启示**：开头一句「这里有三点：A、B、C」就是同时起到前组织者和数字信号作用的写法，成本最低。小标题应该写出该节的结论，而不是只写主题词（「方案 B 更省钱」优于「成本」）。

#### 2.1.4 认知负荷、工作记忆与组块

- **认知负荷理论（Sweller）**：工作记忆容量有限，教学设计应降低与学习无关的外在负荷，把资源留给理解本身。原始出处 Sweller 1988，*Cognitive Science* 12(2)，本次未打开核对。Mayer 的理论在此基础上提出三个假设：双通道、容量有限、主动加工（Mayer 2024，*Educational Psychology Review* 36:8，[DOI](https://doi.org/10.1007/s10648-023-09842-1)）。置信度：高。
- **工作记忆容量 ≈ 4 个组块（Cowan 2001）**：Miller 的「7±2」只是粗略估计；在能识别组块的条件下，容量约为 3–5 个组块（*Behavioral and Brain Sciences* 24(1):87–114，[DOI](https://doi.org/10.1017/S0140525X01003922)）。置信度：高。
- **组块的启示**：容量按组块计，不按字数计。熟悉的模式（专家已有的图式）可以把很多信息压成一个组块，所以「每组 3–5 项」是对新手的上限，对专家可以放宽。这条落地属于推断，置信度：中。
- **分段原则元分析（Rey 等 2019，*Educational Psychology Review* 31(2):389–419，[DOI](https://doi.org/10.1007/s10648-018-9456-4)）**：88 组比较。对保持和迁移都是小到中等的正效应，同时降低总认知负荷，但会延长学习时间。具体 d 值本次未核实。置信度：高。

#### 2.1.5 注意、扫读、视觉层级与格式塔

- **F 型 / 层饼型扫读（NN/g, Pernice 2017，[原文](https://www.nngroup.com/articles/f-shaped-pattern-reading-web-content/)）**：
  - F 型出现在三种情况下：文本缺乏格式（「文字墙」）、用户追求效率、用户不想逐字读。桌面端和移动端都有。
  - NN/g 认为 F 型对用户和业务**都不好**，可以通过设计避免。
  - 好的格式会把扫读引向「层饼型」，即只读标题和小标题，挑感兴趣的部分深入读。
  - 启示：小标题本身要能独立传达信息；每段的首句要放关键信息。
  - 置信度：中高（眼动研究，样本是网页阅读，聊天界面未专门验证）。
- **预注意加工（Healey & Enns 2012，*IEEE TVCG* 18(7):1170–1188，[DOI](https://doi.org/10.1109/TVCG.2011.127)）**：颜色、方向、大小等少数特征能在约 200ms 内「跳出来」，前提是目标与背景**只在一个特征上有差异，且目标很少**。强调一多，就退化成需要逐个搜索的串行加工。置信度：高。
- **格式塔原则（NN/g 系列）**：
  - 邻近：离得近 = 同组。
  - 相似：同色、同形 = 同组。
  - 共同区域：同一个框里 = 同组。
  - 连接：连线 = 相关，强度可以压过相似。
  - 启示：
    1. 段落之间的空白就是分组信号；不要用大量分隔线代替空白。
    2. callout 框（共同区域）适合放「警告 / 关键结论」，但同屏只能有一两个，否则区分失效。
  - 置信度：中高。

#### 2.1.6 元认知与「流畅性错觉」：好读 ≠ 学得会

- **讲者流畅性实验**：流畅的讲者让学生预测自己记得更多，也让学生给讲者更高评价，但实际学习量没有显著差异（Carpenter, Wilford, Kornell & Mullaney 2013，*Psychonomic Bulletin & Review* 20(6):1350–1356，[DOI](https://doi.org/10.3758/s13423-013-0442-z)）。置信度：高。
- **流畅性 → 真实感、美感**：
  - 用对比度高、易读的颜色显示陈述，被判为「真」的比例更高（Reber & Schwarz 1999，*Consciousness and Cognition* 8(3):338–342，[DOI](https://doi.org/10.1006/ccog.1999.0386)）。
  - 加工越流畅，越容易被判为美（Reber, Schwarz & Winkielman 2004，*Personality and Social Psychology Review* 8(4):364–382）。
  - 注意：2025 年 Aktepe 等的研究发现，人可能会把「来自颜色对比的流畅感」打折扣，效应并不普适。
  - 置信度：中高。
- **合意困难（desirable difficulties，Bjork）**：间隔、交错、检索练习、减少反馈这类「当下更难、长期更好」的条件对学习有益。但**知觉层面的困难不在其中**：
  - 「难读字体促进思考」在 16 次重复中没有复现（Meyer 等 2015，*Journal of Experimental Psychology: General* 144:e16–e30）。
  - 后续元分析（Xie 等 2018）也认为知觉不流畅对学习结果为零效应。该元分析本身后来被指出有计算错误，但结论方向没有被推翻。
  - 置信度：高。
- **对「回复要不要尽量简化」的含义**：
  1. **形式上要尽量流畅**：排版、字体、结构都要好读，人为制造的阅读困难没有收益。
  2. **内容上不要假装简单**：流畅感会抬高用户对「已懂」「可信」的自我评估，所以关键前提、不确定性、反例不能为了读起来顺而删掉（R11、R13）。
  3. **合意困难只适用于用户明确要「学会」的场景**（教学、备考），而且应以生成性活动的形式出现，比如在末尾给一个检查理解的小问题，而不是靠增加阅读难度。在普通的任务型问答里不用。
  - 置信度：中（第 3 点是推断）。

#### 2.1.7 图表与图示理解的认知模型

- **Pinker 1990「图表理解理论」**（收于 Freedle 编，*Artificial Intelligence and the Future of Testing*，pp.73–126）：读图分三步。
  1. 视觉系统先生成「视觉描述」。
  2. 把视觉描述与长期记忆里的「图式」（如「折线图图式」）匹配。
  3. 组装出概念信息。有的信息能直接「读出」，有的要推理才能得到。
  - 图好不好读，取决于读者要问的问题能否直接从视觉特征里读出。
  - 说明：这一段理论细节来自作者记忆和二手描述，原书本次未打开。置信度：中。
- **柱与线（Zacks & Tversky 1999，*Memory & Cognition* 27(6):1073–1079，[DOI](https://doi.org/10.3758/BF03201236)）**：
  - 人看柱状图时倾向于描述离散比较，看折线图时倾向于描述趋势。
  - 人自己画图时，也会用柱表达离散比较、用线表达趋势。
  - 启示：图表类型本身就在传递信息。对离散类别用折线，会让读者误读出并不存在的「趋势」。
  - 置信度：高。
- **Tversky「图示原则」（*Visualizing thought*，*Topics in Cognitive Science* 3(3):499–535, 2011，[DOI](https://doi.org/10.1111/j.1756-8765.2010.01113.x)）**：
  - 图示和语言一样会省略、简化。
  - 图示用页面上的位置表达含义：邻近、中心、上下、左右都有意义。
  - 符号有约定的语义：点表示位置或实体，线表示连接或路径，箭头表示方向、因果或顺序，框表示容器或类别。
  - 启示：流程图、架构图的「词汇」应该遵循这些约定（箭头只表示时间或因果顺序，框只表示实体或阶段），并保持一致。
  - 置信度：中高。
- **Hegarty 2011（*Topics in Cognitive Science* 3(3):446–474，[DOI](https://doi.org/10.1111/j.1756-8765.2011.01150.x)）**：
  - 显示设计的一类典型失败，是读者被「高度显著但与任务无关」的特征吸引。
  - 认知科学对「简单显示 + 明确任务」理解较好，对复杂、交互式显示理解还很有限。
  - 启示：图表默认配色应该克制，用强调色只标与问题相关的系列。
  - 置信度：中高。
- **编码精度（Cleveland & McGill 1984，*JASA*；Heer & Bostock 2010，CHI，[DOI](https://doi.org/10.1145/1753326.1753357)）**：
  - 判断数量比例时，精度从高到低大致为：共同尺度上的位置 > 非对齐位置 > 长度 > 角度 > 面积。
  - Heer & Bostock 在 Mechanical Turk 上复现了多数结果，并新增了矩形面积和树图的测试。
  - 说明：Cleveland & McGill 原文本次未打开，排序结论有大量文献佐证。置信度：高。
- **认知契合（Vessey 1991，*Decision Sciences* 22(2):219–240，[DOI](https://doi.org/10.1111/j.1540-5915.1991.tb00344.x)）**：
  - 图适合空间型任务（看模式、趋势），表适合符号型任务（查精确值）。
  - 2023 年 EJIS 的批评指出，多数任务两者兼有，二分难以操作。在决策表与决策树的比较中，表利于取数，树利于分析。
  - 启示：给出精确数值的图表最好附带「表格视图」或数值标签。
  - 置信度：中。

### 2.2 教育心理学：Mayer 多媒体学习原则与边界

Mayer 2024 综述（[DOI](https://doi.org/10.1007/s10648-023-09842-1)）里的主要原则及其在 AI 回复中的对应：

| 原则 | 含义 | AI 回复中的对应 | 证据 |
|---|---|---|---|
| 一致性 | 去掉无关材料 | R6 | 高（d=0.86，Mayer 实验室；诱人细节 g=−0.33） |
| 信号 | 突出组织结构 | R2、R3 | 高（g=0.53 / 0.33） |
| 冗余 | 图 + 旁白时，不再叠加相同的屏幕文字 | R7（文字不复述图） | 中（原始情境是「旁白」，迁移到纯阅读是推断） |
| 空间邻近 | 文字和对应图放在一起 | R8 | 高（g=0.63） |
| 时间邻近 | 文字和对应图同时呈现 | 流式输出时，图和解释不要隔得太远 | 中 |
| 分段 | 按用户节奏分块 | R12 | 高 |
| 预训练 | 先介绍关键概念 | R10（给新手先下定义） | 中 |
| 通道（modality） | 图 + 语音优于图 + 屏幕文字 | 不直接适用（聊天是纯视觉） | — |
| 多媒体 | 文字 + 图优于纯文字 | R9、R14 | 高 |
| 个性化 | 对话式语气优于正式语气 | 见 2.4 节：2026 年的研究显示正式语气反而降低挫败感，需按场景判断 | 中低（结论有冲突） |

- **独立元分析的校正**：*Educational Research Review* 2025 年的一篇元分析覆盖 Mayer 署名的 92 篇文章、591 个效应（[链接](https://www.sciencedirect.com/science/article/pii/S1747938X25000673)，作者名单本次未核实）。
  - 总体 g=0.37，低于 Mayer 自己汇总表里的数字。
  - 效应约每年下降 0.01；Mayer 任第一作者时 g=0.50。
  - 媒体类型、年龄、学科、地区都会调节效应。
  - 结论：原则有效，但**效应量应按「中等偏小」来预期**，不要当作百试百灵的规则。
- **专长反转效应（Tetzlaff 等 2025，*Learning and Instruction*，[链接](https://www.sciencedirect.com/science/article/pii/S0959475225000660)，[免费 PDF](https://www.pedocs.de/volltexte/2026/34113/pdf/Learn_and_Instr_2025_Tetzlaff_u.a._A_cornerstone_of_adaptivity.pdf)）**：
  - 作为能力与处理方式的交互（ATI）已得到确认，但效应远小于 Kalyuga 2007 叙述性综述里的数字。
  - 效应**不对称**：给新手加辅助的收益大于给专家去辅助的收益，而且两组的优劣排序常常不会真正反转（顺序交互）。
  - 设计含义：拿不准用户水平时，「多给一点支撑」的风险比「给太少」小。但支撑应放进可折叠区，免得专家被迫阅读。
  - 置信度：高。
- **双重编码（Paivio）与图优效应**：词语和图像分别进入言语、非言语两个系统，双编码的项目更容易回忆。图优效应的机制仍有争议（双编码 vs 独特性）。Bock 等认为，图只有在补充文字没有的意义时才有助理解。
  - 说明：Paivio 1971 / 1991 原著本次未核实，只找到二手综述。置信度：中。
  - 落地含义：装饰性配图不算「双重编码」，反而可能变成诱人细节。

### 2.3 脑科学 / 神经科学：哪些能落到设计上，哪些是迷思

**结论先说**：神经科学目前**没有**产生过「比行为实验更细」的版面设计规则。可靠的神经证据主要用来解释行为层面已知的约束（工作记忆有限、阅读依赖专门化的视觉通路），设计规则仍应以行为证据（2.1、2.2）为准。凡是把「某脑区」直接翻译成「某种排版」的说法，都应警惕。

| 主题 | 可靠结论 | 能否落到设计 | 置信度 |
|---|---|---|---|
| 视觉词形区（VWFA） | 读写是近代文化发明，大脑并未为它进化出专门结构；学习阅读时，左侧枕颞区原本识别物体、面孔的神经元被「回收」用来识别字形（Dehaene 的神经元回收假说，2005）。2024 年 Kubota & Grill-Spector 在 *Trends in Cognitive Sciences* 上对回收说的细节提出了挑战。 | 间接：熟练读者对常见字形的识别是自动的，**少用不常见字体、全大写、花哨排版**。但这条规则行为研究已经足以支持，不需要借神经证据。 | 中 |
| 工作记忆的神经基础 | 对侧延迟活动（CDA）随视觉工作记忆负荷上升，到约 3–4 项时饱和（Luria, Balaban, Awh & Vogel 2016，*Neuroscience & Biobehavioral Reviews* 62:100–108）。但 2022 年后有研究认为，CDA 也反映注意和执行过程，不只是「插槽数」。 | 与 Cowan 的约 4 个组块相互印证，支持「组块要少」（R5）。精确数字不宜当成硬规则。 | 中 |
| 语篇理解网络 | 语言核心网络加上多重需求网络（背外侧前额叶、前扣带、顶内沟），共同负责注意、冲突监控和工作记忆；海马提供情境。证据来自综述级二手材料。 | 不能直接产出版面规则。 | 低（本次只找到二手、非顶刊材料） |

**需要点名的神经迷思**：

1. **学习风格（如 VARK）匹配假说**：
   - 内容：「视觉型学习者给图、听觉型给音频」学得更好。
   - 证据：Pashler, McDaniel, Rohrer & Bjork 2008（*Psychological Science in the Public Interest* 9(3):105–119，[DOI](https://doi.org/10.1111/j.1539-6053.2009.01038.x)）指出，用了正确实验设计的研究极少，而这些研究的结果大多与假说相反。Dekker 等 2012 发现，教师平均相信 49% 的神经迷思，学习风格是最流行的之一，而且越懂脑科学的教师信的迷思越多。Macdonald 等 2017 发现，接受过教育或神经科学训练只能减少、不能消除这类信念。
   - **对产品的含义**：不要做「按用户自报的学习风格切换呈现方式」这类功能。
2. **左脑 / 右脑人格（「理性左脑、创意右脑」）**：
   - 证据：Nielsen 等 2013（*PLoS ONE* 8(8):e71275，[DOI](https://doi.org/10.1371/journal.pone.0071275)）分析了 1,011 人的静息态 fMRI。偏侧化是局部网络的属性（语言偏左、注意偏右），不存在整体上「左脑型」或「右脑型」的个体。
   - **对产品的含义**：「图表照顾右脑」这类说法不能写进文档或宣传。
3. **「大脑处理图像比文字快 6 万倍」**：网络上流传很广，**未找到可靠出处**，不要引用。（本次没有专门检索；此说法通常被认为没有原始研究支撑，置信度为中。）

### 2.4 AI / 聊天回复呈现的近期研究

按发表时间分组。2026-05 之后的为主，更早的标出年份。每条都注明是否打开原文核对过日期。

**2026-05 之后（主）**

1. **Loza Bonora, Grigera, Heil & Gaedke「Toward an Adaptable Chatbot: Can Response Form Reduce Frustration, and for Whom?」**
   - 发表信息：WISE 2026 会议论文，Zenodo 2026-11-01（[DOI](https://doi.org/10.5281/zenodo.23963680)），已打开核对。
   - 设计：N=235 的情境评分实验，操纵回复的长度、正式程度和不确定性表达。
   - 结果：
     - 更长、更正式的回复降低挫败感、提高信任；不确定性表达几乎没有影响。
     - 挫败感与信任在个体内强负相关（r=−.80）。
     - 个体差异是连续的，不能归成几种类型，而且难以用个体特征预测。
     - 在长度上，大多数人偏好更长的回复，但**相当一部分人更反感长回复**。
   - 局限：只有单一的「受挫」情境；测的是情境评分，不是真实使用；只测了满意度和信任，没测理解。
   - 置信度：中。
   - 对我们的含义：长度是影响体验的主要杠杆，但最优长度因人而异，应该提供「展开 / 收起」，而不是固定一个长度。
2. **Wang, Ma, Yin, Ma & Malone「Graphionale」**（arXiv 2608.27932，2026-08-28，已核对）：
   - 设计：N=204。把 LLM 的推理过程渲染成论证图（结论、前提、支持、反驳），与纯文本对比。
   - 结果：
     - 图形化**并非普遍更好**。
     - 言语推理任务上，图形版改善了信任校准，但用户觉得更费力、更不满意。
     - 视觉推理任务上，图形版让校准变差，但用户觉得更有趣、更有帮助。
   - 结论：**用户偏好的格式往往不是让决策更好的格式**；呈现格式要与任务模态匹配。
   - 置信度：中。
3. **OpenAI ChatGPT 发布说明**（官方页面，已核对）：
   - 2026-06-24：GPT-5.5 Instant 更新称「Formatting is less templated and more intentionally designed… with better restraint」。
   - 2026-07-06：GPT-5.5 Instant Mini「avoids repetitive or overly structured responses」。
   - 这是产品方向上的信号：头部厂商在减少模板化的过度结构。媒体报道 2026-05-28 GPT-5.5 Instant「更自然、更少列表」，官方页面的那一段本次未读到。
   - 置信度：中（这是厂商声明，不是研究）。
4. **Aura**（arXiv 2608.24224，2026-08-25，摘要已核对）：
   - N=20。按用户情绪动态调整回复。
   - 搜索片段里有参与者评价「大量列表让人难以保持注意」，但这句**只见于搜索摘要片段，正文未核对**。
   - 置信度：低。
5. 其他相关但未展开的 2026 研究：
   - 「Seeing to Think?」（arXiv 2601.14611，2026-01，N=372）：比较四种引用展示方式（折叠、悬停卡片、页脚、对齐侧栏），只有对齐侧栏能缓解引用增多带来的信息过载。本次只读到转述页，未打开原文。
   - 「Vibe Visualizing」（arXiv 2606.08914，2026-06）：可视化新手用对话式 AI 生成和解读图表时常常失败。未打开原文。

**2026-01 至 2026-04**

6. **Taneja, Singh & Goel「Impact of Multimodal and Conversational AI on Learning Outcomes and Experience」**（arXiv 2604.02221，2026-04-02，未经同行评审，已通过转述页核对日期和数据）：
   - 设计：N=124 的随机对照实验。三种条件：图文混排聊天机器人、纯文本聊天机器人、语义搜索。
   - 结果：
     - 后测得分（满分 10）分别为 7.24、6.55、6.77。只有「图文 vs 纯文本」的差异显著（校正后 p=.010）。
     - 摘要原文：图文版「后测得分最高，学习体验最正面」；纯文本版「比 DocSearch 显著更吸引人、更好用」，但「后测得分最低」。作者解释为「对话的流畅感让人高估了理解」。
     - 「两种聊天机器人的投入度和易用性评分没有差异」来自转述页，2026-11-27 只核对了 arXiv 摘要，未见正文统计。
   - 置信度：中。
   - 对我们的含义：这是目前最直接支持「回复里嵌入相关图」的 RCT 证据。
7. **IJHCS 2026（3 月）关于生成式 AI 探索式搜索的研究**：
   - 操纵「渐进展开 vs 一次性全给」×「用户主导 vs 系统建议提示词」。
   - 结果：56% 的人首选「渐进展开 + 高主动性」；两个因素对相关认知负荷（germane load）有显著交互作用。
   - 原文 403 打不开，以上来自摘要级转述。
   - 置信度：低-中。

**2025 年及更早（标注年份）**

8. **Steyvers 等 2025**（*Nature Machine Intelligence* 7:221–231，[DOI](https://doi.org/10.1038/s42256-024-00976-7)）：
   - 用户普遍高估 LLM 答案的准确率。
   - **解释越长，用户信心越高，但准确率并没有提高**。
   - 把解释里的不确定性措辞调到与模型内部置信度一致后，校准差距缩小。
   - 置信度：高。
9. **Zhang 等「From Lists to Emojis: How Format Bias Affects Model Alignment」**（ACL 2025，[链接](https://aclanthology.org/2025.acl-long.1308/)）：
   - 人类评审、GPT-4 评审和奖励模型都偏好列表、加粗、链接、emoji。
   - 不到 1% 的偏置数据就足以让奖励模型带上这种偏好；best-of-n 和 DPO 训练会利用这种偏好。
   - 含义：模型「爱用列表和加粗」的倾向，部分来自偏好数据里的格式偏置，**并不说明这样更好懂**。
   - 置信度：高。
10. **LMSYS Chatbot Arena「Style Control」**（2024-08，[博客](https://www.lmsys.org/blog/2024-08-28-style-control)）：
    - 把回复长度、markdown 标题数、加粗数、列表项数作为协变量控制后，排名明显变化。
    - 第三方分析显示，仅凭风格特征就能以约 61.5% 的准确率预测人类投票（偶然水平约 50.8%），这个数字是非正式分析。
    - 置信度：高（风格会影响偏好这一点）。

**本节小结**：截至 2026-11，**没有找到**直接比较「markdown 列表 / 标题 vs 散文」对 LLM 回复**理解程度**影响的高质量实验。现有证据的共同指向是：

1. 格式和长度会稳定地抬高偏好与信任；
2. 偏好与理解、校准常常分离；
3. 在回复中嵌入相关图对学习有正效应。

---

## 3. 产品借鉴表

| 产品 | 做了什么 | 对应原理 | 是否借鉴 |
|---|---|---|---|
| **Claude 对话内可视化**（2026-03-12 发布 beta，04-22 扩展到 Cowork，[官方博客](https://claude.com/blog/claude-builds-visuals)） | 模型自行判断何时在回复中插入交互图表或示意图（如复利曲线、可点击的元素周期表）；与 Artifacts 的区别是「临时的、为理解服务、随对话变化」 | 多媒体原则、空间邻近、Taneja 2026 | **强烈借鉴**：这和我们 mod 的方向一致。可以借鉴「默认由模型判断 + 用户可显式要求」的触发方式，以及「临时解释图 vs 持久交付物」的区分。官方没有公开「何时出图」的判断标准，需要我们自己在系统提示里写清 |
| **Claude Artifacts** | 持久的文档、代码、应用放在侧栏 | 分段、减少主回复的负荷 | 部分借鉴：长交付物不要塞进正文流 |
| **ChatGPT canvas → 写作块 / 代码块** | canvas 于 2024-10 推出，提供并排编辑和局部改写；据媒体报道，2026-05 随 GPT-5.5 Instant 改为对话内的写作块（可全屏、可生成目录）。官方页面未直接读到 canvas 下线的条目 | 分段、渐进展开 | 有限借鉴：「对话内可展开的长内容块 + 目录」这个思路值得参考 |
| **OpenAI GPT-5.5 Instant 格式调整**（2026-06/07 官方发布说明） | 格式「少一些模板化、更克制」，避免过度结构化 | 一致性、格式偏置的反向校正 | **借鉴其方向**：系统提示里要明确「结构按需」（R2） |
| **Perplexity** | 每句话带编号的内联引用，可点击跳转到来源（官方帮助中心） | 信号、可核查性（对抗流畅性错觉） | 借鉴：需要事实依据的回复用就近的内联来源标记，不要只在文末列出。注意「Seeing to Think」2026 的发现：引用一多就会过载，悬停卡片、侧栏对齐的展示方式更好 |
| **Napkin.ai** | 根据文本结构（步骤、比较、层级）自动推荐图示类型（流程图、对比图、思维导图），给出多个候选让用户挑；有 API（预览版） | 认知契合、Tversky 图示原则 | **借鉴「按文本结构选图型」的映射逻辑**，可作为模型选图的规则表。不借鉴装饰性的图标和插画，以免变成诱人细节 |
| **Gamma** | 用「卡片」代替固定幻灯片，生成前可选文字密度（极简、简洁、详细、超详细），先出大纲再生成 | 分段、专长反转（密度可调） | 借鉴「密度可调」：在 mod 中提供「简洁 / 详细」切换，或者默认简洁、详情折叠 |
| **Datawrapper** | 规范要求：标题写主要结论，描述说明图里是什么，注释指出关键点；颜色「少即是多」；支持高亮区间、直接标签（[Academy](https://www.datawrapper.de/academy/annotate-tab)） | 信号、空间邻近、预注意特征 | **强烈借鉴**：给 chart JSON 增加 `title`（写结论）、`annotations`、`highlight` 字段 |
| **Observable Plot** | 设计理念是「靠默认值做到简洁」：尺度默认取数据范围，半径和透明度从 0 开始，提供分类、顺序、连续三类默认配色 | 降低外在负荷 | 借鉴：模型只给数据和映射，样式由渲染器给好的默认值，减少模型出错的空间 |
| **Notion AI** | 本次未检索 | — | 未调研 |

---

## 4. 对图表 mod 下一步的建议

**总原则**：优先补「能显著提升理解」的能力，而不是「更多图种」。依据是空间邻近 g=0.63、信号 g=0.53 这类高置信效应，加上 Taneja 2026 的 RCT。按优先级：

### 4.1 优先级 1：现有图表加「结论标题 + 标注 + 高亮」（增强，不是新图种）

- **做什么**：
  - chart JSON 增加以下字段：
    - `title`：写结论；
    - `subtitle`：写这张图展示的是什么；
    - `annotations`：在某个 x 位置或数据点上放文字注释；
    - `highlight`：指定要强调的系列或区间，其余系列自动变灰；
  - 默认直接给线条加标签，取代图例。
- **依据**：信号原则；空间邻近（标签贴近数据）；预注意特征（只高亮少数目标）；Hegarty 的显著性原则；Datawrapper 规范（R3、R8、R15）。
- **置信度**：高。

### 4.2 优先级 2：流程图 / 时序图（新增 ```diagram，支持 flow、sequence 两种）

- **做什么**：
  - 用于步骤、请求链路、状态流转、架构依赖。
  - 节点和边的语义固定：框 = 实体或阶段，箭头 = 时间或因果顺序。
  - 节点数建议不超过 7 个，超过时提示模型拆分。
- **依据**：认知契合（顺序和关系是空间型信息）；Tversky 的图示符号语义；Napkin 按「步骤 → 流程图」的映射；Zacks & Tversky 关于「图型本身传递信息」的发现；工作记忆容量。
- **反面提示**：Graphionale 2026 显示，把**推理过程**画成论证图并不普遍更好。所以流程图只用于「过程和结构」，不要默认把「论证、理由」图形化。
- **置信度**：中高。

### 4.3 优先级 3：可折叠详情 + 摘要卡（```details 或 callout）

- **做什么**：
  - 正文顶部放 3–5 行摘要（结论卡）。
  - 推导过程、原始数据、边界情况、背景知识放进默认折叠的块，标题写明里面是什么。
  - callout 只提供「结论」和「警告」两种样式，同一屏最多 1–2 个。
- **依据**：分段原则；专长反转（新手展开、专家跳过，而且效应不对称，拿不准时多给但折叠）；层饼型扫读；IJHCS 2026 的渐进展开研究；Loza Bonora 2026 的「最优长度因人而异」。
- **置信度**：中。

### 4.4 优先级 4：增强对比表（```compare）

- **做什么**：用于多方案、多属性比较。
  - 表头和首列固定。
  - 数值右对齐，并加单元格内的小条形（位置 / 长度编码）。
  - 每行的最优值高亮。
  - 支持差异列（如「A 比 B 高 23%」）。
- **依据**：认知契合（查值和逐项比较是符号型任务，表格最合适）；编码精度（单元格内条形用的是长度编码）；格式塔的共同区域与相似原则。普通 markdown 表格已经能渲染，mod 的增量价值在于高亮、条形和差异列，因此排在最后。
- **置信度**：中。

### 4.5 不建议做

- **饼图、环形图、气泡图**：角度和面积编码的精度最低（Cleveland & McGill）。需要表达占比时，用水平条形图代替。
- **装饰性插画、图标堆砌、信息图模板**：属于诱人细节，g=−0.33。
- **「按学习风格切换呈现方式」**：属于神经迷思。
- **默认把推理过程渲染成论证图**：Graphionale 2026 发现效果因任务而异，而且用户偏好与决策效果相反。

---

## 5. 参考文献

**认知科学 / 心理学**

- Kintsch, W. (1988). The role of knowledge in discourse comprehension: A construction-integration model. *Psychological Review*, 95(2), 163–182. https://doi.org/10.1037/0033-295X.95.2.163
- McNamara, D. S., Kintsch, E., Songer, N. B., & Kintsch, W. (1996). Are good texts always better? *Cognition and Instruction*, 14(1), 1–43. https://www.jstor.org/stable/3233687
- Lorch, R. F. (1989). Text-signaling devices and their effects on reading and memory processes. *Educational Psychology Review*, 1(3), 209–234. https://doi.org/10.1007/BF01320135
- Schneider, S., Beege, M., Nebel, S., & Rey, G. D. (2018). A meta-analysis of how signaling affects learning with media. *Educational Research Review*, 23, 1–24. https://doi.org/10.1016/j.edurev.2017.11.001
- Luiten, J., Ames, W., & Ackerson, G. (1980). A meta-analysis of the effects of advance organizers on learning and retention. （PDF）https://citeseerx.ist.psu.edu/document?repid=rep1&type=pdf&doi=5b351e2048b2be325bf62af2726c79ae11756414
- Stone, C. L. (1983). A meta-analysis of advance organizer studies. *Journal of Experimental Education*. https://www.tandfonline.com/doi/abs/10.1080/00220973.1983.11011862
- Cowan, N. (2001). The magical number 4 in short-term memory. *Behavioral and Brain Sciences*, 24(1), 87–114. https://doi.org/10.1017/S0140525X01003922
- Rey, G. D., et al. (2019). A meta-analysis of the segmenting effect. *Educational Psychology Review*, 31(2), 389–419. https://doi.org/10.1007/s10648-018-9456-4
- Mayer, R. E. (2024). The past, present, and future of the cognitive theory of multimedia learning. *Educational Psychology Review*, 36, 8. https://doi.org/10.1007/s10648-023-09842-1
- （作者未核实）(2025). A meta-analysis of Richard Mayer's multimedia learning research. *Educational Research Review*. https://www.sciencedirect.com/science/article/pii/S1747938X25000673
- Tetzlaff, L., et al. (2025). A cornerstone of adaptivity – A meta-analysis of the expertise reversal effect. *Learning and Instruction*. https://www.sciencedirect.com/science/article/pii/S0959475225000660
- Schroeder, N. L., & Cenkci, A. T. (2018). Spatial contiguity and spatial split-attention effects: A meta-analysis. *Educational Psychology Review*, 30(3), 679–701. https://doi.org/10.1007/s10648-018-9435-9
- Sundararajan, N., & Adesope, O. (2020). Keep it coherent: A meta-analysis of the seductive details effect. *Educational Psychology Review*, 32(3), 707–734. https://doi.org/10.1007/s10648-020-09522-4
- Carpenter, S. K., Wilford, M. M., Kornell, N., & Mullaney, K. M. (2013). Appearances can be deceiving. *Psychonomic Bulletin & Review*, 20(6), 1350–1356. https://doi.org/10.3758/s13423-013-0442-z
- Reber, R., & Schwarz, N. (1999). Effects of perceptual fluency on judgments of truth. *Consciousness and Cognition*, 8(3), 338–342. https://doi.org/10.1006/ccog.1999.0386
- Reber, R., Schwarz, N., & Winkielman, P. (2004). Processing fluency and aesthetic pleasure. *Personality and Social Psychology Review*, 8(4), 364–382. https://www.semanticscholar.org/paper/fe1213b570cd919912ddd65b715f4a71556016bd
- Meyer, A., et al. (2015). Disfluent fonts don't help people solve math problems. *Journal of Experimental Psychology: General*, 144, e16–e30. https://digitalcommons.chapman.edu/cgi/viewcontent.cgi?article=1095&context=esi_pubs
- Null and void? Errors in meta-analysis on perceptual disfluency（对 Xie 等 2018 的复核）. https://pmc.ncbi.nlm.nih.gov/articles/PMC7854329/
- Pernice, K. (2017). F-shaped pattern of reading on the web: Misunderstood, but still relevant. NN/g. https://www.nngroup.com/articles/f-shaped-pattern-reading-web-content/
- Healey, C. G., & Enns, J. T. (2012). Attention and visual memory in visualization and computer graphics. *IEEE TVCG*, 18(7), 1170–1188. https://doi.org/10.1109/TVCG.2011.127
- NN/g. Proximity: Gestalt principle for UI design. https://www.nngroup.com/videos/proximity-gestalt/
- Pinker, S. (1990). A theory of graph comprehension. In R. Freedle (Ed.), *Artificial Intelligence and the Future of Testing* (pp. 73–126). https://www.semanticscholar.org/paper/cd3929c6e994a712739b907f06622eb814e18881
- Tversky, B. (2011). Visualizing thought. *Topics in Cognitive Science*, 3(3), 499–535. https://doi.org/10.1111/j.1756-8765.2010.01113.x
- Hegarty, M. (2011). The cognitive science of visual-spatial displays. *Topics in Cognitive Science*, 3(3), 446–474. https://doi.org/10.1111/j.1756-8765.2011.01150.x
- Zacks, J., & Tversky, B. (1999). Bars and lines. *Memory & Cognition*, 27(6), 1073–1079. https://doi.org/10.3758/BF03201236
- Heer, J., & Bostock, M. (2010). Crowdsourcing graphical perception. CHI 2010. https://doi.org/10.1145/1753326.1753357
- Cleveland, W. S., & McGill, R. (1984). Graphical perception. *JASA*, 79(387).（本次未打开原文）
- Vessey, I. (1991). Cognitive fit. *Decision Sciences*, 22(2), 219–240. https://doi.org/10.1111/j.1540-5915.1991.tb00344.x
- Decision model comprehension（对认知契合理论的批评，2023）. *European Journal of Information Systems*. https://www.tandfonline.com/doi/full/10.1080/0960085X.2023.2270456
- Seki & Akahori (1994). テキスト理解に対する箇条型レイアウトの効果. *日本教育工学雑誌* 17(3). https://www.jstage.jst.go.jp/article/jmet/17/3/17_KJ00003905016/_article/-char/ja/
- Morrow, D., et al. (1998). *Experimental Aging Research*, 24(3), 231–256.（列表 vs 段落；本次只看到目录信息）

**神经科学 / 迷思**

- Pashler, H., McDaniel, M., Rohrer, D., & Bjork, R. (2008). Learning styles: Concepts and evidence. *Psychological Science in the Public Interest*, 9(3), 105–119. https://doi.org/10.1111/j.1539-6053.2009.01038.x
- Dekker, S., Lee, N. C., Howard-Jones, P., & Jolles, J. (2012). Neuromyths in education. *Frontiers in Psychology*, 3, 429. https://doi.org/10.3389/fpsyg.2012.00429
- Macdonald, K., et al. (2017). Dispelling the myth. *Frontiers in Psychology*. https://pmc.ncbi.nlm.nih.gov/articles/PMC5554523/
- Nielsen, J. A., et al. (2013). An evaluation of the left-brain vs. right-brain hypothesis. *PLoS ONE*, 8(8), e71275. https://doi.org/10.1371/journal.pone.0071275
- Kubota, E., & Grill-Spector, K. (2024). Rethinking cortical recycling in ventral temporal cortex. *Trends in Cognitive Sciences*, 28(1), 8–17.
- Luria, R., Balaban, H., Awh, E., & Vogel, E. K. (2016). The contralateral delay activity as a neural measure of visual working memory. *Neuroscience & Biobehavioral Reviews*, 62, 100–108.

**AI / 人机交互**

- Loza Bonora, et al. (2026-11). Toward an adaptable chatbot: Can response form reduce frustration, and for whom? WISE 2026. https://doi.org/10.5281/zenodo.23963680
- Wang, X., Ma, Z., Yin, M., Ma, S., & Malone, T. W. (2026-08). Graphionale. arXiv:2608.27932. https://arxiv.org/abs/2608.27932
- Aura (2026-08). arXiv:2608.24224. https://arxiv.org/abs/2608.24224
- Taneja, K., Singh, A., & Goel, A. K. (2026-04). Impact of multimodal and conversational AI on learning outcomes and experience. arXiv:2604.02221. https://arxiv.org/abs/2604.02221
- Seeing to Think? (2026-01). arXiv:2601.14611. https://arxiv.org/abs/2601.14611（未打开）
- Exploratory search with generative AI (2026). *International Journal of Human-Computer Studies*. https://doi.org/10.1016/j.ijhcs.2026.103771（原文 403，未读）
- Steyvers, M., et al. (2025). What large language models know and what people think they know. *Nature Machine Intelligence*, 7, 221–231. https://doi.org/10.1038/s42256-024-00976-7
- Zhang, X., et al. (2025). From lists to emojis: How format bias affects model alignment. ACL 2025. https://aclanthology.org/2025.acl-long.1308/
- LMSYS (2024-08). Does style matter? Disentangling style and substance in Chatbot Arena. https://www.lmsys.org/blog/2024-08-28-style-control
- OpenAI. ChatGPT release notes（2026-06-24、2026-07-06 条目）. https://help.openai.com/en/articles/6825453-chatgpt-release-notes

**产品**

- Anthropic (2026-03-12, 更新 2026-04-22). Claude builds interactive visuals right in your conversation. https://claude.com/blog/claude-builds-visuals
- OpenAI (2024-10). Introducing canvas. https://openai.com/index/introducing-canvas/
- Perplexity Help Center. https://www.perplexity.ai/help-center/fr/articles/10352895-comment-fonctionne-perplexity
- Napkin AI. https://www.napkin.ai
- Datawrapper Academy: Annotate tab. https://www.datawrapper.de/academy/annotate-tab
- Observable Plot: Why Plot? https://observablehq.github.io/plot/why-plot

---

## 6. 局限：没查到、没核实的部分

1. **预算限制**：共用 37 次检索和抓取。多数论文只读到摘要、出版社页面或二手汇总（TUM Clearinghouse、INSPIRE、课程讲义），**没有逐篇读全文**。以下效应量来自二手汇总，引用前建议回原文核对：
   - Schneider 2018 的调节变量数字；
   - Sundararajan 2020 的 g=−0.33；
   - Rey 2019 的具体 d 值，本次未取得。
2. **未打开原文、凭既有知识写的条目**（已在正文标注）：
   - Sweller 1988；
   - Cleveland & McGill 1984；
   - Paivio 1971 / 1991；
   - Pinker 1990 的三步模型细节；
   - van Dijk & Kintsch 1983；
   - Dehaene 2005；
   - Xie 等 2018 的完整引文；
   - 2025 年 Mayer 元分析的作者名单。
3. **AI 回复呈现**：没有找到直接比较「markdown 结构 vs 散文」对 LLM 回复**理解程度**影响的高质量实验。2.4 节的结论是从偏好、信任、学习这几类研究拼出来的，属于推断。另外：
   - Aura 关于「列表过多」的评价只见于搜索片段；
   - IJHCS 2026 的原文 403 打不开；
   - 「Seeing to Think」「Vibe Visualizing」没有打开原文；
   - Taneja 2026 是未经同行评审的预印本，数据通过转述页核对。
4. **产品信息**：
   - ChatGPT canvas 下线来自媒体和第三方报道，官方发布说明中对应日期的条目没有读到；
   - Perplexity 的引用细节部分来自第三方观察；
   - Gamma、Napkin 的功能和价格来自第三方评测，没有核对官网；
   - **Notion AI 未调研**。
5. **神经科学**：语篇理解网络部分只找到非顶刊的二手材料，置信度低。「图像处理快 6 万倍」没有专门检索，属于基于常识的判断。
6. **外推风险**：Mayer 等人的原则大多来自「短时多媒体课程 + 学生 + 即时测验」的情境，迁移到「工程师读 AI 回复完成任务」属于外推。2025 年的独立元分析也显示效应量随情境变化很大。系统提示规则上线后，建议用小规模 A/B 测试验证：测**理解或任务完成正确率**，不要只测满意度。
