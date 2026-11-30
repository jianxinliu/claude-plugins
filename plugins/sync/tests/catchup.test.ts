import { expect, test } from 'claude-code/testing'
import { buildCatchup, catchupMarkdown } from '../hooks/catchup'

const human = (text: string, time: string) =>
  JSON.stringify({ type: 'user', timestamp: time, origin: { kind: 'human' }, message: { content: text } })
const notice = (text: string) =>
  JSON.stringify({ type: 'user', origin: { kind: 'task-notification' }, message: { content: text } })
const tool = (id: string, name: string, input: Record<string, unknown>, isSidechain = false) =>
  JSON.stringify({ type: 'assistant', isSidechain, message: { content: [{ type: 'tool_use', id, name, input }] } })
const result = (id: string, isError: boolean) =>
  JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: isError }] } })
const say = (text: string) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } })

const LOG = [
  '{"type":"user","message":{"con', // 尾部读取时被截断的半行
  human('第一件事', '2026-11-30T08:00:00Z'),
  tool('a0', 'Edit', { file_path: '/h/old.ts' }),
  tool('q0', 'AskUserQuestion', { questions: [{ question: '要开始吗？' }] }),
  human('按方案开始', '2026-11-30T09:00:00Z'),
  tool('a1', 'Edit', { file_path: '/h/x/a.ts' }),
  tool('a2', 'Edit', { file_path: '/h/x/a.ts' }),
  tool('a3', 'Bash', { command: 'git -C w commit -q -m "sync 0.1.0：同步块"', description: '提交原型' }),
  result('a3', false),
  tool('a4', 'Bash', { command: 'make check', description: '跑检查' }),
  result('a4', true),
  tool('a5', 'Edit', { file_path: '/h/sub.ts' }, true),
  tool('a6', 'Agent', { description: '查接口' }),
  notice('<task-notification>后台任务结束</task-notification>'),
  say('改好了。\n```sync\n未核实：手机端\n```'),
  tool('a7', 'mcp__ccd_turn__wrap_up', { recap: 'r', ask: '画出来了吗？' }),
]

test('从最近一条你本人的消息算起，通知和子 agent 内部不算', () => {
  const c = buildCatchup(LOG, 1, false)
  expect(c.since?.text).toBe('按方案开始')
  expect(c.humanCount).toBe(2)
  expect(c.files).toEqual([{ path: '/h/x/a.ts', edits: 2 }])
  expect(c.commands).toEqual([
    { label: '提交原型', isError: false },
    { label: '跑检查', isError: true },
  ])
  expect(c.commits).toEqual(['sync 0.1.0：同步块'])
  expect(c.agents).toEqual(['查接口'])
  expect(c.questions).toEqual(['画出来了吗？'])
  expect(c.sync.未核实).toEqual(['手机端'])
})

test('往回数第 2 条，把更早的改动也算进来；超出时说明', () => {
  const two = buildCatchup(LOG, 2, false)
  expect(two.files.map(f => f.path)).toEqual(['/h/old.ts', '/h/x/a.ts'])
  // 「要开始吗？」在你最后一条消息之前，已经答过了，不算在等你。
  expect(two.questions).toEqual(['画出来了吗？'])
  expect(catchupMarkdown(two, '/h')).toContain('**改过的文件**（`~/` 下）\n- `old.ts`\n- `x/a.ts` ×2')
  expect(catchupMarkdown(buildCatchup(LOG, 5, false))).toContain('只有 2 条')
})

test('排成 markdown：数量、失败命令、等你的问题，路径缩成 ~', () => {
  const md = catchupMarkdown(buildCatchup(LOG, 1, true), '/h')
  expect(md).toContain('你说「按方案开始」之后')
  expect(md).toContain('只读了最近 4 MiB')
  expect(md).toContain('改了 1 个文件，跑了 2 条命令（1 条失败），1 次提交或推送，派出 1 个子 agent 或会话。')
  expect(md).toContain('- 画出来了吗？')
  expect(md).toContain('- `~/x/a.ts` ×2')
  expect(md).toContain('- 未核实：手机端')
  expect(md).toContain('**失败的命令**\n- 跑检查')
})
