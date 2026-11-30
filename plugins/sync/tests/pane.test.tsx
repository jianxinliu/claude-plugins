import { expect, test } from 'claude-code/testing'

const LOG =
  [
    { type: 'user', uuid: 'u1', timestamp: '2026-11-30T08:00:00Z', origin: { kind: 'human' }, message: { content: '第一件事' } },
    { type: 'user', uuid: 'u2', timestamp: '2026-11-30T09:00:00Z', origin: { kind: 'human' }, message: { content: '按方案开始' } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a1', name: 'Edit', input: { file_path: '/h/x/a.ts' } }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a2', name: 'Bash', input: { command: 'make', description: '跑检查' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a2', is_error: true }] } },
  ]
    .map(x => JSON.stringify(x))
    .join('\n') + '\n'

test('面板用记录画出消息选择、统计标签和时间线；点选切换起点', async ($, on) => {
  on('session.info', () => ({ value: { transcriptPath: '/t/s.jsonl' } }) as never)
  on('fs.stat', () => ({ value: { kind: 'file', size: new TextEncoder().encode(LOG).length, mtimeMs: 0, isLink: false } }))
  on('fs.read', () => ({ value: LOG }))
  on('env.get', () => ({ value: '/h' }))
  const logs: string[] = []
  on('ui.log', (_, e) => {
    logs.push(JSON.stringify(e))
    return undefined as never
  })
  const ui = await $.ui.mount({ plugin: 'sync', surface: 'desktop', component: 'Pane', requestId: 'sync-progress', props: { title: '进展', isFocused: false } as never })
  expect(logs).toEqual([])
  const texts = async () => (await ui.findAll({ type: 'Button' })).map(b => (b.text ?? '').replace(/\d\d:\d\d/g, 'hh:mm'))
  // 默认：起点一行（消息列表收起），最近一轮展开。
  expect(await texts()).toEqual(['▸ 你最近一条「按方案开始」之后 · hh:mm　换一条', '▾ 你 hh:mm　按方案开始 · ✗1'])
  expect((await ui.find({ type: 'Text', text: /条命令/ }))?.text).toBe('▶ 1 条命令 · 1 失败')
  expect((await ui.find({ type: 'Text', text: /跑检查/ }))?.text).toContain('运行 · 跑检查')
  await ui.press({ key: 'picker' })
  expect((await texts()).slice(1, 3)).toEqual(['● hh:mm  按方案开始', '○ hh:mm  第一件事'])
  await ui.press({ key: 'pick-0' })
  expect((await texts())[0]).toBe('▸ 你「第一件事」之后 · hh:mm　换一条')
  await ui.unmount()
})
