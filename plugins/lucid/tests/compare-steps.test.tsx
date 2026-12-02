import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import { bestColumns, compareMarkdown, deltaText, parseCompareSpec, renderCompareSvg } from '../hooks/compare'
import type { CompareSpec } from '../hooks/compare'
import { prettySource } from '../hooks/blocks'
import { parseStepsSpec } from '../hooks/steps'
import { estimateTextWidth, wrapText } from '../hooks/svg'

const fence = (lang: string, body: unknown) => '```' + lang + '\n' + JSON.stringify(body) + '\n```'

const MSG = { plugin: 'lucid', component: 'AssistantMessage', requestId: 'msg-3' } as const

function engineDrawsText(on: On) {
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine:{(e.props as { text: string }).text}</Text>
  })
}

const MQ = {
  title: '消息队列选型：推荐 Kafka',
  columns: ['Kafka', 'RabbitMQ', 'Redis Stream'],
  recommend: 'Kafka',
  rows: [
    { label: '吞吐', values: [80, 4.5, 10], better: 'higher' },
    { label: 'P99 延迟', values: [12, 6, 3], unit: 'ms', better: 'lower' },
    { label: '消息回溯', values: ['支持', '不支持', '有限'] },
  ],
}

function parseCompare(json: unknown): CompareSpec {
  const r = parseCompareSpec(JSON.stringify(json))
  if (!r.ok) throw new Error(r.error)
  return r.spec
}

function compareError(json: unknown): string {
  const r = parseCompareSpec(JSON.stringify(json))
  return r.ok ? '' : r.error
}

// ---------- 对比表 ----------

test('parseCompareSpec：推荐方案可写名字或列号；长度、类型、better 写错给出位置', () => {
  expect(parseCompare(MQ).recommend).toBe(0)
  expect(parseCompare({ ...MQ, recommend: 2 }).recommend).toBe(2)
  expect(compareError({ ...MQ, recommend: 'Pulsar' })).toContain('recommend "Pulsar"')
  expect(compareError({ columns: ['A'], rows: [] })).toContain('至少 2 个')
  expect(compareError({ columns: ['A', 'B'], rows: [{ label: 'x', values: [1] }] })).toContain('长度应一致')
  expect(compareError({ columns: ['A', 'B'], rows: [{ label: 'x', values: [1, true] }] })).toContain('values[1]')
  expect(compareError({ columns: ['A', 'B'], rows: [{ label: 'x', values: [1, 2], better: 'up' }] })).toContain('better')
})

test('bestColumns / deltaText：按 better 找最优，可并列；差值相对推荐方案', () => {
  expect([...bestColumns({ label: '', values: [80, 4.5, 10], better: 'higher' })]).toEqual([0])
  expect([...bestColumns({ label: '', values: [3, 6, 3], better: 'lower' })]).toEqual([0, 2])
  expect(bestColumns({ label: '', values: ['a', 'b'], better: 'higher' }).size).toBe(0)
  expect(bestColumns({ label: '', values: [1, 2] }).size).toBe(0)
  expect(deltaText(6, 12)).toBe('-50%')
  expect(deltaText(10.5, 10)).toBe('+5%')
  expect(deltaText(5, 0)).toBeUndefined()
  expect(deltaText('高', 1)).toBeUndefined()
})

test('对比表 SVG：推荐列有底色和「推荐」标记，最优值加粗、条形用强调色，文字行不画条形', () => {
  const svg = renderCompareSvg(parseCompare(MQ))
  expect(svg).toContain('class="tint"')
  expect(svg).toContain('· 推荐</tspan>')
  expect(svg).toContain('>80</text>')
  expect(svg.match(/class="bar best"/g)?.length).toBe(2)
  expect(svg.match(/class="bar"/g)?.length).toBe(4)
  // 格子里一律左对齐，只有差值固定靠右
  expect(svg).not.toMatch(/text-anchor="end">80<\/text>/)
  expect(svg).toMatch(/text-anchor="end">-50%<\/text>/)
  expect(svg).toContain('越低越好')
})

test('wrapText：按宽度折行，英文单词不拆开，超过行数时末行加省略号', () => {
  expect(wrapText('本机或 WumiLocalDev 上起 poolhub，配置一台真实网关', 200)).toEqual(['本机或 WumiLocalDev 上起', 'poolhub，配置一台真实网关'])
  expect(wrapText('短', 200)).toEqual(['短'])
  // 单个词比整行还宽时按字拆
  expect(wrapText('a'.repeat(40), 100).every(l => l.length <= 13)).toBe(true)
  const capped = wrapText('一二三四五六七八九十'.repeat(6), 70, 2)
  expect(capped).toHaveLength(2)
  expect(capped[1]?.endsWith('…')).toBe(true)
  // 截断时不把下一行拼进来，单词不粘连；有行被丢掉就一定带省略号
  expect(wrapText('alpha beta gamma delta epsilon zeta eta theta', 60, 2)).toEqual(['alpha', 'beta…'])
  // 逗号、句号不落到行首：把上一行最后一个字一起带下来
  expect(wrapText('配置一台真实网关，再跑一遍', 112)).toEqual(['配置一台真实网', '关，再跑一遍'])
})

test('对比表 SVG：有条形的行不折行，太长就截断，条形不压字', () => {
  const svg = renderCompareSvg(
    parseCompare({ columns: ['A', 'B'], recommend: 0, rows: [{ label: '吞吐', values: [1234567, 4.5], unit: 'requests per second across the whole cluster', better: 'higher' }] }),
  )
  expect(svg).not.toContain('<tspan x=')
  expect(svg).toContain('1,234,567 requests')
  expect(svg).toMatch(/1,234,567 [^<]*…<\/text>/)
  expect(svg.match(/class="bar/g)?.length).toBe(2)
})

test('对比表 SVG：长文字在格子里折行、行加高，不压到相邻列', () => {
  const spec = parseCompare({
    columns: ['A', 'B'],
    rows: [
      { label: '要做的事', values: ['本机或 WumiLocalDev 上起 poolhub，配置一台真实网关，再跑一遍全量检查', '短'] },
      { label: '状态', values: ['可以', '不行'] },
    ],
  })
  const svg = renderCompareSvg(spec)
  // 第一格折成多行，每行都是独立的 tspan，且都没超出列宽（列宽上限 240，左右各留 14）
  const firstCell = /<text class="t" x="[\d.]+" y="[\d.]+">((?:<tspan[^>]*>[^<]*<\/tspan>)+)<\/text>/.exec(svg)?.[1] ?? ''
  const lines = [...firstCell.matchAll(/<tspan[^>]*>([^<]*)<\/tspan>/g)].map(m => m[1] ?? '')
  expect(lines.length > 1).toBe(true)
  for (const l of lines) expect(estimateTextWidth(l) <= 240 - 28).toBe(true)
  // 两行文字的表比单行的高
  const height = (s: string) => Number(/height="(\d+)"/.exec(s)?.[1])
  const short = renderCompareSvg(parseCompare({ columns: ['A', 'B'], rows: [{ label: '要做的事', values: ['短', '短'] }, { label: '状态', values: ['可以', '不行'] }] }))
  expect(height(svg) > height(short)).toBe(true)
})

test('终端：对比表退成 markdown 表格，推荐列标在表头，最优值加粗', async ($, on) => {
  engineDrawsText(on)
  const ui = await $.ui.mount({ ...MSG, surface: 'terminal', props: { text: fence('compare', MQ), isFirstOfReply: true } })
  const md = (await ui.find({ type: 'Markdown' }))?.text ?? ''
  expect(md).toContain('| Kafka（推荐） | RabbitMQ | Redis Stream |')
  expect(md).toContain('| P99 延迟 | 12 ms | 6 ms | **3 ms** |')
  expect(md).toBe(compareMarkdown(parseCompare(MQ)))
  await ui.unmount()
})

test('桌面端：对比表画成 Svg，带放大和保存工具栏', async ($, on) => {
  const copied: string[] = []
  on('ui.copy', (_, c) => {
    copied.push(c.text)
    return { value: { isCopied: true } } as never
  })
  on('ui.toast', () => ({ value: undefined }))
  engineDrawsText(on)
  const ui = await $.ui.mount({ ...MSG, surface: 'desktop', props: { text: fence('compare', MQ), isFirstOfReply: true } })
  const svg = await ui.find({ type: 'Svg' })
  expect(String(svg?.props.alt)).toContain('推荐 Kafka')
  expect((await ui.findAll({ type: 'Button' })).map(b => b.key)).toEqual(['zoom0', 'view0', 'png0', 'svg0', 'src0'])
  // 「源码」展开格式化后的 JSON，再点收起
  expect(await ui.find({ type: 'Code' })).toBeUndefined()
  await ui.press({ key: 'src0' })
  const code = await ui.find({ type: 'Code' })
  expect(code?.props.language).toBe('json')
  expect(String(code?.props.source)).toContain('\n  "columns": [\n    "Kafka",')
  expect((await ui.find({ type: 'Button', key: 'src0' }))?.props.label).toBe('收起源码')
  // 「复制为代码块」复制带围栏的原文，贴回对话还能画成图
  await ui.press({ key: 'rawcopy0' })
  expect(copied).toEqual([fence('compare', MQ)])
  await ui.press({ key: 'src0' })
  expect(await ui.find({ type: 'Code' })).toBeUndefined()
  await ui.unmount()
})

test('prettySource：合法 JSON 缩进两格，写坏的原样返回', () => {
  expect(prettySource('{"a":[1,2]}')).toBe('{\n  "a": [\n    1,\n    2\n  ]\n}')
  expect(prettySource('  {"a": 1,  ')).toBe('{"a": 1,')
})

// ---------- 步骤清单 ----------

const DEPLOY = {
  title: '部署到测试环境',
  steps: [
    { title: '拉取最新代码', command: 'git pull' },
    { title: '构建镜像', command: 'make image', detail: '约 3 分钟' },
    { title: '确认健康检查', detail: '打开 `/healthz` 应返回 200' },
  ],
}

test('parseStepsSpec：每步要有标题，步数有上限', () => {
  const r = parseStepsSpec(JSON.stringify(DEPLOY))
  expect(r.ok && r.spec.steps.map(s => s.command)).toEqual(['git pull', 'make image', undefined])
  const bad = parseStepsSpec(JSON.stringify({ steps: [{ command: 'ls' }] }))
  expect(bad.ok ? '' : bad.error).toContain('steps[0]')
  const many = parseStepsSpec(JSON.stringify({ steps: Array.from({ length: 31 }, (_, i) => ({ title: `s${i}` })) }))
  expect(many.ok ? '' : many.error).toContain('上限 30')
})

for (const surface of ['desktop', 'terminal'] as const) {
  test(`${surface}：步骤清单编号、命令块；点步骤勾掉，计数跟着变；按钮不带 label`, async ($, on) => {
    engineDrawsText(on)
    const ui = await $.ui.mount({ ...MSG, surface, props: { text: fence('steps', DEPLOY), isFirstOfReply: true } })

    expect((await ui.find({ type: 'Text', text: /已完成/ }))?.text).toContain('已完成 0/3')
    expect((await ui.findAll({ type: 'Code' })).map(c => c.props.source)).toEqual(['git pull', 'make image'])
    // 每步一个可点元素，没有额外的复制按钮（代码块自带复制）
    const buttons = await ui.findAll({ type: 'Button' })
    expect(buttons.map(b => b.key)).toEqual(['check0-0', 'check0-1', 'check0-2'])
    // 不自己写 label：引擎用按钮里的文字补上，桌面端显示的就是编号和标题本身
    expect(buttons.every(b => !String(b.props.label).includes('完成：'))).toBe(true)
    expect(buttons[0]?.props.label).toBe(buttons[0]?.text)
    expect(buttons[1]?.text).toContain('☐ 2.')
    // 整个清单是带边框的卡片
    const card = (await ui.findAll({ type: 'Box' })).find(b => b.key === 'steps0')
    expect(card?.props.borderStyle).toBe('round')
    expect(buttons[1]?.text).toContain('构建镜像')

    await ui.press({ key: 'check0-0' })
    expect((await ui.find({ type: 'Text', text: /已完成/ }))?.text).toContain('已完成 1/3')
    expect((await ui.find({ type: 'Button', key: 'check0-0' }))?.text).toContain('☑ 1.')

    await ui.press({ key: 'check0-0' })
    expect((await ui.find({ type: 'Text', text: /已完成/ }))?.text).toContain('已完成 0/3')
    await ui.unmount()
  })
}

test('步骤清单写错时保留原代码块并说明原因', async ($, on) => {
  engineDrawsText(on)
  const ui = await $.ui.mount({ ...MSG, surface: 'desktop', props: { text: fence('steps', { steps: [] }), isFirstOfReply: true } })
  expect((await ui.find({ type: 'Text', text: /步骤清单未渲染/ }))?.text).toContain('steps 应是非空数组')
  await ui.unmount()
})
