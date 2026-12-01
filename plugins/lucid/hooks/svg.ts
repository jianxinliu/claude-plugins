// 图表和图示共用的 SVG 小工具。

// 字号按 640 宽的画布定；客户端版面比这窄时整张图会等比缩小，所以宁大勿小。
export const FONT = 14

export function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

export function f1(n: number): string {
  return n.toFixed(1)
}

// 没有排版引擎可用，按字符估宽：CJK 一字一个字号宽，其余约 0.58 个字号宽。
export function estimateTextWidth(s: string, fontSize = FONT): number {
  let w = 0
  for (const ch of s) w += ch.charCodeAt(0) > 0x2e80 ? fontSize : fontSize * 0.58
  return w
}

export function truncate(s: string, max: number): string {
  const chars = [...s]
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : s
}

// 按估算宽度截断，保证文字放得进给定宽度。
export function fitText(s: string, maxWidth: number, fontSize = FONT): string {
  if (estimateTextWidth(s, fontSize) <= maxWidth) return s
  const chars = [...s]
  let out = ''
  for (const ch of chars) {
    if (estimateTextWidth(`${out}${ch}…`, fontSize) > maxWidth) break
    out += ch
  }
  return `${out}…`
}

// 不放在行首的标点：遇到它要换行时，把上一行最后一个字一起带到下一行。
const NO_LINE_START = new Set([...'，。、；：！？）」』》〉】’”…,.;:!?)]}'])

// 按估算宽度折行，最多 maxLines 行；有行被丢掉时，末行以省略号结尾。
// 英文单词、数字、路径这类连续的半角字符尽量不拆开；中文逐字可断。单个词比整行还宽时才按字拆。
export function wrapText(s: string, maxWidth: number, maxLines = Infinity, fontSize = FONT): string[] {
  const tokens = s.match(/[\x21-\x7e]+\s*|\s+|[^\s\x21-\x7e]/g) ?? []
  const lines: string[] = []
  let line = ''
  const push = () => {
    if (line.trim() !== '') lines.push(line.trimEnd())
    line = ''
  }
  for (const token of tokens) {
    if (line === '' && token.trim() === '') continue
    if (estimateTextWidth(line + token.trimEnd(), fontSize) <= maxWidth) {
      line += token
      continue
    }
    const chars = [...line]
    const last = chars[chars.length - 1]
    if (NO_LINE_START.has(token) && chars.length > 1 && last !== undefined && last.trim() !== '') {
      line = chars.slice(0, -1).join('')
      push()
      line = last + token
      continue
    }
    if (estimateTextWidth(token.trimEnd(), fontSize) <= maxWidth) {
      push()
      line = token.trim() === '' ? '' : token
      continue
    }
    for (const ch of token) {
      if (estimateTextWidth(line + ch, fontSize) > maxWidth) push()
      if (line === '' && ch.trim() === '') continue
      line += ch
    }
  }
  push()
  if (lines.length <= maxLines) return lines
  const kept = lines.slice(0, maxLines)
  let tail = [...(kept[maxLines - 1] ?? '')]
  while (tail.length > 0 && estimateTextWidth(`${tail.join('')}…`, fontSize) > maxWidth) tail = tail.slice(0, -1)
  kept[maxLines - 1] = `${tail.join('').trimEnd()}…`
  return kept
}
