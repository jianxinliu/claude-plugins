import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import { isSyncEmpty, parseSync } from '../hooks/sync'

const MSG = { plugin: 'lucid', component: 'AssistantMessage', requestId: 'msg-9' } as const

function engineDrawsText(on: On) {
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine:{(e.props as { text: string }).text}</Text>
  })
}

test('按栏名分条，续行接到上一条，占位的「无」不算', () => {
  const items = parseSync(['决定：用 worktree 分支', '假设：正式版先画', '  续写一行', '未核实：无', '- 偏离: 没先问你'].join('\n'))
  expect(items.决定).toEqual(['用 worktree 分支'])
  expect(items.假设).toEqual(['正式版先画 续写一行'])
  expect(items.未核实).toEqual([])
  expect(items.偏离).toEqual(['没先问你'])
  expect(isSyncEmpty(parseSync('未核实：无\n不带栏名的一行'))).toBe(true)
})

for (const surface of ['desktop', 'terminal'] as const) {
  test(`${surface}：和高亮框同在一条回复里时都画出来，同步块只画有内容的栏`, async ($, on) => {
    engineDrawsText(on)
    const text = '改好了。\n\n```callout key\n要点\n```\n\n```sync\n决定：放进 Lucid\n未核实：手机端\n```'
    const ui = await $.ui.mount({ ...MSG, surface, props: { text, isFirstOfReply: true } })
    expect((await ui.find({ type: 'Text', text: /^engine:/ }))?.text).toBe('engine:改好了。')
    expect(await ui.find({ type: 'Text', text: /重点/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /这一轮你需要知道的/ })).toBeDefined()
    const headers = (await ui.findAll({ type: 'Text', text: /^[◆◇?↯] / })).map(t => t.text)
    expect(headers).toEqual(['◆ 决定', '? 未核实'])
    const md = (await ui.findAll({ type: 'Markdown' })).map(m => m.text)
    expect(md).toContain('- 放进 Lucid')
    expect(md).toContain('- 手机端')
    await ui.unmount()
  })
}

test('四栏全空时不画框，正文照常', async ($, on) => {
  engineDrawsText(on)
  const ui = await $.ui.mount({ ...MSG, surface: 'desktop', props: { text: '好。\n```sync\n假设：无\n```', isFirstOfReply: true } })
  expect(await ui.find({ type: 'Text', text: /这一轮/ })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /^engine:/ }))?.text).toBe('engine:好。')
  await ui.unmount()
})
