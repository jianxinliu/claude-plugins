// 回看摘要：从会话记录（JSONL）里整理出「你某条消息之后发生了什么」。
// 只做归纳，不调用模型：内容全部来自记录里真实发生的工具调用和回复，不会凭空多出或改写。

import { findSyncBlock, parseSync, SYNC_KINDS } from './parse'
import type { SyncItems } from './parse'

type Block = { type?: string; name?: string; id?: string; input?: Record<string, unknown>; text?: string; tool_use_id?: string; is_error?: boolean }
type Entry = {
  type?: string
  timestamp?: string
  isSidechain?: boolean
  origin?: { kind?: string }
  message?: { content?: string | Block[] }
}

export type Catchup = {
  since?: { time: string; text: string }
  humanCount: number
  files: { path: string; edits: number }[]
  commands: { label: string; isError: boolean }[]
  commits: string[]
  agents: string[]
  questions: string[]
  sync: SyncItems
  lastText?: string
  isTruncated: boolean
}

const EDIT_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit', 'MultiEdit'])

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v !== '' ? v : undefined
}

// lines：记录文件按行切开；跳过不是 JSON 的行（读的是文件尾部时，第一行可能被截断）。
// back：从最近第几条你本人的消息算起，1 是最近一条。
export function buildCatchup(lines: readonly string[], back: number, isTruncated: boolean): Catchup {
  const entries: Entry[] = []
  for (const line of lines) {
    if (line.trim() === '') continue
    try {
      entries.push(JSON.parse(line) as Entry)
    } catch {
      // 文件尾部读取时被截断的首行，或正在写入的末行：丢掉不影响归纳。
    }
  }
  const humanIdx = entries.flatMap((en, i) => (en.type === 'user' && en.origin?.kind === 'human' ? [i] : []))
  const startIdx = humanIdx.length >= back ? humanIdx[humanIdx.length - back] : undefined
  const start = startIdx === undefined ? undefined : entries[startIdx]
  const startText = start ? contentText(start) : undefined

  const files = new Map<string, number>()
  const commands: { id: string; label: string }[] = []
  const errors = new Set<string>()
  const commits: string[] = []
  const agents: string[] = []
  const questions: string[] = []
  const sync: SyncItems = { 决定: [], 假设: [], 未核实: [], 偏离: [] }
  let lastText: string | undefined

  // 只有你最后一条消息之后提的问题才算「在等你」，更早的已经被你回答过了。
  const lastHuman = humanIdx[humanIdx.length - 1] ?? -1
  const from = startIdx === undefined ? 0 : startIdx + 1
  for (const [offset, en] of entries.slice(from).entries()) {
    const isPending = from + offset > lastHuman
    // 子 agent 的内部过程不算进来，只看它被派出去这件事。
    if (en.isSidechain) continue
    const content = en.message?.content
    if (!Array.isArray(content)) continue
    for (const b of content) {
      if (en.type === 'assistant' && b.type === 'tool_use' && b.name) {
        const input = b.input ?? {}
        if (EDIT_TOOLS.has(b.name)) {
          const path = str(input.file_path) ?? str(input.notebook_path)
          if (path) files.set(path, (files.get(path) ?? 0) + 1)
        } else if (b.name === 'Bash') {
          const cmd = str(input.command) ?? ''
          const label = str(input.description) ?? cmd.split('\n')[0]?.slice(0, 80) ?? ''
          if (b.id) commands.push({ id: b.id, label })
          const commit = /git\b[^\n]*\bcommit\b[^\n]*-m\s+["']([^"'\n]+)/.exec(cmd)
          if (commit?.[1]) commits.push(commit[1])
          if (/\bgit\b[^\n|;&]*\bpush\b/.test(cmd)) commits.push(`推送：${label}`)
        } else if (b.name === 'Agent' || b.name === 'Task') {
          agents.push(str(input.description) ?? '子 agent')
        } else if (b.name.endsWith('start_session')) {
          agents.push(`新会话：${str(input.title) ?? ''}`)
        } else if (b.name === 'AskUserQuestion') {
          const qs = Array.isArray(input.questions) ? (input.questions as { question?: string }[]) : []
          if (isPending) for (const q of qs) if (q.question) questions.push(q.question)
        } else if (b.name.endsWith('wrap_up') && str(input.ask) && isPending) {
          questions.push(str(input.ask) ?? '')
        }
      } else if (en.type === 'user' && b.type === 'tool_result' && b.is_error && b.tool_use_id) {
        errors.add(b.tool_use_id)
      } else if (en.type === 'assistant' && b.type === 'text' && b.text?.trim()) {
        lastText = b.text
        const block = findSyncBlock(b.text)
        if (block) {
          const items = parseSync(block.body)
          for (const k of SYNC_KINDS) sync[k].push(...items[k])
        }
      }
    }
  }

  return {
    since: start && startText !== undefined ? { time: start.timestamp ?? '', text: startText } : undefined,
    humanCount: humanIdx.length,
    files: [...files].map(([path, edits]) => ({ path, edits })),
    commands: commands.map(c => ({ label: c.label, isError: errors.has(c.id) })),
    commits,
    agents,
    questions,
    sync,
    lastText,
    isTruncated,
  }
}

function commonDir(paths: readonly string[]): string | undefined {
  if (paths.length === 0) return undefined
  const parts = paths.map(p => p.split('/').slice(0, -1))
  const first = parts[0] ?? []
  let n = 0
  while (n < first.length && parts.every(ps => ps[n] === first[n])) n++
  const dir = first.slice(0, n).join('/')
  return dir === '' ? undefined : dir
}

function contentText(en: Entry): string {
  const c = en.message?.content
  if (typeof c === 'string') return c
  return (c ?? []).flatMap(b => (b.type === 'text' && b.text ? [b.text] : [])).join('\n')
}

function oneLine(s: string, max: number): string {
  const flat = s.replace(/<!--.*?-->/gs, '').replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

function clock(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

const MAX_LIST = 8

function list<T>(items: readonly T[], show: (t: T) => string): string[] {
  const lines = items.slice(-MAX_LIST).map(t => `- ${show(t)}`)
  if (items.length > MAX_LIST) lines.unshift(`- …前面还有 ${items.length - MAX_LIST} 条`)
  return lines
}

// 把摘要排成 markdown。没有内容的部分整段不写。
export function catchupMarkdown(c: Catchup, home?: string): string {
  if (!c.since) {
    return c.humanCount === 0
      ? '记录里还没有你发的消息。'
      : `记录里只有 ${c.humanCount} 条你发的消息，往回数不了这么多。`
  }
  const short = (p: string) => (home && p.startsWith(home) ? `~${p.slice(home.length)}` : p)
  const dir = commonDir(c.files.map(f => f.path))
  const out: string[] = [`**从 ${clock(c.since.time)} 你说「${oneLine(c.since.text, 40)}」之后**`]
  if (c.isTruncated) out.push('_记录文件太大，只读了最近 4 MiB，更早的可能没算进来。_')

  const failed = c.commands.filter(x => x.isError)
  const facts = [
    c.files.length > 0 && `改了 ${c.files.length} 个文件`,
    c.commands.length > 0 && `跑了 ${c.commands.length} 条命令${failed.length > 0 ? `（${failed.length} 条失败）` : ''}`,
    c.commits.length > 0 && `${c.commits.length} 次提交或推送`,
    c.agents.length > 0 && `派出 ${c.agents.length} 个子 agent 或会话`,
  ].filter(Boolean)
  out.push(facts.length > 0 ? facts.join('，') + '。' : '没有改文件、跑命令。')

  if (c.questions.length > 0) out.push('', '**在等你**', ...list(c.questions, q => q))
  const syncKinds = SYNC_KINDS.filter(k => c.sync[k].length > 0)
  if (syncKinds.length > 0) {
    out.push('', '**同步块里提过的**')
    for (const k of syncKinds) out.push(...list(c.sync[k], t => `${k}：${t}`))
  }
  if (c.files.length > 0) {
    // 文件都在同一个目录下时，目录只写一次，列表里写相对路径。
    const rel = (p: string) => (dir && c.files.length > 1 ? p.slice(dir.length + 1) : short(p))
    out.push('', dir && c.files.length > 1 ? `**改过的文件**（\`${short(dir)}/\` 下）` : '**改过的文件**')
    out.push(...list(c.files, f => `\`${rel(f.path)}\`${f.edits > 1 ? ` ×${f.edits}` : ''}`))
  }
  if (c.commits.length > 0) out.push('', '**提交 / 推送**', ...list(c.commits, x => x))
  if (failed.length > 0) out.push('', '**失败的命令**', ...list(failed, x => x.label))
  if (c.agents.length > 0) out.push('', '**派出去的**', ...list(c.agents, x => x))
  if (c.lastText) out.push('', '**最后一段回复的开头**', `> ${oneLine(c.lastText, 160)}`)
  return out.join('\n')
}
