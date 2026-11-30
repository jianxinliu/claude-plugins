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
  // 这段范围里模型最后写的一段文字：干活中是最新的进度说明，结束后是这一轮的回复。
  lastText?: string
}

const EDIT_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit', 'MultiEdit'])

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v !== '' ? v : undefined
}

// entries：整份记录；从 startIdx（你的一条消息）之后算到 endIdx 之前（不含，默认到末尾）。
// lastHumanIdx：你最后一条消息的位置，只有它之后提的问题才算「在等你」，更早的你已经回答过了。
export function buildCatchup(entries: readonly Entry[], startIdx: number, lastHumanIdx: number, endIdx = entries.length): Catchup {
  const files = new Map<string, number>()
  const commands: { id: string; label: string }[] = []
  const errors = new Set<string>()
  const commits: string[] = []
  const agents: string[] = []
  const questions: string[] = []
  const sync: SyncItems = { 决定: [], 假设: [], 未核实: [], 偏离: [] }

  let lastText: string | undefined
  for (let i = startIdx + 1; i < endIdx; i++) {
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
        if (b.text.trim() !== '') lastText = b.text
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
    lastText,
  }
}

// 一段回复的第一句：去掉代码块和 markdown 记号，取第一行里第一个句号之前。
export function firstSentence(text: string, max = 40): string {
  const line = text.replace(/```[\s\S]*?```/g, '').split('\n').find(l => l.trim() !== '') ?? ''
  const sentence = (line.split(/(?<=[。！？!?])/)[0] ?? '')
    .replace(/\*\*|__|`/g, '')
    .replace(/^\s*(#+|>|[-*]|\d+\.)\s+/, '')
    .trim()
  return sentence.length > max ? `${sentence.slice(0, max)}…` : sentence
}
