import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import { splitBlocks } from '../hooks/blocks'
import { formatFull, niceTicks, parseChartSpec, renderChartSvg } from '../hooks/chart'
import { fileBaseName, lightOnly, toSquareSvg, withBackground } from '../hooks/export'

const LINE = JSON.stringify({
  type: 'line',
  title: '周活 <WAU>',
  x: ['W1', 'W2', 'W3'],
  series: [
    { name: 'iOS', data: [120, 135, 150] },
    { name: 'Android', data: [98, null, 130] },
  ],
})

const fence = (lang: string, body: string, info = '') => '```' + lang + (info ? ` ${info}` : '') + '\n' + body + '\n```'

const MSG = {
  plugin: 'lucid',
  component: 'AssistantMessage',
  requestId: 'msg-1',
} as const

// 测试里没有真正的引擎：这个钩子代替引擎画原样的消息行。
function engineDrawsText(on: On) {
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine:{(e.props as { text: string }).text}</Text>
  })
}

function spec(json: unknown) {
  const r = parseChartSpec(JSON.stringify(json))
  if (!r.ok) throw new Error(r.error)
  return r.spec
}

function parseError(json: unknown): string {
  const r = parseChartSpec(JSON.stringify(json))
  return r.ok ? '' : r.error
}

// ---------- 切块 ----------

test('splitBlocks：认出三种块，其他代码块和里面的示例原样留在文字里', () => {
  const text = [
    '开头',
    fence('callout', '正文', 'warn'),
    '```markdown',
    '```chart',
    '{}',
    '```',
    fence('details', '细节', '推导'),
    fence('chart', '{}'),
    '结尾',
  ].join('\n')
  const segs = splitBlocks(text)
  expect(segs.map(s => (s.kind === 'text' ? 'text' : s.lang))).toEqual([
    'text',
    'callout',
    'text',
    'details',
    'chart',
    'text',
  ])
  const callout = segs[1]
  expect(callout?.kind === 'block' && callout.info).toBe('warn')
  expect(segs[2]?.kind === 'text' && segs[2].text).toContain('```chart')
})

test('splitBlocks：外层 4 个反引号时，里面的 ``` 命令不会提前结束块', () => {
  const text = '````callout warn 先备份\n运行：\n```bash\nrm -rf build\n```\n````'
  const [seg] = splitBlocks(text)
  expect(seg?.kind === 'block' && seg.body).toBe('运行：\n```bash\nrm -rf build\n```')
})

test('splitBlocks：没有闭合的块（流式输出中）留在文字里', () => {
  const segs = splitBlocks('说明\n```callout warn\n还没写完')
  expect(segs).toEqual([{ kind: 'text', text: '说明\n```callout warn\n还没写完' }])
})

// ---------- 渲染：图表 ----------

for (const surface of ['desktop', 'vscode', 'mobile'] as const) {
  test(`${surface}：chart 画成 Svg，前后文字保留`, async ($, on) => {
    engineDrawsText(on)
    const text = `下面是趋势：\n\n${fence('chart', LINE)}\n\n可以看到持续增长。`
    const ui = await $.ui.mount({ ...MSG, surface, props: { text, isFirstOfReply: true } })

    const svg = await ui.find({ type: 'Svg' })
    expect(String(svg?.props.source)).toContain('周活 &lt;WAU&gt;')
    expect(String(svg?.props.alt)).toContain('折线图')
    expect((await ui.find({ type: 'Text', text: /engine:/ }))?.text).toBe('engine:下面是趋势：')
    expect((await ui.find({ type: 'Markdown' }))?.text).toBe('可以看到持续增长。')

    // 保存按钮只在有悬停、有本机下载目录的端上出现。
    const saveButtons = await ui.findAll({ type: 'Button' })
    expect(saveButtons.length).toBe(surface === 'mobile' ? 0 : 5)
    await ui.unmount()
  })
}

test('终端：chart 显示文字版而不是原始 JSON，callout 照样画框', async ($, on) => {
  engineDrawsText(on)
  const chart = fence('chart', LINE)
  const text = `${fence('callout', '先看这里', 'key')}\n${chart}`
  const ui = await $.ui.mount({ ...MSG, surface: 'terminal', props: { text, isFirstOfReply: true } })
  expect(await ui.find({ type: 'Svg' })).toBeUndefined()
  expect(await ui.find({ type: 'Markdown', text: /```chart/ })).toBeUndefined()
  expect((await ui.find({ type: 'Markdown', text: /iOS/ }))?.text).toContain('- iOS：W1 120 · W2 135 · W3 150')
  expect((await ui.find({ type: 'Text', text: /重点/ }))?.text).toBe('★ 重点')
  await ui.unmount()
})

test('没有本插件的块时，整段交给引擎', async ($, on) => {
  engineDrawsText(on)
  for (const text of ['普通回复', '```chart\n{"type": "line", "x": [']) {
    const ui = await $.ui.mount({ ...MSG, surface: 'desktop', props: { text, isFirstOfReply: true } })
    expect(await ui.find({ type: 'Svg' })).toBeUndefined()
    expect((await ui.find({ type: 'Text' }))?.text).toBe(`engine:${text}`)
    await ui.unmount()
  }
})

test('chart JSON 写错时保留原代码块并说明原因', async ($, on) => {
  engineDrawsText(on)
  const text = fence('chart', '{"type": "pie", "x": ["a"], "series": []}')
  const ui = await $.ui.mount({ ...MSG, surface: 'desktop', props: { text, isFirstOfReply: true } })
  expect(await ui.find({ type: 'Svg' })).toBeUndefined()
  // 原文按 JSON 缩进排好，用代码块显示
  expect((await ui.find({ type: 'Code' }))?.props.source).toBe('{\n  "type": "pie",\n  "x": [\n    "a"\n  ],\n  "series": []\n}')
  expect((await ui.find({ type: 'Text', text: /图表未渲染/ }))?.text).toContain('"pie"')
  await ui.unmount()
})

// ---------- 渲染：高亮框 ----------

test('callout：按种类取图标、颜色和默认标题；自定义标题优先；种类写错退回「重点」', async ($, on) => {
  engineDrawsText(on)
  const text = [
    fence('callout', '删库前先备份', 'warn'),
    fence('callout', '选 A 还是 B', 'decide 部署方式'),
    fence('callout', '内容', '风险提示'),
  ].join('\n')
  const ui = await $.ui.mount({ ...MSG, surface: 'desktop', props: { text, isFirstOfReply: true } })
  const headers = (await ui.findAll({ type: 'Text' })).map(t => t.text)
  expect(headers).toEqual(['⚠ 注意', '? 部署方式', '★ 风险提示'])
  const boxes = (await ui.findAll({ type: 'Box' })).filter(b => b.props.borderStyle === 'round')
  expect(boxes.map(b => b.props.borderColor)).toEqual(['warning', 'permission', 'claude'])
  expect((await ui.find({ type: 'Markdown' }))?.text).toBe('删库前先备份')
  await ui.unmount()
})

// ---------- 渲染：可折叠详情 ----------

test('details：整张卡是一个无边框的可点元素，折叠时带提示和第一行预览，点一下展开，再点收起', async ($, on) => {
  engineDrawsText(on)
  const text = `结论在上面\n${fence('details', '- 第一步……\n- 第二步……', '推导过程')}`
  const ui = await $.ui.mount({ ...MSG, surface: 'desktop', props: { text, isFirstOfReply: true } })

  const card = (await ui.findAll({ type: 'Box' })).find(b => b.key === 'details1')
  expect(card?.props.borderStyle).toBe('round')
  const buttons = await ui.findAll({ type: 'Button' })
  expect(buttons).toHaveLength(1)
  expect(buttons[0]?.props.plain).toBe(true)
  // 不自己写 label：引擎用按钮里的文字补上，桌面端就能显示提示和预览
  expect(buttons[0]?.props.label).toContain('已折叠 2 行 · 点击展开')
  expect(buttons[0]?.text).toContain('▶ 推导过程')
  expect(buttons[0]?.text).toContain('已折叠 2 行 · 点击展开')
  expect(buttons[0]?.text).toContain('第一步……')
  expect(await ui.find({ type: 'Markdown', text: /第一步/ })).toBeUndefined()

  await ui.press({ key: 'toggle1' })
  const open = await ui.find({ type: 'Button' })
  expect(open?.text).toContain('▼ 推导过程')
  expect(open?.text).toContain('点击收起')
  expect((await ui.find({ type: 'Markdown', text: /第一步/ }))?.text).toBe('- 第一步……\n- 第二步……')

  await ui.press({ key: 'toggle1' })
  expect(await ui.find({ type: 'Markdown', text: /第一步/ })).toBeUndefined()
  await ui.unmount()
})

test('图表按版面宽度画：默认占 80%，放大后占满且更高，再点还原', async ($, on) => {
  engineDrawsText(on)
  const ui = await $.ui.mount({
    ...MSG,
    surface: 'desktop',
    viewport: { columns: 200, rows: 60 },
    props: { text: fence('chart', LINE), isFirstOfReply: true },
  })
  const svgOf = async () => (await ui.find({ type: 'Svg' }))?.props
  const heightOf = (src: unknown) => Number(/viewBox="0 0 \d+ (\d+)"/.exec(String(src))?.[1])

  const inline = await svgOf()
  expect(inline?.width).toBe(1280)
  // 高度必须显式给出，且与宽度等比：只给宽度时桌面端会把图限高压小。
  expect(inline?.height).toBe(heightOf(inline?.source))
  expect(String(inline?.source)).toContain('viewBox="0 0 1280 ')
  // 图在整行里居中
  expect((await ui.findAll({ type: 'Box' })).find(b => b.key === 'figure0')?.props.justifyContent).toBe('center')

  await ui.press({ key: 'zoom0' })
  const zoomed = await svgOf()
  expect(zoomed?.width).toBe(1600)
  expect(heightOf(zoomed?.source)).toBeGreaterThan(heightOf(inline?.source))
  expect((await ui.find({ type: 'Button', key: 'zoom0' }))?.props.label).toBe('还原')

  await ui.press({ key: 'zoom0' })
  expect((await svgOf())?.width).toBe(1280)
  await ui.unmount()
})

test('客户端没报版面宽度时按默认 640 宽画', async ($, on) => {
  engineDrawsText(on)
  const ui = await $.ui.mount({ ...MSG, surface: 'desktop', props: { text: fence('chart', LINE), isFirstOfReply: true } })
  expect((await ui.find({ type: 'Svg' }))?.props.width).toBe(640)
  await ui.unmount()
})

// ---------- 保存图片 ----------

function stubHost(on: On, exitCode = 0) {
  const writes: string[] = []
  const runs: string[][] = []
  const toasts: string[] = []
  on('env.get', () => ({ value: '/Users/someone' }))
  on('fs.write', (_, e) => {
    writes.push(e.path)
    return { value: undefined }
  })
  on('process.run', (_, e) => {
    runs.push([...e.argv])
    const code = e.argv[0] === 'qlmanage' ? exitCode : 0
    return {
      value: { exitCode: code, stdout: '', stderr: code ? 'render failed' : '', isStdoutTruncated: false, isStderrTruncated: false },
    }
  })
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  return { writes, runs, toasts }
}

test('保存 PNG：写正方形 SVG → qlmanage 渲染 → sips 裁回原尺寸 → 在 Finder 中显示', async ($, on) => {
  engineDrawsText(on)
  const host = stubHost(on)
  const ui = await $.ui.mount({ ...MSG, surface: 'desktop', props: { text: fence('chart', LINE), isFirstOfReply: true } })
  await ui.press({ key: 'png0' })

  expect(host.writes).toHaveLength(1)
  expect(host.writes[0]).toMatch(/^\/Users\/someone\/Library\/Caches\/lucid\/周活-WAU-\d{8}-\d{6}\.svg$/)
  expect(host.runs.map(r => r[0])).toEqual(['qlmanage', 'sips', 'open'])
  const target = host.runs[1]?.at(-1) ?? ''
  expect(target).toMatch(/^\/Users\/someone\/Downloads\/.+\.png$/)
  expect(host.runs[2]).toEqual(['open', '-R', target])
  expect(host.toasts).toEqual([`已保存：${target}`])
  await ui.unmount()
})

test('保存 SVG：直接写到下载目录', async ($, on) => {
  engineDrawsText(on)
  const host = stubHost(on)
  const ui = await $.ui.mount({ ...MSG, surface: 'desktop', props: { text: fence('chart', LINE), isFirstOfReply: true } })
  await ui.press({ key: 'svg0' })
  expect(host.writes[0]).toMatch(/^\/Users\/someone\/Downloads\/.+\.svg$/)
  expect(host.runs.map(r => r[0])).toEqual(['open'])
  await ui.unmount()
})

test('保存失败时提示是哪一步、什么原因', async ($, on) => {
  engineDrawsText(on)
  const host = stubHost(on, 1)
  const ui = await $.ui.mount({ ...MSG, surface: 'desktop', props: { text: fence('chart', LINE), isFirstOfReply: true } })
  await ui.press({ key: 'png0' })
  expect(host.toasts).toEqual(['保存失败：qlmanage 退出码 1：render failed'])
  expect(host.runs.map(r => r[0])).toEqual(['qlmanage'])
  await ui.unmount()
})

test('withBackground：导出时补浅色底，回复里的图本身没有底色', () => {
  const svg = renderChartSvg(spec(JSON.parse(LINE)))
  expect(svg).toContain('class="bg" x="0" y="0"')
  expect(svg).not.toContain('.bg{fill:#')
  expect(withBackground(svg)).toContain('<style>.bg{fill:#fcfcfb}</style>')
})

test('lightOnly：去掉暗色样式块，其余样式保留', () => {
  const svg = '<svg><style>.a{fill:#fff}@media (prefers-color-scheme:dark){.a{fill:#000}.b{x:1}}.c{y:2}</style></svg>'
  expect(lightOnly(svg)).toBe('<svg><style>.a{fill:#fff}.c{y:2}</style></svg>')
  expect(lightOnly('<svg/>')).toBe('<svg/>')
})

test('toSquareSvg：图居中放进正方形，fileBaseName 去掉文件名里的非法字符', () => {
  const { square, width, height, side } = toSquareSvg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 300"></svg>')
  expect([width, height, side]).toEqual([640, 300, 640])
  expect(square).toContain('viewBox="0 0 640 640"')
  expect(square).toContain('<svg x="0" y="170" ')
  const now = new Date(2026, 10, 27, 9, 5, 7)
  expect(fileBaseName('营收 / 成本: Q4?', now)).toBe('营收-成本-Q4-20261127-090507')
  expect(fileBaseName(undefined, now)).toBe('chart-20261127-090507')
})

// ---------- 图表内容 ----------

test('parseChartSpec 校验长度、数值、类型、highlight 和 annotations', () => {
  expect(parseError({ type: 'line', x: ['a', 'b'], series: [{ name: 's', data: [1] }] })).toContain('长度应一致')
  expect(parseError({ type: 'bar', x: ['a'], series: [{ name: 's', data: ['1'] }] })).toContain('不是数字')
  expect(parseError({ type: 'bar', x: ['a'], series: [{ name: 's', data: [null] }] })).toContain('没有任何数值')
  const tooMany = Array.from({ length: 9 }, (_, i) => ({ name: `s${i}`, data: [1] }))
  expect(parseError({ type: 'bar', x: ['a'], series: tooMany })).toContain('上限 8')
  const base = { type: 'line', x: ['a', 'b'], series: [{ name: 's', data: [1, 2] }] }
  expect(parseError({ ...base, highlight: ['t'] })).toContain('"t" 不是任何系列')
  expect(parseError({ ...base, annotations: [{ x: 'c', text: 'x' }] })).toContain('"c" 不在 x 里')
  expect(parseError({ ...base, annotations: [{ x: 'a', text: 'x', series: 'no' }] })).toContain('不是任何系列')
  const notJson = parseChartSpec('{type: line}')
  expect(notJson.ok ? '' : notJson.error).toContain('JSON 解析失败')
})

test('柱状图：负值从 0 向下，刻度包含 0', () => {
  const svg = renderChartSvg(spec({ type: 'bar', x: ['Q1', 'Q2'], series: [{ name: '利润', data: [30, -12] }] }))
  expect(svg.match(/class="s0 bar"/g)?.length).toBe(2)
  expect(svg).toContain('>0</text>')
  expect(svg).toContain('>-20</text>')
})

test('折线图：null 处断开，副标题和线尾标签画出', () => {
  const svg = renderChartSvg({ ...spec(JSON.parse(LINE)), subtitle: '单位：千人' })
  const androidPath = /<path class="l1" d="([^"]+)"/.exec(svg)?.[1] ?? ''
  // W1 落笔，W2 缺失，W3 重新落笔：两段 M，没有 L。
  expect(androidPath.match(/M/g)?.length).toBe(2)
  expect(androidPath).not.toContain('L')
  expect(svg).toContain('>单位：千人</text>')
  expect(svg.match(/dominant-baseline="middle">(iOS|Android)<\/text>/g)?.length).toBe(2)
})

test('highlight：只有点名的系列保留颜色，其余变灰', () => {
  const svg = renderChartSvg(spec({ ...JSON.parse(LINE), highlight: ['Android'] }))
  expect(svg).toContain('<path class="lmute"')
  expect(svg).toContain('<path class="l1"')
  expect(svg).not.toContain('<path class="l0"')
})

test('annotations：竖线、文字、系列点上的圈；挤在一起时换行，靠右的翻到左侧', () => {
  const s = spec({
    ...JSON.parse(LINE),
    annotations: [
      { x: 'W2', text: '上线新版', series: 'iOS' },
      { x: 'W2', text: '同一位置的第二条' },
      { x: 'W3', text: '最右边的一条较长的标注' },
    ],
  })
  const svg = renderChartSvg(s)
  expect(svg.match(/stroke-dasharray="3 3"/g)?.length).toBe(3)
  expect(svg.match(/<circle class="ann"/g)?.length).toBe(1)
  const ys = [...svg.matchAll(/<text class="t2 small" x="[\d.]+" y="([\d.]+)" text-anchor="(start|end)"/g)]
  expect(new Set(ys.slice(0, 2).map(m => m[1])).size).toBe(2)
  expect(ys[2]?.[2]).toBe('end')
})

test('悬停列：每个 x 一列，提示框列出所有系列，缺失值显示为 —', () => {
  const svg = renderChartSvg(spec(JSON.parse(LINE)))
  const cols = svg.split('<g class="col">').slice(1)
  expect(cols.length).toBe(3)
  expect(cols[1]).toContain('>W2</text>')
  expect(cols[1]).toContain('>135</text>')
  expect(cols[1]).toContain('>—</text>')
  expect(svg).toContain('.col:hover .tip')
  expect(svg).not.toContain('<title>')
})

test('formatFull 与 niceTicks', () => {
  expect(formatFull(1234567)).toBe('1,234,567')
  expect(formatFull(-9876.5)).toBe('-9,876.5')
  expect(formatFull(0.123456)).toBe('0.1235')
  expect(niceTicks(0, 100)).toEqual([0, 20, 40, 60, 80, 100])
  expect(niceTicks(0.1, 0.3)).toEqual([0.1, 0.15, 0.2, 0.25, 0.3])
})
