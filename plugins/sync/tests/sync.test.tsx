import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import { findSyncBlock, isEmpty, parseSync } from '../hooks/parse'

const MSG = { plugin: 'sync', component: 'AssistantMessage', requestId: 'msg-1' } as const

function engineDrawsText(on: On) {
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine:{(e.props as { text: string }).text}</Text>
  })
}

test('按栏名分条，续行接到上一条，占位的「无」不算', () => {
  const items = parseSync(['决定：用 worktree 分支', '假设：正式版先画', '  续写一行', '未核实：无', '偏离: 没先问你'].join('\n'))
  expect(items.决定).toEqual(['用 worktree 分支'])
  expect(items.假设).toEqual(['正式版先画 续写一行'])
  expect(items.未核实).toEqual([])
  expect(items.偏离).toEqual(['没先问你'])
  expect(isEmpty(parseSync('未核实：无\n随便一行'))).toBe(true)
})

test('跳过别的代码块里写的 ```sync，没写完的块不认', () => {
  const nested = ['````markdown', '```sync', '决定：示例', '```', '````', '正文'].join('\n')
  expect(findSyncBlock(nested)).toBeUndefined()
  expect(findSyncBlock('正文\n```sync\n决定：x')).toBeUndefined()
  const split = findSyncBlock('正文\n```sync\n决定：x\n```\n尾巴')
  expect(split).toEqual({ before: '正文', body: '决定：x', after: '尾巴' })
})

test('正文交给下层画，同步块只画有内容的栏', async ($, on) => {
  engineDrawsText(on)
  const text = '改好了。\n\n```sync\n决定：放进新插件\n未核实：手机端效果\n```'
  const ui = await $.ui.mount({ ...MSG, surface: 'desktop', props: { text, isFirstOfReply: true } })
  expect((await ui.find({ type: 'Text', text: /^engine:/ }))?.text).toBe('engine:改好了。')
  const headers = (await ui.findAll({ type: 'Text', text: /^[◆◇?↯] / })).map(t => t.text)
  expect(headers).toEqual(['◆ 决定', '? 未核实'])
  expect((await ui.findAll({ type: 'Markdown' })).map(m => m.text)).toEqual(['- 放进新插件', '- 手机端效果'])
  await ui.unmount()
})

test('四栏全空时不画框，没有同步块时原样交给下层', async ($, on) => {
  engineDrawsText(on)
  const empty = await $.ui.mount({ ...MSG, surface: 'desktop', props: { text: '好。\n```sync\n假设：无\n```', isFirstOfReply: true } })
  expect(await empty.find({ type: 'Text', text: /这一轮/ })).toBeUndefined()
  await empty.unmount()
  const plain = await $.ui.mount({ ...MSG, surface: 'desktop', props: { text: '普通回复', isFirstOfReply: true } })
  expect((await plain.find({ type: 'Text' }))?.text).toBe('engine:普通回复')
  await plain.unmount()
})
