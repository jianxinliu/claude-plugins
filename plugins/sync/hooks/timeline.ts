// 过程面板的数据：把会话记录里每一轮的工具调用，按动作类别归成一段段「阶段」。
// 只用记录里真实发生的调用和模型当时写下的说明，不另外让模型总结。

import { contentText, isCommand } from './transcript'
import type { Entry } from './transcript'

export type PhaseKind = '查看' | '修改' | '运行' | '派出' | '提问' | '其他'
export type Phase = {
  kind: PhaseKind
  items: string[]
  errors: number
  start: string
  end: string
}
export type Step = { note: string } | { phase: Phase }
// conclusion：这一轮最后一段回复的第一句，通常就是结论。
export type Turn = { trigger: string; from: 'human' | 'midturn' | 'other'; start: string; steps: Step[]; conclusion?: string }

// 这些是记账类调用（任务清单、收尾、加载工具定义），不代表在推进任务本身，不画。
const IGNORED = [/^mcp__ccd_turn__/, /^ToolSearch$/, /^mcp__ccd_session__mark_chapter$/]

function kindOf(name: string): PhaseKind {
  if (['Read', 'Grep', 'Glob', 'LS', 'WebFetch', 'WebSearch', 'Skill'].includes(name)) return '查看'
  if (['Edit', 'Write', 'NotebookEdit', 'MultiEdit'].includes(name)) return '修改'
  if (name === 'Bash') return '运行'
  if (name === 'Agent' || name === 'Task' || name.endsWith('start_session')) return '派出'
  if (name === 'AskUserQuestion') return '提问'
  return '其他'
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v !== '' ? v : undefined
}

function base(path: string): string {
  return path.split('/').filter(Boolean).pop() ?? path
}

function label(name: string, input: Record<string, unknown>): string {
  switch (kindOf(name)) {
    case '查看':
      return str(input.file_path) ? base(str(input.file_path) ?? '')
        : str(input.pattern) ?? str(input.url) ?? str(input.query) ?? str(input.skill) ?? name
    case '修改':
      return base(str(input.file_path) ?? str(input.notebook_path) ?? name)
    case '运行':
      return str(input.description) ?? (str(input.command) ?? '').split('\n')[0]?.slice(0, 60) ?? 'Bash'
    case '派出':
      return str(input.description) ?? str(input.title) ?? name
    case '提问': {
      const qs = Array.isArray(input.questions) ? (input.questions as { question?: string }[]) : []
      return qs[0]?.question ?? '提问'
    }
    default:
      return name.replace(/^mcp__/, '').replace(/__/g, '.')
  }
}

// 压成一行纯文字：去掉代码块、注释和 markdown 记号。
function flat(s: string, max: number): string {
  const t = s
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<!--.*?-->/gs, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/^\s*(#+|>|[-*]|\d+\.)\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
  return t.length > max ? `${t.slice(0, max)}…` : t
}

const ORIGIN_LABEL: Record<string, string> = { 'task-notification': '后台任务' }

function triggerOf(en: Entry): { text: string; from: Turn['from'] } | undefined {
  if (en.type !== 'user' || en.isMeta || isCommand(en)) return undefined
  const text = contentText(en)
  if (text === '') return undefined
  if (en.origin?.kind === 'human') return { text, from: en.isMidTurn ? 'midturn' : 'human' }
  // 后台任务结束、别的会话发来消息等，也会开启新的一轮。
  if (en.origin?.kind) {
    const who = ORIGIN_LABEL[en.origin.kind] ?? en.origin.kind
    return { text: `（${who}）${text}`, from: 'other' }
  }
  return undefined
}

// 从 startIdx 那条消息（含）往后，按轮算出阶段时间线。
export function buildTimeline(entries: readonly Entry[], startIdx: number): Turn[] {
  const turns: Turn[] = []
  const errored = new Set<string>()
  for (const en of entries) {
    const c = en.message?.content
    if (en.type === 'user' && Array.isArray(c)) {
      for (const b of c) if (b.type === 'tool_result' && b.is_error && b.tool_use_id) errored.add(b.tool_use_id)
    }
  }
  const owner = new Map<string, Phase>()
  for (const en of entries.slice(startIdx)) {
    if (en.isSidechain) continue
    const trig = triggerOf(en)
    if (trig) {
      turns.push({ trigger: flat(trig.text, 60), from: trig.from, start: en.timestamp ?? '', steps: [] })
      continue
    }
    const turn = turns[turns.length - 1]
    const content = en.message?.content
    if (!turn || en.type !== 'assistant' || !Array.isArray(content)) continue
    for (const b of content) {
      if (b.type === 'text' && b.text?.trim()) {
        turn.steps.push({ note: flat(b.text, 80) })
        const firstLine = b.text.replace(/```[\s\S]*?```/g, '').split('\n').find(l => l.trim() !== '') ?? ''
        turn.conclusion = flat(firstLine.split(/(?<=[。！？!?])/)[0] ?? '', 60)
      } else if (b.type === 'tool_use' && b.name && !IGNORED.some(r => r.test(b.name ?? ''))) {
        const kind = kindOf(b.name)
        const item = label(b.name, b.input ?? {})
        const last = turn.steps[turn.steps.length - 1]
        const time = en.timestamp ?? ''
        let phase: Phase
        if (last && 'phase' in last && last.phase.kind === kind) {
          phase = last.phase
          phase.items.push(item)
          phase.end = time
        } else {
          phase = { kind, items: [item], errors: 0, start: time, end: time }
          turn.steps.push({ phase })
        }
        if (b.id) owner.set(b.id, phase)
      }
    }
  }
  for (const [id, phase] of owner) if (errored.has(id)) phase.errors++
  return turns
}

// 阶段的一行摘要：「修改 3 次：register.tsx ×2、parse.ts」。面板里用更短的 phaseBrief。
export function phaseLine(p: Phase): string {
  const counts = new Map<string, number>()
  for (const it of p.items) counts.set(it, (counts.get(it) ?? 0) + 1)
  const uniq = [...counts].map(([it, n]) => (n > 1 ? `${it} ×${n}` : it))
  const shown = uniq.slice(-3).join('、')
  const more = uniq.length > 3 ? `等 ${uniq.length} 项：` : ''
  const verb = p.kind === '其他' ? '调用' : p.kind
  return p.items.length === 1 ? `${verb}：${shown}` : `${verb} ${p.items.length} 次：${more}${shown}`
}

// 阶段的极简写法：「修改 3 次 · parse.ts」，只带最后一项，免得一行折成好几行。
export function phaseBrief(p: Phase, max = 28): string {
  const lastItem = p.items[p.items.length - 1] ?? ''
  const item = lastItem.length > max ? `${lastItem.slice(0, max)}…` : lastItem
  const verb = p.kind === '其他' ? '调用' : p.kind
  return p.items.length === 1 ? `${verb} · ${item}` : `${verb} ${p.items.length} 次 · ${item}`
}
