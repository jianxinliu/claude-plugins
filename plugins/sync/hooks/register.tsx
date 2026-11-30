import type { Register } from 'claude-code'
import { findSyncBlock, isEmpty, parseSync, SYNC_KINDS } from './parse'
import type { SyncKind } from './parse'

// 每栏的图标和主题色。「偏离」「未核实」是最需要读者停下来看的，用警示色。
const STYLE: Record<SyncKind, { icon: string; color: 'claude' | 'suggestion' | 'warning' | 'permission' }> = {
  决定: { icon: '◆', color: 'claude' },
  假设: { icon: '◇', color: 'suggestion' },
  未核实: { icon: '?', color: 'warning' },
  偏离: { icon: '↯', color: 'permission' },
}

export const register: Register = on => {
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
