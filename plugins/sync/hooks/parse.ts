// 同步块：回复末尾的 ```sync 代码块，列出这一轮里读者容易漏掉的四类信息。
// 每行以「栏名：」开头；没有栏名的行接到上一条后面，方便模型写长句时换行。

export const SYNC_KINDS = ['决定', '假设', '未核实', '偏离'] as const
export type SyncKind = (typeof SYNC_KINDS)[number]
export type SyncItems = Record<SyncKind, string[]>

const LINE = /^\s*[-*]?\s*(决定|假设|未核实|偏离)\s*[：:]\s*(.*)$/

export function parseSync(body: string): SyncItems {
  const items: SyncItems = { 决定: [], 假设: [], 未核实: [], 偏离: [] }
  let last: { kind: SyncKind; index: number } | undefined
  for (const raw of body.split('\n')) {
    const line = raw.trim()
    if (line === '') continue
    const m = LINE.exec(line)
    if (m) {
      const kind = m[1] as SyncKind
      const text = (m[2] ?? '').trim()
      // 「无」「没有」这类占位不算一条：模型有时会把空栏也写出来。
      if (text === '' || /^(无|没有|暂无|—|-)$/.test(text)) {
        last = undefined
        continue
      }
      items[kind].push(text)
      last = { kind, index: items[kind].length - 1 }
    } else if (last) {
      items[last.kind][last.index] += ` ${line}`
    }
  }
  return items
}

export function isEmpty(items: SyncItems): boolean {
  return SYNC_KINDS.every(k => items[k].length === 0)
}

export type Split = { before: string; body: string; after: string }

const OPEN = /^(`{3,}|~{3,})[ \t]*([^\s`]*)/

// 找第一个 ```sync 块。别的代码块整块跳过，免得把示例里写的 ```sync 当真。
// 找不到、或还没写完（流式输出中）时返回 undefined，交给引擎原样画，写完后再变成组件。
export function findSyncBlock(text: string): Split | undefined {
  const lines = text.split('\n')
  let i = 0
  while (i < lines.length) {
    const open = OPEN.exec(lines[i] ?? '')
    if (!open) {
      i++
      continue
    }
    const close = findClose(lines, i + 1, open[1] ?? '```')
    if (close < 0) return undefined
    if (open[2] === 'sync') {
      return {
        before: lines.slice(0, i).join('\n'),
        body: lines.slice(i + 1, close).join('\n'),
        after: lines.slice(close + 1).join('\n'),
      }
    }
    i = close + 1
  }
  return undefined
}

// CommonMark：闭合行由同种字符组成，长度不短于开头，后面只能有空白。
function findClose(lines: readonly string[], from: number, fence: string): number {
  const ch = fence[0] === '~' ? '~' : '`'
  for (let j = from; j < lines.length; j++) {
    const line = (lines[j] ?? '').trimEnd()
    if (line.length >= fence.length && [...line].every(c => c === ch)) return j
  }
  return -1
}
