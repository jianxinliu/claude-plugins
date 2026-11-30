// 回看摘要：从会话记录里整理出「你某条消息之后发生了什么」。
// 只做归纳，不调用模型：内容全部来自记录里真实发生的工具调用和回复。

import { findSyncBlock, parseSync, SYNC_KINDS } from './parse'
import type { SyncItems } from './parse'
import type { Entry } from './transcript'

export type Catchup = {
  files: { path: string; edits: number }[]
  commands: { label: string; isError: boolean }[]
  commits: string[]
  agents: string[]
  questions: string[]
  sync: SyncItems
}

const EDIT_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit', 'MultiEdit'])

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v !== '' ? v : undefined
}

// entries：整份记录；startIdx：你选的那条消息在 entries 里的位置，从它之后算起。
// lastHumanIdx：你最后一条消息的位置，只有它之后提的问题才算「在等你」，更早的你已经回答过了。
export function buildCatchup(entries: readonly Entry[], startIdx: number, lastHumanIdx: number): Catchup {
  const files = new Map<string, number>()
  const commands: { id: string; label: string }[] = []
  const errors = new Set<string>()
  const commits: string[] = []
  const agents: string[] = []
  const questions: string[] = []
  const sync: SyncItems = { 决定: [], 假设: [], 未核实: [], 偏离: [] }

  for (let i = startIdx + 1; i < entries.length; i++) {
    const en = entries[i]
    // 子 agent 的内部过程不算进来，只看它被派出去这件事。
    if (!en || en.isSidechain) continue
    const content = en.message?.content
    if (!Array.isArray(content)) continue
    const isPending = i > lastHumanIdx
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
        } else if (b.name === 'AskUserQuestion' && isPending) {
          const qs = Array.isArray(input.questions) ? (input.questions as { question?: string }[]) : []
          for (const q of qs) if (q.question) questions.push(q.question)
        } else if (b.name.endsWith('wrap_up') && isPending && str(input.ask)) {
          questions.push(str(input.ask) ?? '')
        }
      } else if (en.type === 'user' && b.type === 'tool_result' && b.is_error && b.tool_use_id) {
        errors.add(b.tool_use_id)
      } else if (en.type === 'assistant' && b.type === 'text' && b.text) {
        const block = findSyncBlock(b.text)
        if (block) {
          const items = parseSync(block.body)
          for (const k of SYNC_KINDS) sync[k].push(...items[k])
        }
      }
    }
  }

  return {
    files: [...files].map(([path, edits]) => ({ path, edits })),
    commands: commands.map(c => ({ label: c.label, isError: errors.has(c.id) })),
    commits,
    agents,
    questions,
    sync,
  }
}

// 文件都在同一个目录下时，返回这个目录，列表里只写相对路径。
export function commonDir(paths: readonly string[]): string | undefined {
  if (paths.length < 2) return undefined
  const parts = paths.map(p => p.split('/').slice(0, -1))
  const first = parts[0] ?? []
  let n = 0
  while (n < first.length && parts.every(ps => ps[n] === first[n])) n++
  const dir = first.slice(0, n).join('/')
  return dir === '' ? undefined : dir
}
