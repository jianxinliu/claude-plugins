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
  const picks = await ui.findAll({ type: 'Button' })
  expect(logs).toEqual([])
  // 时刻按本机时区显示，只比对格式和顺序。
  expect(picks.map(b => b.text?.replace(/\d\d:\d\d/, 'hh:mm'))).toEqual(['● hh:mm  按方案开始', '○ hh:mm  第一件事'])
  expect((await ui.find({ type: 'Text', text: /条命令/ }))?.text).toBe('▶ 1 条命令 · 1 失败')
  expect(await ui.find({ type: 'Text', text: /跑检查/ })).toBeDefined()
  await ui.press({ key: 'pick-0' })
  expect((await ui.findAll({ type: 'Button' })).map(b => b.text?.slice(0, 1))).toEqual(['○', '●'])
  await ui.unmount()
})
