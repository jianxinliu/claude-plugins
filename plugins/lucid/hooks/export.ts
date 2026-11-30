// 把回复里画出的图保存成文件。PNG 用 macOS 自带的 qlmanage（Quick Look）渲染 SVG，
// 再用 sips 裁剪，不引入额外依赖。

export type SaveFormat = 'svg' | 'png'

// 只用到 $ 的这几个能力，单独声明便于测试替换。
export type SaveHost = {
  home: () => Promise<string | undefined>
  fs: { write: (path: string, text: string) => Promise<void> }
  process: {
    run: (
      argv: readonly string[],
      init?: { timeoutMs?: number },
    ) => Promise<{ exitCode: number | null; stdout: string; stderr: string }>
  }
}

// 小图导出 2 倍图保证清晰；画布本身已经很宽时 1 倍就够，免得文件过大。
const pngScale = (side: number) => (side >= 1200 ? 1 : 2)

export function svgSize(svg: string): { width: number; height: number } {
  const m = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(svg)
  if (!m) throw new Error('SVG 缺少 viewBox，无法确定尺寸')
  return { width: Number(m[1]), height: Number(m[2]) }
}

// qlmanage 总是输出正方形缩略图，图不在中间时裁剪位置不可控（sips 的 --cropOffset 实测不生效）。
// 所以先把图居中放进正方形画布，导出后用 sips 的居中裁剪正好切回原尺寸。
export function toSquareSvg(svg: string): { square: string; width: number; height: number; side: number } {
  const { width, height } = svgSize(svg)
  const side = Math.max(width, height)
  const dx = (side - width) / 2
  const dy = (side - height) / 2
  const inner = svg.replace('<svg ', `<svg x="${dx}" y="${dy}" `)
  const square = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${side} ${side}" width="${side}" height="${side}">${inner}</svg>`
  return { square, width, height, side }
}

// 导出的文件固定用浅色：Quick Look 会跟随系统的暗色模式，导出的图要贴进文档、发给别人，浅色更通用。
export function lightOnly(svg: string): string {
  const head = '@media (prefers-color-scheme:dark){'
  const start = svg.indexOf(head)
  if (start < 0) return svg
  let depth = 0
  for (let i = start + head.length - 1; i < svg.length; i++) {
    if (svg[i] === '{') depth++
    else if (svg[i] === '}' && --depth === 0) return svg.slice(0, start) + svg.slice(i + 1)
  }
  return svg
}

// 回复里的图没有底色；导出的文件单独看，要补上浅色底。
export function withBackground(svg: string): string {
  return svg.replace('</style>', '</style><style>.bg{fill:#fcfcfb}</style>')
}

export function fileBaseName(title: string | undefined, now: Date): string {
  const slug = (title ?? '')
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  const pad = (n: number) => String(n).padStart(2, '0')
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  return `${slug || 'chart'}-${stamp}`
}

async function mustRun(host: SaveHost, argv: readonly string[]): Promise<void> {
  const r = await host.process.run(argv, { timeoutMs: 30_000 })
  if (r.exitCode !== 0) {
    throw new Error(`${argv[0]} 退出码 ${r.exitCode}：${(r.stderr || r.stdout).trim().slice(0, 300)}`)
  }
}

// 把 SVG 画成 PNG 写到 target；中间文件放在 work 目录，名字以 base 开头。
// svg 要已经是最终样式（导出用浅色、带底色）。
export async function renderPng(host: SaveHost, svg: string, work: string, base: string, target: string): Promise<void> {
  const { square, width, height, side } = toSquareSvg(svg)
  const squarePath = `${work}/${base}.svg`
  await host.fs.write(squarePath, square)
  const scale = pngScale(side)
  await mustRun(host, ['qlmanage', '-t', '-s', String(side * scale), '-o', work, squarePath])
  await mustRun(host, ['sips', '-c', String(Math.round(height * scale)), String(Math.round(width * scale)), `${squarePath}.png`, '--out', target])
}

// 返回保存后的绝对路径；任何一步失败都带上是哪一步、哪个文件抛出去，由调用方提示给人。
export async function saveImage(
  host: SaveHost,
  svg: string,
  format: SaveFormat,
  title: string | undefined,
  now = new Date(),
): Promise<string> {
  const home = await host.home()
  if (!home) throw new Error('读不到 HOME，不知道下载目录在哪')
  svg = withBackground(lightOnly(svg))
  const base = fileBaseName(title, now)
  const target = `${home}/Downloads/${base}.${format}`
  if (format === 'svg') {
    await host.fs.write(target, svg)
    return target
  }
  await renderPng(host, svg, `${home}/Library/Caches/lucid`, base, target)
  return target
}
