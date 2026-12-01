// 把回复的 markdown 切成「普通文字」和「本插件认识的代码块」。
// 逐行扫描而不是用一个大正则：这样能跳过别的代码块里的示例（比如 ```markdown 里写的 ```chart），
// 也能让外层用 4 个反引号包住内层带 ``` 的内容（callout 里放命令）。

export const BLOCK_LANGS = ['chart', 'diagram', 'compare', 'steps', 'callout', 'details', 'sync'] as const
export type BlockLang = (typeof BLOCK_LANGS)[number]

export type Segment =
  | { kind: 'text'; text: string }
  | { kind: 'block'; lang: BlockLang; info: string; body: string; raw: string }

const OPEN = /^(`{3,}|~{3,})[ \t]*([^\s`]*)[ \t]*(.*)$/

function isBlockLang(s: string): s is BlockLang {
  return (BLOCK_LANGS as readonly string[]).includes(s)
}

export function splitBlocks(text: string): Segment[] {
  const lines = text.split('\n')
  const segments: Segment[] = []
  let textStart = 0
  let i = 0
  while (i < lines.length) {
    const open = OPEN.exec(lines[i] ?? '')
    if (!open) {
      i++
      continue
    }
    const fence = open[1] ?? '```'
    const lang = open[2] ?? ''
    const close = findClose(lines, i + 1, fence)
    // 没有闭合：流式输出到一半，或模型漏写了结尾。之后的内容原样交给引擎。
    if (close < 0) break
    if (isBlockLang(lang)) {
      if (i > textStart) segments.push({ kind: 'text', text: lines.slice(textStart, i).join('\n') })
      segments.push({
        kind: 'block',
        lang,
        info: (open[3] ?? '').trim(),
        body: lines.slice(i + 1, close).join('\n'),
        raw: lines.slice(i, close + 1).join('\n'),
      })
      textStart = close + 1
    }
    i = close + 1
  }
  if (textStart < lines.length) {
    const rest = lines.slice(textStart).join('\n')
    if (rest !== '' || segments.length === 0) segments.push({ kind: 'text', text: rest })
  }
  return segments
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

// 代码块正文按 JSON 缩进两格排好，给人看源码用；不是合法 JSON 时原样返回。
export function prettySource(body: string): string {
  try {
    return JSON.stringify(JSON.parse(body), null, 2)
  } catch {
    // 模型写坏的 JSON 原样显示，读的人才看得出坏在哪。
    return body.trim()
  }
}
