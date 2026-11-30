import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'

const row = (x: unknown) => JSON.stringify(x)
const BASE = [
  row({ type: 'user', uuid: 'u1', timestamp: '2026-11-30T08:00:00Z', origin: { kind: 'human' }, message: { content: '第一件事' } }),
  row({ type: 'assistant', message: { content: [{ type: 'text', text: '第一件事办完了。细节略' }] } }),
  row({ type: 'user', uuid: 'u2', timestamp: '2026-11-30T09:00:00Z', origin: { kind: 'human' }, message: { content: '按方案开始' } }),
  row({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a1', name: 'Edit', input: { file_path: '/h/x/a.ts' } }] } }),
  row({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a2', name: 'Bash', input: { command: 'make', description: '跑检查' } }] } }),
  row({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a2', is_error: true }] } }),
  row({ type: 'assistant', message: { content: [{ type: 'text', text: '**面板改好了**。\n```sync\n未核实：手机端\n```' }] } }),
]

function mockTranscript(on: On, lines: string[]) {
  const log = lines.join('\n') + '\n'
  on('session.info', () => ({ value: { transcriptPath: '/t/s.jsonl' } }) as never)
  on('fs.stat', () => ({ value: { kind: 'file', size: new TextEncoder().encode(log).length, mtimeMs: 0, isLink: false } }))
  on('fs.read', () => ({ value: log }))
  const logs: string[] = []
  on('ui.log', (_, e) => {
    logs.push(JSON.stringify(e))
    return undefined as never
  })
  return logs
}

const PANE = { plugin: 'sync', surface: 'desktop', component: 'Pane', requestId: 'sync-progress', props: { title: '进展', isFocused: false } as never } as const

test('方框只放这一轮的结论；失败和未核实做成标记；更早的轮次一轮一行，点开看细节', async ($, on) => {
  const logs = mockTranscript(on, BASE)
  const ui = await $.ui.mount(PANE)
  expect(logs).toEqual([])
  const texts = async () => (await ui.findAll({ type: 'Text' })).map(t => t.text ?? '')
  expect((await texts()).slice(0, 2)).toEqual(['✓ 完成', '面板改好了。'])
  expect(await texts()).toContain('✗ 1 失败　')
  expect(await texts()).toContain('? 1 未核实　')
  const buttons = async () => (await ui.findAll({ type: 'Button' })).map(b => (b.text ?? '').replace(/\d\d:\d\d/g, 'hh:mm'))
  expect(await buttons()).toEqual(['▸ 看细节', '▸ hh:mm 第一件事 → 第一件事办完了。'])
  await ui.press({ key: 'now' })
  expect(await texts()).toContain('  ✗ 失败：跑检查')
  expect(await texts()).toContain('  ? 未核实：手机端')
  await ui.unmount()
})

test('有问题在等你时，方框显示那个问题', async ($, on) => {
  mockTranscript(on, [
    ...BASE,
    row({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'w1', name: 'mcp__ccd_turn__wrap_up', input: { recap: 'r', ask: '合适吗？' } }] } }),
  ])
  const ui = await $.ui.mount(PANE)
  const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text ?? '')
  expect(texts.slice(0, 2)).toEqual(['? 等你回答', '合适吗？'])
  await ui.unmount()
})
