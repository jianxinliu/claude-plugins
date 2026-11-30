import { expect, test } from 'claude-code/testing'
import { buildCatchup, firstSentence } from '../hooks/catchup'
import { findByKeyword } from '../hooks/progress'
import { displayText, humanMessages, parseLines } from '../hooks/transcript'

const human = (text: string, time: string, uuid: string) =>
  JSON.stringify({ type: 'user', uuid, timestamp: time, origin: { kind: 'human' }, message: { content: text } })
const notice = (text: string) =>
  JSON.stringify({ type: 'user', origin: { kind: 'task-notification' }, message: { content: text } })
const tool = (id: string, name: string, input: Record<string, unknown>, isSidechain = false) =>
  JSON.stringify({ type: 'assistant', isSidechain, message: { content: [{ type: 'tool_use', id, name, input }] } })
const result = (id: string, isError: boolean) =>
  JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content: '很长的输出' }] } })
const say = (text: string) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } })

const ENTRIES = parseLines([
  '{"type":"user","message":{"con', // 尾部读取时被截断的半行
  JSON.stringify({ type: 'attachment' }),
  human('第一件事', '2026-11-30T08:00:00Z', 'u1'),
  tool('a0', 'Edit', { file_path: '/h/old.ts', old_string: '很大', new_string: '很大' }),
  tool('q0', 'AskUserQuestion', { questions: [{ question: '要开始吗？' }] }),
  human('按方案开始', '2026-11-30T09:00:00Z', 'u2'),
  say('先读代码。'),
  tool('r1', 'Read', { file_path: '/h/x/a.ts' }),
  tool('r2', 'Grep', { pattern: 'next' }),
  tool('a1', 'Edit', { file_path: '/h/x/a.ts' }),
  tool('a2', 'Edit', { file_path: '/h/x/a.ts' }),
  tool('p1', 'mcp__ccd_turn__update_plan', { advance: true }),
  tool('a3', 'Bash', { command: 'git -C w commit -q -m "sync 0.1.0：同步块"', description: '提交原型' }),
  result('a3', false),
  tool('a4', 'Bash', { command: 'make check', description: '跑检查' }),
  result('a4', true),
  tool('a5', 'Edit', { file_path: '/h/sub.ts' }, true),
  tool('a6', 'Agent', { description: '查接口' }),
  JSON.stringify({ type: 'attachment', uuid: 'u3', timestamp: '2026-11-30T09:05:00Z', attachment: { type: 'queued_command', prompt: '再视觉化一些', origin: { kind: 'human' } } }),
  notice('<task-notification><summary>后台任务结束</summary></task-notification>'),
  say('改好了。\n```sync\n未核实：手机端\n```'),
  tool('a7', 'mcp__ccd_turn__wrap_up', { recap: 'r', ask: '画出来了吗？' }),
])

test('读记录：只留对话条目，丢掉大字段', () => {
  expect(ENTRIES.every(e => e.type === 'user' || e.type === 'assistant')).toBe(true)
  const edit = ENTRIES.find(e => JSON.stringify(e).includes('old.ts'))
  expect(JSON.stringify(edit)).not.toContain('old_string')
  expect(humanMessages(ENTRIES).map(h => h.text)).toEqual(['第一件事', '按方案开始', '再视觉化一些'])
  expect(displayText('<command-name>/catchup</command-name>\n<command-message>catchup</command-message>\n<command-args>方案</command-args>')).toBe('/catchup 方案')
})

test('从你选的消息算起：通知和子 agent 内部不算，答过的问题不算在等你', () => {
  const [first, second, last] = humanMessages(ENTRIES)
  const c = buildCatchup(ENTRIES, second?.index ?? 0, last?.index ?? 0)
  expect(c.files).toEqual([{ path: '/h/x/a.ts', edits: 2 }])
  expect(c.commands).toEqual([
    { label: '提交原型', isError: false },
    { label: '跑检查', isError: true },
  ])
  expect(c.commits).toEqual(['sync 0.1.0：同步块'])
  expect(c.agents).toEqual(['查接口'])
  expect(c.questions).toEqual(['画出来了吗？'])
  expect(c.sync.未核实).toEqual(['手机端'])
  const all = buildCatchup(ENTRIES, first?.index ?? 0, last?.index ?? 0)
  expect(all.files.map(f => f.path)).toEqual(['/h/old.ts', '/h/x/a.ts'])
  expect(all.questions).toEqual(['画出来了吗？'])
})

test('按关键词找最近一条含它的消息', () => {
  const humans = humanMessages(ENTRIES)
  expect(findByKeyword(humans, '方案')?.text).toBe('按方案开始')
  expect(findByKeyword(humans, '不存在')).toBeUndefined()
})

test('一轮的范围：到你下一条消息为止；最后一段文字取第一句', () => {
  const [first, second, last] = humanMessages(ENTRIES)
  const firstTurn = buildCatchup(ENTRIES, first?.index ?? 0, last?.index ?? 0, second?.index)
  expect(firstTurn.files.map(f => f.path)).toEqual(['/h/old.ts'])
  expect(firstTurn.questions).toEqual([])
  const secondTurn = buildCatchup(ENTRIES, second?.index ?? 0, last?.index ?? 0, last?.index)
  expect(secondTurn.lastText).toBe('先读代码。')
  expect(firstSentence('**改好了**。后面还有\n第二行')).toBe('改好了。')
  expect(firstSentence('```sync\n决定：x\n```\n## 结论：可以用')).toBe('结论：可以用')
})

test('只有图片的消息显示为 [图片]，斜杠命令不算消息', () => {
  const es = parseLines([
    JSON.stringify({ type: 'user', uuid: 'c1', origin: { kind: 'human' }, message: { content: '<command-name>/catchup</command-name>' } }),
    JSON.stringify({ type: 'user', uuid: 'i1', origin: { kind: 'human' }, message: { content: [{ type: 'image' }, { type: 'text', text: '太多啦' }] } }),
  ])
  expect(humanMessages(es).map(m => m.text)).toEqual(['[图片] 太多啦'])
})
