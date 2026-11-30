import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'
import { buildCatchup, firstSentence } from './catchup'
import type { Catchup } from './catchup'
import { SYNC_STYLE } from './style'
import { humanMessages, TranscriptReader } from './transcript'
import type { HumanMessage } from './transcript'
import type { ToggledKeys } from '../types'

// 「进展」面板：一眼只看一件事——在等你回答什么、我正在做什么、或这一轮的结论；
// 下面是要留意的标记（失败、未核实、偏离），再往下是更早的轮次，一轮一行，点开看细节。

const PANE = 'sync-progress'
// 记录文件读到新内容、或回合开始/结束时加一，让面板重画。
const rev = atom({ plugin: 'sync', key: 'rev' } as const, 0, { shape: 'rev-1' })
// 展开着的区块：最新一轮的细节、更早的某一轮。
const toggled = atom({ plugin: 'sync', key: 'toggled' } as const, [] as ToggledKeys, { shape: 'toggled-1' })

const HISTORY_SIZE = 6

// 模块变量只属于本会话的这一份实例；重新加载后从头再读一次。
const reader = new TranscriptReader()
let isWorking = false
let pending: { cancel: () => void } | undefined

function hhmm(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}`
}

function oneLine(s: string, max: number): string {
  const t = s.replace(/<!--.*?-->/gs, '').replace(/^>.*$/gm, '').replace(/\*\*|`/g, '').replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max)}…` : t
}

function turnKey(msg: HumanMessage): string {
  return `turn:${msg.uuid ?? msg.index}`
}

// 同一时刻只读一次：两次读取若同时算出同一段范围，条目会重复。
let inflight: Promise<void> | undefined

// redraw：读到新内容后要不要让面板重画。绘制过程中不能写状态，在那里调用时传 false。
async function refresh($: EngineInterface, redraw = true): Promise<void> {
  if (inflight) return inflight
  inflight = readNew($, redraw).finally(() => {
    inflight = undefined
  })
  return inflight
}

async function readNew($: EngineInterface, redraw: boolean): Promise<void> {
  try {
    if (reader.path === undefined) {
      const { transcriptPath } = await $.session.info()
      if (!transcriptPath) throw new Error('这个会话在本机没有记录文件')
      reader.path = transcriptPath
    }
    const { size } = await $.fs.stat(reader.path)
    const range = reader.plan(size)
    if (!range) return
    const text = await $.fs.read(reader.path, range)
    if (reader.ingest(text, range.length) && redraw) await update($, rev, n => n + 1)
  } catch (err) {
    $.ui.log(`sync: 读会话记录失败：${(err as Error).message}`, { to: 'debug' })
  }
}

// 工具调用很密时合并成一次读取；记录文件常在钩子返回之后才写入，所以稍等一下再读。
// 它挂在每次工具调用上，出错也只记日志，不能影响工具本身。
function scheduleRefresh($: EngineInterface): void {
  if (pending) return
  try {
    pending = $.clock.after(400, () => {
      pending = undefined
      void refresh($)
    })
  } catch (err) {
    pending = undefined
    $.ui.log(`sync: 安排读取失败：${(err as Error).message}`, { to: 'debug' })
  }
}

// 打开面板；给了 msg 就把那一轮展开。
async function openPane($: EngineInterface, msg: HumanMessage | undefined): Promise<void> {
  if (msg) {
    const key = turnKey(msg)
    await update($, toggled, list => (list.includes(key) ? list : [...list, key].slice(-50)))
  }
  await $.ui.open({ id: PANE, title: '进展' })
}

// 从你的消息里找含关键词的最近一条。
export function findByKeyword(humans: readonly HumanMessage[], keyword: string): HumanMessage | undefined {
  const k = keyword.trim().toLowerCase()
  return [...humans].reverse().find(msg => msg.text.toLowerCase().includes(k))
}

// 一轮里要留意的东西：失败的命令、未核实、偏离（同一条只算一次）。
function flags(c: Catchup): { failed: string[]; unverified: string[]; deviated: string[] } {
  return {
    failed: c.commands.filter(x => x.isError).map(x => x.label),
    unverified: [...new Set(c.sync.未核实)],
    deviated: [...new Set(c.sync.偏离)],
  }
}

export function registerProgress(on: On): void {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'catchup',
      description: '打开「进展」面板（/catchup 关键词：展开含它的那一轮）',
    })
    void refresh($)
    return next(e)
  })

  on('command.run', { command: 'catchup' }, async ($, e) => {
    const keyword = e.args.trim()
    await refresh($)
    const hit = keyword === '' ? undefined : findByKeyword(humanMessages(reader.entries), keyword)
    await openPane($, hit)
    return keyword !== '' && !hit ? { text: `没找到含「${keyword}」的消息。`, isTextDisplayOnly: true } : {}
  })

  on('turn.start', async ($, e, next) => {
    isWorking = true
    await update($, rev, n => n + 1)
    return next(e)
  })
  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    isWorking = false
    scheduleRefresh($)
    await update($, rev, n => n + 1)
    return done
  })
  on('tool.call', async ($, e, next) => {
    scheduleRefresh($)
    const result = await next(e)
    scheduleRefresh($)
    return result
  })

  // 右键你的一条消息：在面板里展开那一轮。
  on('ui.render', { component: 'ContextMenu' }, async ($, e, next) => {
    const row = e.props.row
    const selected = e.props.selection?.text
    if (row?.component !== 'UserMessage' && selected === undefined) return next(e)
    const { Button } = $.ui.resolve(e)
    const pick = async () => {
      await refresh($)
      const humans = humanMessages(reader.entries)
      const byRow = row ? humans.find(msg => msg.uuid === row.requestId || msg.promptId === row.requestId) : undefined
      const bySelection = selected ? findByKeyword(humans, selected.slice(0, 200)) : undefined
      const hit = byRow ?? bySelection
      if (!hit) {
        $.ui.toast(`没在记录里找到这条消息（行 id：${row?.requestId ?? '无'}）`)
        return
      }
      await openPane($, hit)
    }
    return <Button key="sync-catchup" onPress={() => void pick()}>在进展面板里看这一轮</Button>
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    await read($, rev)
    // 插件刚加载、还没读过记录时（例如重新加载后面板仍开着），先读一次再画。
    if (reader.path === undefined) await refresh($, false)
    const open = new Set(await read($, toggled))
    const flip = (key: string) =>
      void update($, toggled, list => (list.includes(key) ? list.filter(k => k !== key) : [...list, key].slice(-50)))
    const entries = reader.entries
    const humans = humanMessages(entries)
    if (humans.length === 0) return <Text dimColor>记录里还没有你发的消息。</Text>
    const last = humans[humans.length - 1] as HumanMessage
    const turnOf = (msg: HumanMessage, i: number) =>
      buildCatchup(entries, msg.index, last.index, humans[i + 1]?.index ?? entries.length)
    const now = turnOf(last, humans.length - 1)
    const nowFlags = flags(now)

    // 方框里只放一件事：等你回答 > 正在做 > 这一轮的结论。
    const latestLine = now.lastText ? firstSentence(now.lastText, 60) : ''
    const focus =
      now.questions.length > 0
        ? { title: '? 等你回答', color: 'warning', body: now.questions[now.questions.length - 1] ?? '' }
        : isWorking
          ? { title: '● 进行中', color: 'suggestion', body: latestLine || '刚开始' }
          : { title: '✓ 完成', color: 'success', body: latestLine || '这一轮没有文字回复' }

    const details = (c: Catchup, key: string) => {
      const f = flags(c)
      const lines = [
        ...f.failed.map(t => ({ color: 'error', text: `✗ 失败：${t}` })),
        ...f.unverified.map(t => ({ color: SYNC_STYLE.未核实.color, text: `${SYNC_STYLE.未核实.icon} 未核实：${t}` })),
        ...f.deviated.map(t => ({ color: SYNC_STYLE.偏离.color, text: `${SYNC_STYLE.偏离.icon} 偏离：${t}` })),
        ...c.commits.map(t => ({ color: 'inactive', text: `⬆ ${t}` })),
      ]
      return lines.map((l, i) => (
        <Text key={`${key}-${i}`} color={l.color as 'inactive'}>
          {`  ${l.text}`}
        </Text>
      ))
    }

    const badges = [
      nowFlags.failed.length > 0 && { color: 'error', text: `✗ ${nowFlags.failed.length} 失败` },
      nowFlags.unverified.length > 0 && { color: SYNC_STYLE.未核实.color, text: `? ${nowFlags.unverified.length} 未核实` },
      nowFlags.deviated.length > 0 && { color: SYNC_STYLE.偏离.color, text: `↯ ${nowFlags.deviated.length} 偏离` },
    ].filter((b): b is { color: string; text: string } => Boolean(b))
    const stats = [
      now.files.length > 0 && `改 ${now.files.length} 个文件`,
      now.commits.length > 0 && `${now.commits.length} 次提交`,
    ].filter(Boolean)
    const nowOpen = open.has('now')
    const hasDetails = badges.length > 0 || now.commits.length > 0

    const history = humans
      .map((msg, i) => ({ msg, i }))
      .slice(0, -1)
      .slice(-HISTORY_SIZE)
      .reverse()

    return (
      <Box flexDirection="column">
        <Box flexDirection="column" borderStyle="round" borderColor={focus.color as 'inactive'} paddingX={1}>
          <Text bold color={focus.color as 'inactive'}>
            {focus.title}
          </Text>
          <Text>{focus.body}</Text>
        </Box>

        {badges.length > 0 && (
          <Box flexDirection="row" marginTop={1}>
            {badges.map((b, i) => (
              <Text key={`b${i}`} bold color={b.color as 'inactive'}>
                {`${b.text}　`}
              </Text>
            ))}
          </Box>
        )}
        <Text dimColor>{`你 ${hhmm(last.time)}「${oneLine(last.text, 16)}」之后${stats.length > 0 ? ` · ${stats.join(' · ')}` : ''}`}</Text>
        {hasDetails && (
          <Button key="now" plain dimColor onPress={() => flip('now')}>
            {nowOpen ? '▾ 收起细节' : '▸ 看细节'}
          </Button>
        )}
        {nowOpen && details(now, 'now')}

        {history.length > 0 && (
          <Box flexDirection="column" marginTop={1}>
            <Text dimColor>更早</Text>
            {history.map(({ msg, i }) => {
              const key = turnKey(msg)
              const isOpen = open.has(key)
              const c = turnOf(msg, i)
              const f = flags(c)
              const mark = f.failed.length + f.unverified.length + f.deviated.length > 0 ? ' ·⚠' : ''
              const result = c.lastText ? ` → ${firstSentence(c.lastText, 24)}` : ''
              return (
                <Box key={key} flexDirection="column">
                  <Button key={`h-${msg.index}`} plain dimColor={!isOpen} onPress={() => flip(key)}>
                    {`${isOpen ? '▾' : '▸'} ${hhmm(msg.time)} ${oneLine(msg.text, 14)}${result}${mark}`}
                  </Button>
                  {isOpen && details(c, key)}
                </Box>
              )
            })}
          </Box>
        )}
      </Box>
    )
  })
}
