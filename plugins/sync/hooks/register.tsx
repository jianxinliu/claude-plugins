import type { EngineInterface, Register } from 'claude-code'
import { buildCatchup, catchupMarkdown } from './catchup'
import { findSyncBlock, isEmpty, parseSync, SYNC_KINDS } from './parse'
import type { SyncKind } from './parse'

// 每栏的图标和主题色。「偏离」「未核实」是最需要读者停下来看的，用警示色。
const STYLE: Record<SyncKind, { icon: string; color: 'claude' | 'suggestion' | 'warning' | 'permission' }> = {
  决定: { icon: '◆', color: 'claude' },
  假设: { icon: '◇', color: 'suggestion' },
  未核实: { icon: '?', color: 'warning' },
  偏离: { icon: '↯', color: 'permission' },
}

// 一次最多读记录文件尾部这么多字节（引擎上限 4 MiB）。
const TAIL_BYTES = 4 * 1024 * 1024

async function readTranscriptTail($: EngineInterface): Promise<{ lines: string[]; isTruncated: boolean }> {
  const { transcriptPath } = await $.session.info()
  if (!transcriptPath) throw new Error('这个会话在本机没有记录文件')
  const { size } = await $.fs.stat(transcriptPath)
  const offset = Math.max(0, size - TAIL_BYTES)
  const text = await $.fs.read(transcriptPath, { offset, length: TAIL_BYTES })
  const lines = text.split('\n')
  // 从中间开始读时，第一行多半是半行，丢掉。
  if (offset > 0) lines.shift()
  return { lines, isTruncated: offset > 0 }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'catchup',
      description: '你上次发消息之后发生了什么（/catchup 3 从倒数第 3 条算起）',
    })
    return next(e)
  })

  // 只给人看（isTextDisplayOnly），不进模型的上下文：回看是人的事，不该占模型的窗口。
  on('command.run', { command: 'catchup' }, async ($, e) => {
    const n = Number.parseInt(e.args.trim(), 10)
    const back = Number.isInteger(n) && n > 0 ? n : 1
    try {
      const { lines, isTruncated } = await readTranscriptTail($)
      const home = await $.env.get('HOME').catch(() => undefined)
      return { text: catchupMarkdown(buildCatchup(lines, back, isTruncated), home), isTextDisplayOnly: true }
    } catch (err) {
      return { text: `回看摘要生成失败：${(err as Error).message}`, isTextDisplayOnly: true }
    }
  })

  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    if (e.props.isSummary) return next(e)
    const split = findSyncBlock(e.props.text)
    if (!split) return next(e)
    const { Box, Markdown, Text } = $.ui.resolve(e)
    const items = parseSync(split.body)

    const children = []
    // 同步块之前的正文仍交给下层（其他插件、引擎）画，保留回复开头的圆点和原有排版。
    if (split.before.trim() !== '') {
      children.push(await next({ ...e, props: { ...e.props, text: split.before.trimEnd() } }))
    }
    // 四栏全空：模型照规则不该写这个块，写了也不画，什么都不占。
    if (!isEmpty(items)) {
      children.push(
        <Box key="sync" flexDirection="column" borderStyle="round" borderColor="inactive" paddingX={1} marginTop={1}>
          <Text dimColor>⇄ 这一轮你需要知道的</Text>
          {SYNC_KINDS.filter(k => items[k].length > 0).map(k => (
            <Box key={k} flexDirection="column" marginTop={1}>
              <Text bold color={STYLE[k].color}>
                {STYLE[k].icon} {k}
              </Text>
              <Markdown text={items[k].map(t => `- ${t}`).join('\n')} />
            </Box>
          ))}
        </Box>,
      )
    }
    if (split.after.trim() !== '') children.push(<Markdown key="after" text={split.after.trim()} />)
    if (children.length === 0) return next({ ...e, props: { ...e.props, text: '' } })
    return <Box flexDirection="column">{children}</Box>
  })
}
