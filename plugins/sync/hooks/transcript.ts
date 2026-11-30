// 读本会话的记录文件（JSONL）。只保留回看和过程时间线要用的字段：
// 工具调用里写入的文件内容、工具结果的正文都可能很大，读进来就丢掉，内存只随条目数增长。

export type Block = {
  type?: string
  id?: string
  name?: string
  input?: Record<string, unknown>
  text?: string
  tool_use_id?: string
  is_error?: boolean
}
export type Entry = {
  type?: string
  uuid?: string
  promptId?: string
  timestamp?: string
  isSidechain?: boolean
  isMeta?: boolean
  // 你在模型干活中途发的消息：记录里是一条附件，不是普通的用户消息。
  isMidTurn?: boolean
  origin?: { kind?: string }
  message?: { content?: string | Block[] }
  attachment?: { type?: string; prompt?: string; origin?: { kind?: string } }
}

// 工具参数里只留这些键；Write 的 content、Edit 的 old_string/new_string 不留。
const KEEP_INPUT = ['file_path', 'notebook_path', 'command', 'description', 'pattern', 'url', 'query', 'skill', 'title', 'questions', 'ask']
const MAX_TEXT = 20_000

function slim(raw: Entry): Entry | undefined {
  const att = raw.attachment
  if (raw.type === 'attachment' && att?.type === 'queued_command' && att.origin?.kind === 'human' && att.prompt) {
    return {
      type: 'user',
      uuid: raw.uuid,
      timestamp: raw.timestamp,
      isMidTurn: true,
      origin: { kind: 'human' },
      message: { content: att.prompt.slice(0, MAX_TEXT) },
    }
  }
  if (raw.type !== 'user' && raw.type !== 'assistant') return undefined
  const c = raw.message?.content
  const content =
    typeof c === 'string'
      ? c.slice(0, MAX_TEXT)
      : (c ?? []).map(b => {
          const input = b.input
            ? Object.fromEntries(
                Object.entries(b.input)
                  .filter(([k]) => KEEP_INPUT.includes(k))
                  .map(([k, v]) => [k, typeof v === 'string' ? v.slice(0, 2000) : v]),
              )
            : undefined
          return {
            type: b.type,
            id: b.id,
            name: b.name,
            input,
            text: typeof b.text === 'string' ? b.text.slice(0, MAX_TEXT) : undefined,
            tool_use_id: b.tool_use_id,
            is_error: b.is_error,
          }
        })
  return {
    type: raw.type,
    uuid: raw.uuid,
    promptId: raw.promptId,
    timestamp: raw.timestamp,
    isSidechain: raw.isSidechain,
    isMeta: raw.isMeta,
    origin: raw.origin?.kind ? { kind: raw.origin.kind } : undefined,
    message: { content },
  }
}

// 把一段 JSONL 文本解析成条目；不是 JSON 的行（截断的首行、正在写的末行）跳过。
export function parseLines(lines: readonly string[]): Entry[] {
  const out: Entry[] = []
  for (const line of lines) {
    if (line.trim() === '') continue
    try {
      const en = slim(JSON.parse(line) as Entry)
      if (en) out.push(en)
    } catch {
      // 见函数说明：半行数据，跳过即可。
    }
  }
  return out
}

export type HumanMessage = { index: number; uuid?: string; promptId?: string; time: string; text: string }

export function contentText(en: Entry): string {
  const c = en.message?.content
  const raw =
    typeof c === 'string'
      ? c
      : (c ?? []).flatMap(b => (b.type === 'text' && b.text ? [b.text] : b.type === 'image' ? ['[图片]'] : [])).join(' ')
  return displayText(raw)
}

// 斜杠命令在记录里是一串标签，还原成你敲的样子；其余标签去掉。
export function displayText(text: string): string {
  const name = /<command-name>([^<]*)<\/command-name>/.exec(text)?.[1]
  if (name !== undefined) {
    const args = /<command-args>([^<]*)<\/command-args>/.exec(text)?.[1]?.trim()
    const cmd = name.startsWith('/') ? name : `/${name}`
    return args ? `${cmd} ${args}` : cmd
  }
  // 系统附带的提醒整段去掉；其余标签（如后台任务通知）只去标签、留下文字。
  return text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, ' ').replace(/<\/?[a-z][\w-]*>/g, ' ').replace(/\s+/g, ' ').trim()
}

// 斜杠命令（如 /catchup）不让模型干活，不算一条「消息」。
export function isCommand(en: Entry): boolean {
  const c = en.message?.content
  return typeof c === 'string' && c.includes('<command-name>')
}

export function humanMessages(entries: readonly Entry[]): HumanMessage[] {
  return entries.flatMap((en, index) =>
    en.type === 'user' && en.origin?.kind === 'human' && !isCommand(en)
      ? [{ index, uuid: en.uuid, promptId: en.promptId, time: en.timestamp ?? '', text: contentText(en) }]
      : [],
  )
}

// 只读一次文件尾部，之后每次只读新增的字节。读文件由调用方做（插件的 $ 不能传进对象方法），
// 这里只算该读哪一段、再把读到的文字解析成条目。
const TAIL_BYTES = 4 * 1024 * 1024

export class TranscriptReader {
  entries: Entry[] = []
  isTruncated = false
  path: string | undefined
  private offset = 0
  private rest = ''
  private pendingFrom = 0

  // 文件现在有 size 字节，返回这次要读的范围；没有新内容时返回 undefined。
  plan(size: number): { offset: number; length: number } | undefined {
    if (size < this.offset) {
      // 文件变短了（被重写）：从头再来。
      this.entries = []
      this.offset = 0
      this.rest = ''
      this.isTruncated = false
    }
    if (size === this.offset) return undefined
    const from = this.offset === 0 ? Math.max(0, size - TAIL_BYTES) : this.offset
    this.pendingFrom = from
    return { offset: from, length: Math.min(size - from, TAIL_BYTES) }
  }

  // 收下 plan 给出的那一段文字（length 字节），返回有没有新条目。
  ingest(text: string, length: number): boolean {
    const isFirst = this.offset === 0
    const lines = (this.rest + text).split('\n')
    // 最后一段没有换行结尾，可能还没写完，留到下次拼上。
    this.rest = lines.pop() ?? ''
    if (isFirst && this.pendingFrom > 0) {
      lines.shift()
      this.isTruncated = true
    }
    this.offset = this.pendingFrom + length
    const added = parseLines(lines)
    this.entries.push(...added)
    return added.length > 0
  }
}
