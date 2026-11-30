import { atom, read, update } from 'claude-code'
import type { EngineInterface, On, RenderChildren } from 'claude-code'
import { buildCatchup, commonDir } from './catchup'
import { SYNC_KINDS } from './parse'
import { SYNC_STYLE } from './style'
import { buildTimeline, phaseLine } from './timeline'
import type { PhaseKind } from './timeline'
import { humanMessages, TranscriptReader } from './transcript'
import type { HumanMessage } from './transcript'
import type { SinceId } from '../types'

// 「进展」面板：选你的一条消息，看它之后发生了什么——统计、在等你回答的问题、同步块汇总、过程时间线。
// 选最近一条时，看到的就是当前这一轮的实时进展。

const PANE = 'sync-progress'
const since = atom({ plugin: 'sync', key: 'since' } as const, null as SinceId, { shape: 'since-1' })
// 记录文件读到新内容、或回合开始/结束时加一，让面板重画。
const rev = atom({ plugin: 'sync', key: 'rev' } as const, 0, { shape: 'rev-1' })

const PICKER_SIZE = 5
const PHASE_STYLE: Record<PhaseKind, { icon: string; color: 'suggestion' | 'claude' | 'success' | 'permission' | 'warning' | 'inactive' }> = {
  查看: { icon: '◎', color: 'suggestion' },
  修改: { icon: '✎', color: 'claude' },
  运行: { icon: '▶', color: 'success' },
  派出: { icon: '⇢', color: 'permission' },
  提问: { icon: '?', color: 'warning' },
  其他: { icon: '·', color: 'inactive' },
}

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

function minutes(from: string, to: string): string {
  const ms = new Date(to).getTime() - new Date(from).getTime()
  if (!Number.isFinite(ms) || ms < 60_000) return ''
  return ms < 3_600_000 ? `${Math.round(ms / 60_000)} 分钟` : `${(ms / 3_600_000).toFixed(1)} 小时`
}

function oneLine(s: string, max: number): string {
  const t = s.replace(/<!--.*?-->/gs, '').replace(/^>.*$/gm, '').replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max)}…` : t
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

async function openPane($: EngineInterface, sinceId: SinceId): Promise<void> {
  await update($, since, () => sinceId)
  await refresh($)
  await $.ui.open({ id: PANE, title: '进展' })
}

// 从你的消息里找含关键词的最近一条。
export function findByKeyword(humans: readonly HumanMessage[], keyword: string): HumanMessage | undefined {
  const k = keyword.trim().toLowerCase()
  return [...humans].reverse().find(msg => msg.text.toLowerCase().includes(k))
}

export function registerProgress(on: On): void {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'catchup',
      description: '打开「进展」面板：你的某条消息之后发生了什么（/catchup 关键词 从含它的消息算起）',
    })
    void refresh($)
    return next(e)
  })

  on('command.run', { command: 'catchup' }, async ($, e) => {
    const keyword = e.args.trim()
    if (keyword === '') {
      await openPane($, null)
      return {}
    }
    await refresh($)
    const hit = findByKeyword(humanMessages(reader.entries), keyword)
    await openPane($, hit?.uuid ?? null)
    return hit ? {} : { text: `没找到含「${keyword}」的消息，面板显示的是你最近一条之后的进展。`, isTextDisplayOnly: true }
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

  // 右键你的一条消息：从这条之后回看。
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
      await openPane($, hit.uuid ?? null)
    }
    return <Button key="sync-catchup" onPress={() => void pick()}>从这条之后回看</Button>
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    await read($, rev)
    // 插件刚加载、还没读过记录时（例如重新加载后面板仍开着），先读一次再画。
    if (reader.path === undefined) await refresh($, false)
    const sinceId = await read($, since)
    const entries = reader.entries
    const humans = humanMessages(entries)
    if (humans.length === 0) return <Text dimColor>记录里还没有你发的消息。</Text>
    const last = humans[humans.length - 1] as HumanMessage
    const start = (sinceId !== null && humans.find(msg => msg.uuid === sinceId)) || last
    const c = buildCatchup(entries, start.index, last.index)
    const turns = buildTimeline(entries, start.index)
    const failed = c.commands.filter(x => x.isError).length
    const dir = commonDir(c.files.map(f => f.path))
    const home = await $.env.get('HOME').catch(() => undefined)
    const short = (p: string) => (home && p.startsWith(home) ? `~${p.slice(home.length)}` : p)

    const chip = (key: string, text: string, color: string) => (
      <Box key={key} borderStyle="round" borderColor={color as 'inactive'} paddingX={1} marginRight={1}>
        <Text color={color as 'inactive'}>{text}</Text>
      </Box>
    )
    const section = (key: string, title: string, children: RenderChildren) => (
      <Box key={key} flexDirection="column" marginTop={1}>
        <Text bold>{title}</Text>
        {children}
      </Box>
    )

    const picker = humans.slice(-PICKER_SIZE).reverse().map(msg => {
      const isOn = msg.index === start.index
      const label = `${isOn ? '●' : '○'} ${hhmm(msg.time)}  ${oneLine(msg.text, 36) || '（空消息）'}`
      return (
        <Button key={`pick-${msg.index}`} plain dimColor={!isOn} onPress={() => void update($, since, () => (msg === last ? null : (msg.uuid ?? null)))}>
          {label}
        </Button>
      )
    })

    const chips = [
      c.files.length > 0 && chip('files', `✎ ${c.files.length} 个文件`, 'claude'),
      c.commands.length > 0 && chip('cmds', `▶ ${c.commands.length} 条命令${failed > 0 ? ` · ${failed} 失败` : ''}`, failed > 0 ? 'error' : 'success'),
      c.commits.length > 0 && chip('commits', `⬆ ${c.commits.length} 次提交`, 'suggestion'),
      c.agents.length > 0 && chip('agents', `⇢ ${c.agents.length} 个派出`, 'permission'),
      isWorking && start === last && chip('working', '● 进行中', 'warning'),
    ].filter(Boolean)

    const syncKinds = SYNC_KINDS.filter(k => c.sync[k].length > 0)

    return (
      <Box flexDirection="column">
        <Text dimColor>从哪条消息之后看（点选）</Text>
        {picker}
        <Box flexDirection="row" flexWrap="wrap" marginTop={1}>
          {chips.length > 0 ? chips : <Text dimColor>这之后还没有改文件、跑命令。</Text>}
        </Box>

        {c.questions.length > 0 && (
          <Box flexDirection="column" borderStyle="round" borderColor="warning" paddingX={1} marginTop={1}>
            <Text bold color="warning">? 在等你</Text>
            {c.questions.map((q, i) => <Text key={`q${i}`}>{q}</Text>)}
          </Box>
        )}

        {syncKinds.length > 0 &&
          section(
            'sync',
            '同步块里提过的',
            syncKinds.map(k => (
              <Box key={`s-${k}`} flexDirection="column">
                {c.sync[k].map((t, i) => (
                  <Text key={`s-${k}-${i}`}>
                    <Text color={SYNC_STYLE[k].color}>{SYNC_STYLE[k].icon} {k}</Text> {t}
                  </Text>
                ))}
              </Box>
            )),
          )}

        {section(
          'timeline',
          '过程',
          turns.map((turn, ti) => {
            const lastPhase = [...turn.steps].reverse().find(s => 'phase' in s)
            const endTime = lastPhase && 'phase' in lastPhase ? lastPhase.phase.end : turn.start
            const isLive = isWorking && ti === turns.length - 1
            return (
              <Box key={`t${ti}`} flexDirection="column" marginTop={ti === 0 ? 0 : 1}>
                <Text bold={turn.from === 'human'} dimColor={turn.from !== 'human'}>
                  {turn.from === 'human' ? '你' : '通知'} {hhmm(turn.start)}　{turn.trigger}
                  {minutes(turn.start, endTime) && <Text dimColor>　· {minutes(turn.start, endTime)}</Text>}
                </Text>
                {turn.steps.map((step, si) => {
                  const isLast = si === turn.steps.length - 1
                  if ('note' in step) {
                    return (
                      <Text key={`n${si}`} dimColor italic>
                        │ {step.note}
                      </Text>
                    )
                  }
                  const st = PHASE_STYLE[step.phase.kind]
                  return (
                    <Text key={`p${si}`}>
                      <Text dimColor>│ </Text>
                      <Text color={st.color}>{st.icon} </Text>
                      {phaseLine(step.phase)}
                      {step.phase.errors > 0 && <Text color="error">　✗ {step.phase.errors} 失败</Text>}
                      {isLive && isLast && <Text color="warning">　…进行中</Text>}
                    </Text>
                  )
                })}
              </Box>
            )
          }),
        )}

        {c.files.length > 0 &&
          section(
            'files',
            dir ? `改过的文件（${short(dir)}/ 下）` : '改过的文件',
            c.files.map(f => (
              <Text key={f.path} dimColor>
                {dir ? f.path.slice(dir.length + 1) : short(f.path)}
                {f.edits > 1 ? ` ×${f.edits}` : ''}
              </Text>
            )),
          )}
        {reader.isTruncated && <Text dimColor>记录文件较大，只读了最近 4 MiB。</Text>}
      </Box>
    )
  })
}
