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
