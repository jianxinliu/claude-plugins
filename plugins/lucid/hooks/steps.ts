// ```steps 代码块（JSON）：照着做的步骤清单。每步可附一条要运行的命令（带复制按钮），
// 做完一步点一下勾掉。依据：并列的步骤用编号列表比段落好跟（docs 里的 R4）；
// 一步一块、每块一个动作，减少照做时漏步骤、抄错命令（R5 分段）。

export type Step = {
  title: string
  detail?: string
  command?: string
  lang?: string
}

export type StepsSpec = {
  title?: string
  steps: Step[]
}

export const MAX_STEPS = 30

export type StepsParse = { ok: true; spec: StepsSpec } | { ok: false; error: string }

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined)

export function parseStepsSpec(source: string): StepsParse {
  let v: unknown
  try {
    v = JSON.parse(source)
  } catch (err) {
    return { ok: false, error: `JSON 解析失败：${(err as Error).message}` }
  }
  if (!isObj(v)) return { ok: false, error: '顶层应是对象 {steps:[...]}' }
  if (!Array.isArray(v.steps) || v.steps.length === 0) return { ok: false, error: 'steps 应是非空数组' }
  if (v.steps.length > MAX_STEPS) return { ok: false, error: `steps 有 ${v.steps.length} 步，超过上限 ${MAX_STEPS}，请拆开` }
  const steps: Step[] = []
  for (const [i, s] of v.steps.entries()) {
    const title = isObj(s) ? text(s.title) : undefined
    if (!isObj(s) || title === undefined) return { ok: false, error: `steps[${i}] 应是 {title, detail?, command?}` }
    steps.push({ title, detail: text(s.detail), command: text(s.command), lang: text(s.lang) })
  }
  return { ok: true, spec: { title: text(v.title), steps } }
}
