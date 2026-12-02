import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'
import { prettySource, splitBlocks } from './blocks'
import type { Segment } from './blocks'
import { CALLOUTS, parseCalloutInfo } from './callout'
import { chartAlt, DEFAULT_WIDTH, parseChartSpec, renderChartSvg } from './chart'
import { compareAlt, parseCompareSpec, renderCompareSvg } from './compare'
import { diagramAlt, parseDiagramSpec, renderDiagramSvg } from './diagram'
import { lightOnly, renderPng, saveImage, svgSize, withBackground } from './export'
import type { SaveFormat, SaveHost } from './export'
import { parseStepsSpec } from './steps'
import { hasUnparsedText, isSyncEmpty, parseSync, SYNC_KINDS, SYNC_STYLE } from './sync'
import { cacheKey, imageCells, supportsImages, terminalFigure } from './terminal'
import type { TerminalEnv } from './terminal'
import type { ExpandedIds, Viewer } from '../types'

// 各代码块的写法在 skills/blocks/SKILL.md：模型要用时加载它，这里只负责画。

const MAX_EXPANDED = 300
// 客户端只报版面有几列字符宽，不报像素。按一列约 8 CSS 像素估算画布宽度，让图按真实宽度排版、
// 字号不随缩放变形。2026-11-27 在桌面端用截图里正文的字号核对过，这个系数基本准确。
const PX_PER_COLUMN = 8
const INLINE_SHARE = 0.8
const expanded = atom({ plugin: 'lucid', key: 'expanded' } as const, [] as ExpandedIds, {
  shape: 'expanded-1',
})

// 「看大图」：在侧边面板里放大看一张图。插件没有全屏弹层，侧栏是 app 里能给图最大地方的位置，
// 面板可以拖宽，图再按倍数放大，超出面板宽度时横向滚动。
const VIEWER_PANE = 'lucid-viewer'
const VIEWER_STEP = 1.5
const VIEWER_MIN = 0.5
const VIEWER_MAX = 4
// 「适应宽度」时把 SVG 自身的宽高放大到这个宽度（viewBox 不变，只是声明的尺寸），不给 Svg 传宽高：
// 引擎按「标记自身的宽度、最多到面板宽」来画，正好铺满面板，不靠按列数估算的像素宽。
const VIEWER_FIT_WIDTH = 4000
// 请求的面板宽度（列）：终端里最多给到 45%；桌面端是否采纳没有文档，按请求处理。
const VIEWER_COLUMNS = 400

// 只改根元素上声明的 width / height，供「适应宽度」使用。
function withDeclaredWidth(svg: string, width: number): string {
  const { width: w, height: h } = svgSize(svg)
  const height = Math.round((h * width) / w)
  return svg.replace(/<svg\b[^>]*>/, tag => tag.replace(/\swidth="[^"]*"/, ` width="${width}"`).replace(/\sheight="[^"]*"/, ` height="${height}"`))
}
const viewer = atom({ plugin: 'lucid', key: 'viewer' } as const, { svg: '', alt: '', title: '', scale: 1 } as Viewer, {
  shape: 'viewer-1',
})

type Block = Extract<Segment, { kind: 'block' }>

const FIGURE_LANGS = new Set(['chart', 'diagram', 'compare'])

// 终端图片的生成状态，只属于本进程：生成中的不重复生成；失败过的、或生成过却仍找不到文件的，
// 不再重试、直接用文字版，免得重绘一次就再跑一遍 qlmanage。
const termImages = { pending: new Set<string>(), rendered: new Set<string>(), failed: new Set<string>() }

// iTerm2 只认直接传入的 PNG 字节，不读文件路径（kitty、Ghostty 两种都认），所以一律读出字节再交给 Image。
// 重绘很频繁，读过的留在内存里；最多留 30 张，最早的先丢。
const MAX_PNG_BYTES = 2 * 1024 * 1024
const pngCache = new Map<string, string>()
async function pngBase64($: EngineInterface, key: string, path: string): Promise<string | undefined> {
  const hit = pngCache.get(key)
  if (hit !== undefined) return hit
  const { base64 } = await $.fs.read(path, { as: 'bytes' })
  // 类型文档：Image 的字节来源最多 2 MiB（解码后）。超过就不画，交给调用方退回文字版。
  if ((base64.length * 3) / 4 > MAX_PNG_BYTES) return undefined
  pngCache.set(key, base64)
  if (pngCache.size > 30) pngCache.delete(pngCache.keys().next().value ?? '')
  return base64
}

// 判断终端能不能显示图片要看的环境变量；只在终端里、回复含图类代码块时读。
async function readTerminalEnv($: EngineInterface): Promise<TerminalEnv> {
  // 读不到就当没有：退回文字版，不影响绘制。
  const read = (value: Promise<string | undefined>) => value.catch(() => undefined)
  return {
    termProgram: await read($.env.get('TERM_PROGRAM')),
    termProgramVersion: await read($.env.get('TERM_PROGRAM_VERSION')),
    term: await read($.env.get('TERM')),
    kittyWindowId: await read($.env.get('KITTY_WINDOW_ID')),
  }
}

export const register: Register = on => {
  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    if (e.props.isSummary) return next(e)
    const segments = splitBlocks(e.props.text)
    if (!segments.some(s => s.kind === 'block')) return next(e)
    const { Box, Button, Code, Markdown, Text } = $.ui.resolve(e)
    const open = new Set(await read($, expanded))
    const host: SaveHost = {
      home: () => $.env.get('HOME'),
      fs: { write: (path, text) => $.fs.write(path, text) },
      process: { run: (argv, init) => $.process.run(argv, init) },
    }

    const toggle = (id: string) =>
      update($, expanded, list =>
        list.includes(id) ? list.filter(x => x !== id) : [...list, id].slice(-MAX_EXPANDED),
      )

    const openViewer = async (svg: string, alt: string, title: string | undefined) => {
      await update($, viewer, () => ({ svg, alt, title: title ?? '', scale: 1 }))
      const r = await $.ui.open({ id: VIEWER_PANE, title: title ? `看大图：${title}` : '看大图', columns: VIEWER_COLUMNS })
      if (!r.isPlaced) $.ui.toast(`打不开看图面板：${r.reason}`)
    }

    const save = async (svg: string, format: SaveFormat, title: string | undefined) => {
      try {
        const path = await saveImage(host, svg, format, title)
        await $.process.run(['open', '-R', path])
        $.ui.toast(`已保存：${path}`)
      } catch (err) {
        $.ui.toast(`保存失败：${(err as Error).message}`)
      }
    }

    // 版面宽度估算；客户端没量过尺寸时按默认宽度画。
    const columns = e.viewport?.columns
    const slotWidth = columns === undefined ? undefined : columns * PX_PER_COLUMN

    type Figure = { svg: string; alt: string; title?: string; width: number } | { error: string }

    // 终端画不了 SVG：能显示图片的终端画 PNG，其余给文字版（见 terminal.ts）。
    // 要查缓存文件，是异步的，所以在逐块绘制之前先算好。
    const terminalNodes = new Map<number, ReturnType<typeof Markdown>>()
    if (e.surface === 'terminal') {
      const { Image } = $.ui.resolve(e)
      const hasFigure = segments.some(sg => sg.kind === 'block' && FIGURE_LANGS.has(sg.lang))
      const env = hasFigure ? await readTerminalEnv($) : {}
      const canImage = supportsImages({ ...env, isFullscreen: e.viewport?.isFullscreen })
      const home = canImage ? await $.env.get('HOME') : undefined
      for (const [i, seg] of segments.entries()) {
        if (seg.kind !== 'block' || !FIGURE_LANGS.has(seg.lang)) continue
        const fig = terminalFigure(seg.lang, seg.body)
        if ('error' in fig) {
          terminalNodes.set(
            i,
            <Box key={`err${i}`} flexDirection="column">
              <Code source={prettySource(seg.body)} language="json" />
              <Text dimColor>未渲染：{fig.error}</Text>
            </Box>,
          )
          continue
        }
        if (!canImage || home === undefined) {
          terminalNodes.set(i, <Markdown key={`txt${i}`} text={fig.text} />)
          continue
        }
        const svg = withBackground(lightOnly(fig.svg))
        const key = cacheKey(svg)
        const dir = `${home}/Library/Caches/lucid/term`
        const path = `${dir}/${key}.png`
        const isReady = await $.fs.stat(path).then(
          () => true,
          () => false,
        )
        const png = isReady ? await pngBase64($, key, path).catch(() => undefined) : undefined
        if (isReady && png === undefined) {
          terminalNodes.set(i, <Markdown key={`txt${i}`} text={fig.text} />)
          continue
        }
        if (png !== undefined) {
          const size = svgSize(svg)
          const cells = imageCells(size.width, size.height, e.viewport?.columns)
          terminalNodes.set(
            i,
            <Box key={`img${i}`} marginTop={1} marginBottom={1}>
              <Image key={`img${i}`} source={{ png }} columns={cells.columns} rows={cells.rows} alt={fig.alt} />
            </Box>,
          )
          continue
        }
        if (termImages.rendered.has(key)) termImages.failed.add(key)
        const isFailed = termImages.failed.has(key)
        if (!isFailed && !termImages.pending.has(key)) {
          termImages.pending.add(key)
          void renderPng(host, svg, dir, key, path)
            .then(() => {
              termImages.rendered.add(key)
              $.ui.invalidate('ui.render')
            })
            .catch((err: unknown) => {
              termImages.failed.add(key)
              $.ui.log(`lucid: 终端图片生成失败，改用文字版：${(err as Error).message}`, { to: 'debug' })
            })
            .finally(() => termImages.pending.delete(key))
        }
        terminalNodes.set(
          i,
          <Box key={`txt${i}`} flexDirection="column">
            <Markdown text={fig.text} />
            {!isFailed && <Text dimColor>图片生成中…</Text>}
          </Box>,
        )
      }
    }

    // 把图（图表或图示）画进回复：外框按版面宽度占 80%（放大后占满），悬停时右上角出现工具栏。
    const renderFigure = (b: Block, i: number, kindLabel: string, build: (isZoomed: boolean) => Figure) => {
      if (e.surface === 'terminal') return terminalNodes.get(i) ?? <Markdown key={`raw${i}`} text={b.raw} />
      const { Svg } = $.ui.resolve(e)
      const zoomId = `${e.requestId}:${i}:zoom`
      const isZoomed = open.has(zoomId)
      const srcId = `${e.requestId}:${i}:src`
      const isSourceOpen = open.has(srcId)
      let figure: Figure
      try {
        figure = build(isZoomed)
      } catch (err) {
        figure = { error: (err as Error).message }
      }
      if ('error' in figure) {
        // 画不出来时把原始代码块和原因一起给出，方便看清模型写错了什么。
        return (
          <Box key={`err${i}`} flexDirection="column">
            <Code source={prettySource(b.body)} language="json" />
            <Text dimColor>
              {kindLabel}未渲染：{figure.error}
            </Text>
          </Box>
        )
      }
      const { svg, title } = figure
      // 桌面端对只给宽度的 SVG 默认限高约 190 像素，宽图会被整体压小；按显示宽度等比算出高度一并给出。
      const natural = svgSize(svg)
      const displayHeight = Math.round((natural.height * figure.width) / natural.width)
      // 手机上没有悬停，也没有本机的下载目录，不放工具栏。
      const canSave = e.surface !== 'mobile'
      // 外层占满一行、内容居中；内层按图的大小收缩，悬停工具栏就贴在图的右上角。
      const figureNode = (
        <Box key={`figure${i}`} flexDirection="row" justifyContent="center" width="100%" marginTop={1} marginBottom={1}>
        <Box key={`chart${i}`} flexDirection="column" position="relative">
          <Svg source={svg} alt={figure.alt} width={Math.round(figure.width)} height={displayHeight} isInteractive />
          {canSave && (
            <Box position="absolute" top={0} right={0} flexDirection="row" gap={1} display="none" hover={{ display: 'flex' }}>
              <Button key={`zoom${i}`} dimColor label={isZoomed ? '还原' : '放大'} onPress={() => toggle(zoomId)} />
              <Button key={`view${i}`} dimColor label="看大图" onPress={() => openViewer(svg, figure.alt, title)} />
              <Button key={`png${i}`} dimColor label="保存 PNG" onPress={() => save(svg, 'png', title)} />
              <Button key={`svg${i}`} dimColor label="保存 SVG" onPress={() => save(svg, 'svg', title)} />
              <Button key={`src${i}`} dimColor label={isSourceOpen ? '收起源码' : '源码'} onPress={() => toggle(srcId)} />
            </Box>
          )}
        </Box>
        </Box>
      )
      if (!isSourceOpen) return figureNode
      // 源码放在图下方、占满一行（不跟着图的宽度收窄）。代码块自带复制按钮，复制的是排好的 JSON；
      // 「复制为代码块」复制带 ```语言 围栏的原文，贴回对话里还能画成图。
      return (
        <Box key={`figwrap${i}`} flexDirection="column" width="100%">
          {figureNode}
          <Code source={prettySource(b.body)} language="json" />
          <Box flexDirection="row" justifyContent="flex-end">
            <Button
              key={`rawcopy${i}`}
              dimColor
              label="复制为代码块"
              onPress={async press => {
                const r = await $.ui.copy({ text: b.raw, surface: press.surface })
                $.ui.toast(r.isCopied ? `已复制${kindLabel}代码块` : `复制失败：${r.reason}`)
              }}
            />
          </Box>
        </Box>
      )
    }

    const renderChart = (b: Block, i: number) =>
      renderFigure(b, i, '图表', isZoomed => {
        const parsed = parseChartSpec(b.body)
        if (!parsed.ok) return { error: parsed.error }
        const share = isZoomed ? 1 : INLINE_SHARE
        // 图表按版面宽度重新排版：宽出来的是绘图区，字号不变。
        const width = slotWidth === undefined ? DEFAULT_WIDTH : slotWidth * share
        const svg = renderChartSvg(parsed.spec, { width, heightRatio: isZoomed ? 0.5 : 0.42 })
        return { svg, alt: chartAlt(parsed.spec), title: parsed.spec.title, width }
      })

    // 按内容排版、有天然宽度的图（图示、对比表）：平时按原大显示（太宽才缩），放大时撑满版面。
    const naturalWidth = (svg: string, isZoomed: boolean) => {
      const natural = svgSize(svg).width
      const limit = slotWidth === undefined ? undefined : slotWidth * (isZoomed ? 1 : INLINE_SHARE)
      return isZoomed && limit !== undefined ? Math.max(limit, natural) : Math.min(limit ?? natural, natural)
    }

    const renderCompare = (b: Block, i: number) =>
      renderFigure(b, i, '对比表', isZoomed => {
        const parsed = parseCompareSpec(b.body)
        if (!parsed.ok) return { error: parsed.error }
        const svg = renderCompareSvg(parsed.spec)
        return { svg, alt: compareAlt(parsed.spec), title: parsed.spec.title, width: naturalWidth(svg, isZoomed) }
      })

    // 步骤清单：放进带边框的卡片和正文分开；每步前面是复选框，一看就知道能点；命令用代码块自带的复制。
    const renderSteps = (b: Block, i: number) => {
      const parsed = parseStepsSpec(b.body)
      if (!parsed.ok) {
        return (
          <Box key={`err${i}`} flexDirection="column">
            <Code source={prettySource(b.body)} language="json" />
            <Text dimColor>步骤清单未渲染：{parsed.error}</Text>
          </Box>
        )
      }
      const { title, steps } = parsed.spec
      const doneId = (k: number) => `${e.requestId}:${i}:step:${k}`
      const doneCount = steps.filter((_, k) => open.has(doneId(k))).length
      return (
        <Box
          key={`steps${i}`}
          flexDirection="column"
          borderStyle="round"
          borderColor="suggestion"
          paddingX={1}
          marginTop={1}
          marginBottom={1}
        >
          <Text>
            {title !== undefined && (
              <Text bold color="suggestion">
                {title}
                {'  '}
              </Text>
            )}
            <Text dimColor>
              已完成 {doneCount}/{steps.length}
            </Text>
          </Text>
          {steps.map((step, k) => {
            const done = open.has(doneId(k))
            return (
              <Box key={`step${i}-${k}`} flexDirection="column" marginTop={1}>
                {/* 不给 label：桌面端有 label 时只画 label 文字，里面的内容都不显示。
                    桌面端按钮里只显示文字、不带颜色和划线，所以完成状态靠复选框字符 ☐ / ☑ 表达。 */}
                <Button key={`check${i}-${k}`} plain onPress={() => toggle(doneId(k))}>
                  <Text bold color={done ? 'success' : 'suggestion'}>
                    {done ? '☑' : '☐'} {k + 1}.
                  </Text>
                  <Text bold={!done} dimColor={done} strikethrough={done}>
                    {' '}
                    {step.title}
                  </Text>
                </Button>
                {step.detail !== undefined && (
                  <Box paddingLeft={3}>
                    <Markdown text={step.detail} dimColor={done} />
                  </Box>
                )}
                {/* 代码块自带复制图标，不再另放复制按钮。 */}
                {step.command !== undefined && (
                  <Box paddingLeft={3}>
                    <Code source={step.command} language={step.lang ?? 'bash'} />
                  </Box>
                )}
              </Box>
            )
          })}
        </Box>
      )
    }

    const renderDiagram = (b: Block, i: number) =>
      renderFigure(b, i, '图示', isZoomed => {
        const parsed = parseDiagramSpec(b.body)
        if (!parsed.ok) return { error: parsed.error }
        const svg = renderDiagramSvg(parsed.spec)
        return { svg, alt: diagramAlt(parsed.spec), title: parsed.spec.title, width: naturalWidth(svg, isZoomed) }
      })

    const renderCallout = (b: Block, i: number) => {
      const { kind, title } = parseCalloutInfo(b.info)
      const style = CALLOUTS[kind]
      return (
        <Box
          key={`callout${i}`}
          flexDirection="column"
          borderStyle="round"
          borderColor={style.color}
          paddingX={1}
          marginTop={1}
          marginBottom={1}
        >
          <Text bold color={style.color}>
            {style.icon} {title ?? style.label}
          </Text>
          {b.body.trim() !== '' && <Markdown text={b.body.trim()} />}
        </Box>
      )
    }

    // 同步块：四栏全空时什么都不画（模型照规则不该写，写了也不占地方）；
    // 但块里有认不出栏名的文字时，照原样显示，不能把模型想说的话吞掉。
    const renderSync = (b: Block, i: number) => {
      const items = parseSync(b.body)
      if (isSyncEmpty(items)) return hasUnparsedText(b.body) ? <Markdown key={`sync${i}`} text={b.raw} /> : null
      return (
        <Box key={`sync${i}`} flexDirection="column" borderStyle="round" borderColor="inactive" paddingX={1} marginTop={1} marginBottom={1}>
          <Text dimColor>⇄ 这一轮你需要知道的</Text>
          {SYNC_KINDS.filter(k => items[k].length > 0).map(k => (
            <Box key={`sync${i}-${k}`} flexDirection="column" marginTop={1}>
              <Text bold color={SYNC_STYLE[k].color}>
                {SYNC_STYLE[k].icon} {k}
              </Text>
              <Markdown text={items[k].map(t => `- ${t}`).join('\n')} />
            </Box>
          ))}
        </Box>
      )
    }

    // 折叠卡：整张卡片的文字区都可以点（标题、提示、预览同在一个无边框的可点元素里），不放单独的按钮。
    // 展开后只有标题行可点收起，正文留给选中、复制和点链接。
    const renderDetails = (b: Block, i: number) => {
      // 终端里不一定能用鼠标点，折叠了可能就看不到内容：直接展开，标题照常显示。
      if (e.surface === 'terminal') {
        return (
          <Box key={`details${i}`} flexDirection="column" borderStyle="round" borderColor="suggestion" paddingX={1} marginTop={1} marginBottom={1}>
            <Text bold color="suggestion">
              ▼ {b.info || '详情'}
            </Text>
            {b.body.trim() !== '' && <Markdown text={b.body.trim()} />}
          </Box>
        )
      }
      const id = `${e.requestId}:${i}`
      const isOpen = open.has(id)
      const label = b.info || '详情'
      const body = b.body.trim()
      const lines = body === '' ? [] : body.split('\n')
      const preview = lines.find(l => l.trim() !== '')?.trim().replace(/^[-*>#\d.\s]+/, '')
      const hint = isOpen ? '点击收起' : `已折叠 ${lines.length} 行 · 点击展开`
      return (
        <Box
          key={`details${i}`}
          flexDirection="column"
          borderStyle="round"
          borderColor="suggestion"
          paddingX={1}
          marginTop={1}
          marginBottom={1}
        >
          {/* 不给 label：桌面端有 label 时只画 label 文字，提示和预览都不显示。 */}
          <Button key={`toggle${i}`} plain onPress={() => toggle(id)}>
            <Text bold color="suggestion">
              {isOpen ? '▼' : '▶'} {label}
            </Text>
            <Text dimColor>
              {'  '}
              {hint}
            </Text>
            {!isOpen && preview !== undefined && <Text dimColor>{`\n${preview}`}</Text>}
          </Button>
          {isOpen && body !== '' && <Markdown text={body} />}
        </Box>
      )
    }

    const children = []
    // 开头那段文字仍交给引擎画，保留回复开头的圆点和原有排版。
    const first = segments[0]
    const engineDrawsFirst = first?.kind === 'text' && first.text.trim() !== ''
    if (engineDrawsFirst) {
      children.push(await next({ ...e, props: { ...e.props, text: first.text.trimEnd() } }))
    }
    // 序号按整条消息里的位置取，展开状态和按钮 key 不随开头文字的有无而变。
    segments.forEach((seg, i) => {
      if (i === 0 && engineDrawsFirst) return
      if (seg.kind === 'text') {
        if (seg.text.trim() !== '') children.push(<Markdown key={`md${i}`} text={seg.text.trim()} />)
      } else if (seg.lang === 'chart') {
        children.push(renderChart(seg, i))
      } else if (seg.lang === 'diagram') {
        children.push(renderDiagram(seg, i))
      } else if (seg.lang === 'compare') {
        children.push(renderCompare(seg, i))
      } else if (seg.lang === 'steps') {
        children.push(renderSteps(seg, i))
      } else if (seg.lang === 'callout') {
        children.push(renderCallout(seg, i))
      } else if (seg.lang === 'sync') {
        const node = renderSync(seg, i)
        if (node) children.push(node)
      } else {
        children.push(renderDetails(seg, i))
      }
    })

    // 整条回复只有一个被省略的空同步块：交回引擎原样画，免得这条回复在对话里完全看不见。
    if (children.length === 0) return next(e)
    return <Box flexDirection="column">{children}</Box>
  })

  on('ui.render', { component: 'Pane', requestId: VIEWER_PANE }, async ($, e) => {
    const table = $.ui.resolve(e)
    const { Box, Button, Text } = table
    // 终端的元素表里也有 Svg 但不绘制，按 surface 判断（见项目 CLAUDE.md）。
    const Svg = e.surface !== 'terminal' && 'Svg' in table ? table.Svg : undefined
    const v = await read($, viewer)
    if (v.svg === '' || Svg === undefined) {
      return (
        <Box paddingTop={1}>
          <Text dimColor>{v.svg === '' ? '在回复里的图上点「看大图」，图会显示在这里。' : '终端里画不了图，请在桌面端查看。'}</Text>
        </Box>
      )
    }
    const natural = svgSize(v.svg)
    const isFit = v.scale === 1
    // 放大、缩小时要给出像素宽：面板正文宽度按一列约 8 像素估算，倍数相对它。
    const fitWidth = Math.max(200, e.props.bodyColumns * PX_PER_COLUMN - 16)
    const width = Math.round(fitWidth * v.scale)
    const height = Math.round((natural.height * width) / natural.width)
    // 放大到上限被截断后，再按 1.5 倍缩小会跳过 1（4 → 2.67 → 1.78 → 1.19 → 0.79），接近 1 时归回「适应宽度」。
    const setScale = (next: number) =>
      update($, viewer, cur => {
        const clamped = Math.min(VIEWER_MAX, Math.max(VIEWER_MIN, next))
        return { ...cur, scale: Math.abs(clamped - 1) < 0.2 ? 1 : clamped }
      })
    return (
      <Box flexDirection="column" width="100%">
        <Box flexDirection="row" gap={1} alignItems="center">
          <Button key="out" dimColor label="缩小" onPress={() => setScale(v.scale / VIEWER_STEP)} />
          <Button key="fit" dimColor label="适应宽度" onPress={() => setScale(1)} />
          <Button key="in" dimColor label="放大" onPress={() => setScale(v.scale * VIEWER_STEP)} />
          <Text dimColor>{isFit ? '适应宽度' : `${Math.round(v.scale * 100)}%`}</Text>
        </Box>
        {isFit ? (
          <Box flexDirection="column" width="100%" marginTop={1}>
            <Svg source={withDeclaredWidth(v.svg, VIEWER_FIT_WIDTH)} alt={v.alt} />
          </Box>
        ) : (
          <Box flexDirection="column" width="100%" overflowX="scroll" marginTop={1}>
            <Box width={width} flexDirection="column">
              <Svg source={v.svg} alt={v.alt} width={width} height={height} isInteractive />
            </Box>
          </Box>
        )}
      </Box>
    )
  })
}
