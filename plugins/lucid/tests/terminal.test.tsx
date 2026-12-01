import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import { cacheKey, chartText, diagramText, imageCells, supportsImages } from '../hooks/terminal'
import { parseChartSpec } from '../hooks/chart'
import { parseDiagramSpec } from '../hooks/diagram'

const fence = (lang: string, body: unknown, info = '') => '```' + lang + (info ? ` ${info}` : '') + '\n' + (typeof body === 'string' ? body : JSON.stringify(body)) + '\n```'

const MSG = { plugin: 'lucid', component: 'AssistantMessage', requestId: 'msg-t' } as const

function engineDrawsText(on: On) {
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine:{(e.props as { text: string }).text}</Text>
  })
}

// 测试替身：按名字给环境变量；fs.stat 按「缓存里有没有这张图」回答；记下运行的命令。
function stubTerminal(on: On, env: Record<string, string>, opts: { cached: boolean; renderFails?: boolean; png?: string }) {
  const runs: string[][] = []
  const stats: string[] = []
  on('env.get', (_, e) => ({ value: e.name === 'HOME' ? '/Users/someone' : env[e.name] }))
  on('fs.stat', (_, e) => {
    stats.push(e.path)
    if (!opts.cached) throw new Error(`ENOENT: ${e.path}`)
    return { value: { kind: 'file', size: 100, mtimeMs: 0, isLink: false } }
  })
  on('fs.write', () => ({ value: undefined }))
  on('fs.read', () => ({ value: { base64: opts.png ?? ONE_PIXEL_PNG } }))
  on('process.run', (_, e) => {
    runs.push([...e.argv])
    const code = opts.renderFails && e.argv[0] === 'qlmanage' ? 1 : 0
    return { value: { exitCode: code, stdout: '', stderr: code ? 'render failed' : '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('ui.log', () => ({ value: undefined }))
  return { runs, stats }
}

// 1×1 白色 PNG：引擎会校验 PNG 文件头，测试里要用真图。
const ONE_PIXEL_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC'

const ITERM = { TERM_PROGRAM: 'iTerm.app', TERM_PROGRAM_VERSION: '3.5.4' }
const chart = (title: string) => ({ type: 'bar', title, x: ['Q1', 'Q2'], series: [{ name: '营收', data: [10, 12] }] })

test('supportsImages：iTerm2 3.5+、Ghostty、kitty 且全屏才画图', () => {
  expect(supportsImages({ termProgram: 'iTerm.app', termProgramVersion: '3.5.4', isFullscreen: true })).toBe(true)
  expect(supportsImages({ termProgram: 'iTerm.app', termProgramVersion: '3.10.0', isFullscreen: true })).toBe(true)
  expect(supportsImages({ termProgram: 'iTerm.app', termProgramVersion: '3.4.23', isFullscreen: true })).toBe(false)
  expect(supportsImages({ termProgram: 'iTerm.app', termProgramVersion: '3.5.4', isFullscreen: false })).toBe(false)
  expect(supportsImages({ termProgram: 'ghostty', isFullscreen: true })).toBe(true)
  expect(supportsImages({ term: 'xterm-kitty', isFullscreen: true })).toBe(true)
  expect(supportsImages({ termProgram: 'Apple_Terminal', isFullscreen: true })).toBe(false)
  expect(supportsImages({ termProgram: 'WarpTerminal', isFullscreen: true })).toBe(false)
})

test('imageCells 按比例换算格数并限制范围；cacheKey 同内容同名、不同内容不同名', () => {
  expect(imageCells(640, 320, 120)).toEqual({ columns: 110, rows: 28 })
  expect(imageCells(640, 320, 60)).toEqual({ columns: 56, rows: 14 })
  expect(imageCells(640, 4000, 120).rows).toBe(255)
  expect(cacheKey('abc')).toBe(cacheKey('abc'))
  expect(cacheKey('abc')).not.toBe(cacheKey('abd'))
  expect(cacheKey('abc')).toMatch(/^[0-9a-f]{16}$/)
})

test('chartText / diagramText：数据摘要、连线和调用顺序', () => {
  const c = parseChartSpec(JSON.stringify({ type: 'line', title: 'T', x: ['a', 'b'], series: [{ name: 's', data: [1, null] }], highlight: ['s'] }))
  if (!c.ok) throw new Error(c.error)
  expect(chartText(c.spec)).toBe('**T**\n- **s**：a 1')
  const f = parseDiagramSpec(JSON.stringify({ type: 'flow', nodes: [{ id: 'a', label: 'A\n(说明)' }, { id: 'b', label: 'B' }], edges: [{ from: 'a', to: 'b', label: '调用', style: 'dashed' }] }))
  if (!f.ok) throw new Error(f.error)
  expect(diagramText(f.spec)).toBe('- A (说明) → B（调用）（虚线）')
  const q = parseDiagramSpec(JSON.stringify({ type: 'sequence', actors: ['X', 'Y'], messages: [{ from: 'X', to: 'Y', text: 'req' }, { from: 'Y', to: 'X', text: 'ok', reply: true }] }))
  if (!q.ok) throw new Error(q.error)
  expect(diagramText(q.spec)).toBe('1. X → Y：req\n2. Y ⇢ X：ok')
})

test('macOS 自带终端：图表给文字版，不读缓存、不生成图片', async ($, on) => {
  engineDrawsText(on)
  const t = stubTerminal(on, { TERM_PROGRAM: 'Apple_Terminal' }, { cached: false })
  const ui = await $.ui.mount({ ...MSG, surface: 'terminal', viewport: { columns: 120, rows: 40, isFullscreen: true }, props: { text: fence('chart', chart('苹果终端')), isFirstOfReply: true } })
  expect(await ui.find({ type: 'Image' })).toBeUndefined()
  expect((await ui.find({ type: 'Markdown', text: /营收/ }))?.text).toBe('**苹果终端**\n- 营收：Q1 10 · Q2 12')
  expect(t.stats).toEqual([])
  expect(t.runs).toEqual([])
  await ui.unmount()
})

test('iTerm2 全屏、缓存里已有这张图：读出 PNG 字节交给 Image（iTerm2 不读文件路径）', async ($, on) => {
  engineDrawsText(on)
  const t = stubTerminal(on, ITERM, { cached: true })
  const ui = await $.ui.mount({ ...MSG, surface: 'terminal', viewport: { columns: 120, rows: 40, isFullscreen: true }, props: { text: fence('chart', chart('已缓存')), isFirstOfReply: true } })
  const img = await ui.find({ type: 'Image' })
  const source = img?.props.source as { png?: string; file?: string }
  expect(source.png).toBe(ONE_PIXEL_PNG)
  expect(source.file).toBeUndefined()
  expect(t.stats[0]).toMatch(/^\/Users\/someone\/Library\/Caches\/lucid\/term\/[0-9a-f]{16}\.png$/)
  expect(img?.props.columns).toBe(110)
  expect(String(img?.props.alt)).toContain('柱状图')
  await ui.unmount()
})

test('iTerm2 全屏、缓存里没有：生成 PNG 到缓存目录，期间显示文字版', async ($, on) => {
  engineDrawsText(on)
  const t = stubTerminal(on, ITERM, { cached: false })
  const ui = await $.ui.mount({ ...MSG, surface: 'terminal', viewport: { columns: 120, rows: 40, isFullscreen: true }, props: { text: fence('chart', chart('生成中')), isFirstOfReply: true } })
  // 测试会等生成和重绘都结束才往下走，看不到中间那句「图片生成中…」，这里检查最终状态。
  expect(await ui.find({ type: 'Image' })).toBeUndefined()
  expect((await ui.find({ type: 'Markdown', text: /营收/ }))?.text).toContain('营收：Q1 10')
  expect(t.runs[0]?.[0]).toBe('qlmanage')
  expect(t.runs[1]?.at(-1)).toMatch(/\/Library\/Caches\/lucid\/term\/[0-9a-f]{16}\.png$/)
  // 生成完重绘时文件仍找不到（替身的 fs.stat 一直说没有）：不再反复生成，退回文字版。
  expect(t.runs.map(r => r[0])).toEqual(['qlmanage', 'sips'])
  await ui.unmount()
})

test('iTerm2 全屏、生成失败：退回文字版，不再标「生成中」，也不再重试', async ($, on) => {
  engineDrawsText(on)
  const t = stubTerminal(on, ITERM, { cached: false, renderFails: true })
  const props = { text: fence('chart', chart('会失败')), isFirstOfReply: true }
  const ui = await $.ui.mount({ ...MSG, surface: 'terminal', viewport: { columns: 120, rows: 40, isFullscreen: true }, props })
  await ui.unmount()
  const again = await $.ui.mount({ ...MSG, requestId: 'msg-t2', surface: 'terminal', viewport: { columns: 120, rows: 40, isFullscreen: true }, props })
  expect(await again.find({ type: 'Text', text: /图片生成中/ })).toBeUndefined()
  expect((await again.find({ type: 'Markdown', text: /营收/ }))?.text).toContain('营收：Q1 10')
  expect(t.runs.filter(r => r[0] === 'qlmanage')).toHaveLength(1)
  await again.unmount()
})

test('iTerm2 没开全屏：给文字版', async ($, on) => {
  engineDrawsText(on)
  const t = stubTerminal(on, ITERM, { cached: true })
  const ui = await $.ui.mount({ ...MSG, surface: 'terminal', viewport: { columns: 120, rows: 40, isFullscreen: false }, props: { text: fence('chart', chart('非全屏')), isFirstOfReply: true } })
  expect(await ui.find({ type: 'Image' })).toBeUndefined()
  expect(t.runs).toEqual([])
  await ui.unmount()
})

test('终端：图示给连线文字版，写错的块显示原文和原因，折叠卡直接展开', async ($, on) => {
  engineDrawsText(on)
  stubTerminal(on, { TERM_PROGRAM: 'WarpTerminal' }, { cached: false })
  const flow = { type: 'flow', nodes: [{ id: 'u', label: '用户' }, { id: 'g', label: '网关' }], edges: [{ from: 'u', to: 'g' }] }
  const text = [fence('diagram', flow), fence('diagram', '{oops'), fence('details', '第一步\n第二步', '推导过程'), fence('diagram', { type: 'tree' })].join('\n')
  const ui = await $.ui.mount({ ...MSG, surface: 'terminal', props: { text, isFirstOfReply: true } })
  expect((await ui.find({ type: 'Markdown', text: /用户/ }))?.text).toBe('- 用户 → 网关')
  expect((await ui.find({ type: 'Text', text: /未渲染/ }))?.text).toContain('JSON 解析失败')
  // 写错的块：合法 JSON 按缩进显示，写坏的原样显示
  expect((await ui.findAll({ type: 'Code' })).map(c => c.props.source)).toEqual(['{oops', '{\n  "type": "tree"\n}'])
  expect(await ui.find({ type: 'Button' })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /推导过程/ }))?.text).toBe('▼ 推导过程')
  expect((await ui.find({ type: 'Markdown', text: /第一步/ }))?.text).toBe('第一步\n第二步')
  await ui.unmount()
})

test('缓存里的 PNG 超过 2 MiB：不画图片，退回文字版', async ($, on) => {
  engineDrawsText(on)
  stubTerminal(on, ITERM, { cached: true, png: 'A'.repeat(3 * 1024 * 1024) })
  const ui = await $.ui.mount({ ...MSG, surface: 'terminal', viewport: { columns: 120, rows: 40, isFullscreen: true }, props: { text: fence('chart', chart('太大')), isFirstOfReply: true } })
  expect(await ui.find({ type: 'Image' })).toBeUndefined()
  expect((await ui.find({ type: 'Markdown', text: /营收/ }))?.text).toContain('营收：Q1 10')
  await ui.unmount()
})
