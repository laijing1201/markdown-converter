/**
 * 真实分页排版引擎（预览区 & 浏览器原生打印 PDF 共用）
 *
 * 核心思想：
 *   浏览器排版引擎（Blink/Skia）本身就能产出 100% 矢量、文字可选中可搜索、
 *   完美支持系统字体与 KaTeX/Mermaid 的 PDF。此前手写 pdf-lib 逐字绘图的痛点
 *   在于「预览和导出两张皮」。
 *
 *   本模块将已渲染完成的语义 HTML（marked + KaTeX + Mermaid + 学术启发式 + 表格均衡）
 *   在与目标纸张完全一致的内容区宽度下逐块测量，智能分页为离散页面：
 *     - 标题 keep-with-next（防止标题孤悬页尾）
 *     - 图题/表题与对应表格、图片同页保持
 *     - 表格按 <tr> 真分页，并在续页自动克隆 <colgroup> 与 <thead>
 *     - 列表按 <li> 真分页，续页自动保留 <ol start="N"> 编号
 *     - 超长段落与多行代码块按真实渲染行高二分拆分，避免前页留大片空白
 *     - <!-- pagebreak --> 强制换页
 *     - 可选静态目录页（自动回填真实页码）
 *     - 每页在页边距区域内精确渲染页眉、页脚与页码
 *
 *   产物同时驱动：
 *     1. 右侧预览区的真实纸张分页视图（所见即所得）；
 *     2. 隐藏 iframe 打印（Web 端）与 Electron webContents.printToPDF()（桌面端）。
 */

import {
  PAGE_SIZE_PX,
  cssVarsFor,
  getMarginsTwips,
  resolveTemplateBase,
  type DocSettings,
} from '../templates'

export interface PageGeometryPx {
  paper: 'a4' | 'letter'
  orientation: 'portrait' | 'landscape'
  pageW: number
  pageH: number
  marginTop: number
  marginRight: number
  marginBottom: number
  marginLeft: number
  contentW: number
  contentH: number
}

export interface PaginatedTocEntry {
  level: number
  text: string
  pageNumber: number
}

export interface PaginatedPage {
  /** 1-based 页码（含前置目录页） */
  pageNumber: number
  /** 是否首页（用于 hideFirstPageNumber） */
  isFirstPage: boolean
  /** 页面正文节点（已脱离原测量宿主，可安全挂载到预览区与打印 iframe） */
  nodes: HTMLElement[]
}

export interface PaginatedDocument {
  geometry: PageGeometryPx
  tocEntries: PaginatedTocEntry[]
  tocPages: HTMLElement[]
  pages: PaginatedPage[]
  /** 总页数 = tocPages.length + pages.length */
  totalPages: number
}

/** 96dpi 下的毫米换算（1mm ≈ 3.779527559px） */
const PX_PER_MM = 96 / 25.4

/** 计算 A4 / Letter 在当前方向与页边距下的精确像素几何 */
export function getPageGeometryPx(settings: DocSettings): PageGeometryPx {
  const base = PAGE_SIZE_PX[settings.paper]
  const landscape = settings.orientation === 'landscape'
  const pageW = landscape ? base.height : base.width
  const pageH = landscape ? base.width : base.height
  const tw = getMarginsTwips(settings)
  const marginTop = Math.max(24, Math.round(tw.top / 15))
  const marginRight = Math.max(24, Math.round(tw.right / 15))
  const marginBottom = Math.max(24, Math.round(tw.bottom / 15))
  const marginLeft = Math.max(24, Math.round(tw.left / 15))
  return {
    paper: settings.paper,
    orientation: settings.orientation,
    pageW,
    pageH,
    marginTop,
    marginRight,
    marginBottom,
    marginLeft,
    contentW: Math.max(200, pageW - marginLeft - marginRight),
    contentH: Math.max(200, pageH - marginTop - marginBottom),
  }
}

/** 等待宿主内所有图片完成解码（超时兜底，不因失效外链阻塞分页） */
async function waitImagesReady(root: HTMLElement, timeoutMs = 1500): Promise<void> {
  const imgs = Array.from(root.querySelectorAll('img'))
  if (imgs.length === 0) return
  await Promise.all(
    imgs.map((img) => {
      if (img.complete) {
        return typeof img.decode === 'function' ? img.decode().catch(() => {}) : Promise.resolve()
      }
      return new Promise<void>((resolve) => {
        const done = () => resolve()
        const timer = window.setTimeout(done, timeoutMs)
        img.addEventListener('load', () => { clearTimeout(timer); done() }, { once: true })
        img.addEventListener('error', () => { clearTimeout(timer); done() }, { once: true })
      })
    }),
  )
}

/** 获取元素在测量宿主中的真实占位高度（含上下 margin 折叠估算） */
function measureOuterHeight(el: HTMLElement): number {
  const rect = el.getBoundingClientRect()
  const cs = getComputedStyle(el)
  const mt = parseFloat(cs.marginTop) || 0
  const mb = parseFloat(cs.marginBottom) || 0
  return Math.max(0, rect.height) + mt + mb
}

/** 读取元素行高（px），用于孤行寡行阈值与长段落二分拆行 */
function getLineHeightPx(el: HTMLElement): number {
  const cs = getComputedStyle(el)
  const lh = parseFloat(cs.lineHeight)
  if (Number.isFinite(lh) && lh > 4) return lh
  const fs = parseFloat(cs.fontSize) || 16
  return fs * 1.5
}

/** 判断标题元素是否应记入目录 */
function isTocHeading(el: HTMLElement): { level: number; text: string } | null {
  const tag = el.tagName.toLowerCase()
  if (!/^h[1-3]$/.test(tag)) return null
  if (
    el.classList.contains('academic-title') ||
    el.classList.contains('academic-subtitle')
  ) {
    return null
  }
  const level = Number(tag[1])
  // 剥离预览注入的编号 span 避免目录重复编号（或保留纯标题文本）
  const clone = el.cloneNode(true) as HTMLElement
  clone.querySelectorAll('.md-hnum').forEach((n) => n.remove())
  const text = (clone.textContent || '').replace(/\s+/g, ' ').trim()
  if (!text) return null
  return { level, text }
}

/** 判断元素是否允许按行拆分（纯文本/内联格式段落；含块公式或图表的段落保持整块） */
function canSplitParagraph(el: HTMLElement): boolean {
  if (el.tagName.toLowerCase() !== 'p') return false
  if (el.querySelector('.math-block, .mermaid-rendered, img, table, pre, ul, ol')) return false
  const text = el.textContent || ''
  return text.trim().length >= 80
}

/**
 * 使用 Range 在真实 DOM 中按渲染行二分拆分一个长段落，返回 [前半段, 后半段]。
 * 若无法找到安全拆分点（避免把行内 KaTeX/链接腰斩），返回 null。
 */
function splitParagraphByMeasuredLines(
  para: HTMLElement,
  maxHeight: number,
): [HTMLElement, HTMLElement] | null {
  if (maxHeight <= 0) return null

  // 收集所有可拆分的纯文本节点（跳过 .katex / .math-inline / .math-block）
  const textNodes: Text[] = []
  const walker = para.ownerDocument.createTreeWalker(para, NodeFilter.SHOW_TEXT)
  let tn: Node | null
  while ((tn = walker.nextNode())) {
    const t = tn as Text
    if (!t.data) continue
    const parentEl = t.parentElement
    if (parentEl?.closest('.katex, .math-inline, .math-block')) continue
    textNodes.push(t)
  }
  if (textNodes.length === 0) return null

  // 计算总字符偏移并定位每个 textNode 的起止范围
  const offsets: Array<{ node: Text; start: number; end: number }> = []
  let totalChars = 0
  for (const node of textNodes) {
    offsets.push({ node, start: totalChars, end: totalChars + node.data.length })
    totalChars += node.data.length
  }

  const locateOffset = (charIdx: number): { node: Node; offset: number } => {
    for (const item of offsets) {
      if (charIdx >= item.start && charIdx <= item.end) {
        return { node: item.node, offset: charIdx - item.start }
      }
    }
    const last = offsets[offsets.length - 1]
    return { node: last.node, offset: last.node.data.length }
  }

  const fitsInHeight = (endNode: Node, endOffset: number): number => {
    const range = para.ownerDocument.createRange()
    range.setStart(para, 0)
    range.setEnd(endNode, endOffset)
    const rects = range.getClientRects()
    if (rects.length === 0) return 0
    const firstTop = rects[0].top
    const lastRect = rects[rects.length - 1]
    const cs = getComputedStyle(para)
    const mt = parseFloat(cs.marginTop) || 0
    return (lastRect.bottom - firstTop) + mt
  }

  // 二分找最大可容纳字符位置
  let lo = 1
  let hi = totalChars - 1
  let best = 0
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const loc = locateOffset(mid)
    const h = fitsInHeight(loc.node, loc.offset)
    if (h > 0 && h <= maxHeight) {
      best = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }

  if (best <= 0) return null

  // 向前寻找自然断点（标点、空格、汉字边界），同时避开行内元素撕裂
  const fullText = para.textContent || ''
  let splitAt = best
  const minAccept = Math.floor(best * 0.65)
  while (splitAt > minAccept) {
    const ch = fullText[splitAt - 1]
    const next = fullText[splitAt] || ''
    if (/[。！？.!?:：；;，,、\s]/.test(ch) || /[\u4e00-\u9fa5]/.test(ch) !== /[\u4e00-\u9fa5]/.test(next)) {
      break
    }
    splitAt--
  }
  if (splitAt < Math.max(12, Math.floor(best * 0.5))) {
    splitAt = best
  }

  const splitLoc = locateOffset(splitAt)
  const splitRange = para.ownerDocument.createRange()
  splitRange.setStart(para, 0)
  splitRange.setEnd(splitLoc.node, splitLoc.offset)

  const restRange = para.ownerDocument.createRange()
  restRange.setStart(splitLoc.node, splitLoc.offset)
  restRange.setEnd(para, para.childNodes.length)

  const firstClone = para.cloneNode(false) as HTMLElement
  const secondClone = para.cloneNode(false) as HTMLElement
  firstClone.appendChild(splitRange.cloneContents())
  secondClone.appendChild(restRange.cloneContents())

  if (!(firstClone.textContent || '').trim() || !(secondClone.textContent || '').trim()) {
    return null
  }

  return [firstClone, secondClone]
}

/**
 * 按真实渲染高度拆分超长代码块（<pre>，兼容 pre-wrap 自动折行），
 * 返回每个分片及其在测量宿主内的真实占位高度，确保零滚动条、零底行裁切。
 */
function splitPreBlock(
  pre: HTMLElement,
  firstMaxHeight: number,
  fullPageHeight: number,
  measureHost?: HTMLElement,
): Array<{ element: HTMLElement; height: number }> {
  const code = pre.querySelector('code') ?? pre
  const cs = getComputedStyle(pre)
  const mt = parseFloat(cs.marginTop) || 0
  const mb = parseFloat(cs.marginBottom) || 0
  const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0) + 8
  const lh = getLineHeightPx(code)
  const lines = (code.textContent || '').split('\n')
  if (lines.length <= 2) {
    return [{ element: pre, height: Math.max(0, pre.getBoundingClientRect().height) + mt + mb }]
  }

  // 优先在真实测量宿主内逐行累加实测（完美处理长行折行后的真实高度）
  if (measureHost && typeof window !== 'undefined') {
    const probe = pre.cloneNode(false) as HTMLElement
    const probeCode = code.cloneNode(false) as HTMLElement
    probe.style.margin = '0'
    probe.appendChild(probeCode)
    measureHost.appendChild(probe)
    try {
      const chunks: Array<{ element: HTMLElement; height: number }> = []
      let start = 0
      let isFirst = true
      while (start < lines.length) {
        const budget = Math.max(lh * 2, (isFirst ? firstMaxHeight : fullPageHeight) - padY)
        let end = start + 1
        let chunkBoxH = 0
        while (end < lines.length) {
          probeCode.textContent = lines.slice(start, end + 1).join('\n')
          const h = probe.getBoundingClientRect().height
          if (h > budget && end > start + 1) break
          chunkBoxH = h
          end++
        }
        if (chunkBoxH <= 0) {
          probeCode.textContent = lines.slice(start, end).join('\n')
          chunkBoxH = probe.getBoundingClientRect().height
        }
        const chunkPre = pre.cloneNode(false) as HTMLElement
        const chunkCode = code.cloneNode(false) as HTMLElement
        chunkCode.textContent = lines.slice(start, end).join('\n')
        chunkPre.appendChild(chunkCode)
        chunks.push({ element: chunkPre, height: chunkBoxH + mt + mb })
        start = end
        isFirst = false
      }
      return chunks.length > 0 ? chunks : [{ element: pre, height: Math.max(0, pre.getBoundingClientRect().height) + mt + mb }]
    } finally {
      probe.remove()
    }
  }

  // jsdom 无布局兜底：按行高估算拆分
  const chunks: Array<{ element: HTMLElement; height: number }> = []
  let idx = 0
  let isFirst = true
  while (idx < lines.length) {
    const budget = Math.max(lh * 2, (isFirst ? firstMaxHeight : fullPageHeight) - padY)
    const maxLines = Math.max(2, Math.floor(budget / lh))
    const slice = lines.slice(idx, idx + maxLines)
    const chunkPre = pre.cloneNode(false) as HTMLElement
    const chunkCode = code.cloneNode(false) as HTMLElement
    chunkCode.textContent = slice.join('\n')
    chunkPre.appendChild(chunkCode)
    chunks.push({ element: chunkPre, height: maxLines * lh + padY + mt + mb })
    idx += maxLines
    isFirst = false
  }
  return chunks.length > 0 ? chunks : [{ element: pre, height: Math.max(0, pre.getBoundingClientRect().height) + mt + mb }]
}

/** 估算下一个块的最小起始高度（供标题 keep-with-next 使用） */
function estimateNextMinHeight(nextEl: HTMLElement | undefined): number {
  if (!nextEl) return 0
  const tag = nextEl.tagName.toLowerCase()
  if (tag === 'table') {
    const thead = nextEl.querySelector('thead')
    const firstRow = nextEl.querySelector('tbody tr') ?? nextEl.querySelector('tr')
    const th = thead ? thead.getBoundingClientRect().height : 0
    const rh = firstRow ? firstRow.getBoundingClientRect().height : 32
    return th + rh + 8
  }
  const lh = getLineHeightPx(nextEl)
  return Math.min(measureOuterHeight(nextEl), lh * 2.2)
}

/** 构建静态目录页 DOM 节点（1 页或多页） */
function buildTocPages(
  entries: PaginatedTocEntry[],
  doc: Document,
): HTMLElement[] {
  if (entries.length === 0) return []
  const perPage = 22
  const pages: HTMLElement[] = []
  for (let start = 0; start < entries.length; start += perPage) {
    const slice = entries.slice(start, start + perPage)
    const wrap = doc.createElement('div')
    wrap.className = 'md-toc-page'
    const title = doc.createElement('div')
    title.className = 'md-toc-title'
    title.textContent = '目  录'
    wrap.appendChild(title)

    const list = doc.createElement('div')
    list.className = 'md-toc-list'
    for (const entry of slice) {
      const row = doc.createElement('div')
      row.className = `md-toc-item md-toc-lvl-${Math.min(3, Math.max(1, entry.level))}`

      const label = doc.createElement('span')
      label.className = 'md-toc-label'
      label.textContent = entry.text

      const dots = doc.createElement('span')
      dots.className = 'md-toc-dots'

      const num = doc.createElement('span')
      num.className = 'md-toc-num'
      num.textContent = String(entry.pageNumber)

      row.append(label, dots, num)
      list.appendChild(row)
    }
    wrap.appendChild(list)
    pages.push(wrap)
  }
  return pages
}

/**
 * 将已渲染完成的语义 HTML 按当前 DocSettings 分页。
 * 在浏览器环境下基于真实布局测量；在无布局环境（如 jsdom）退化为单页安全返回。
 */
export async function paginateSemanticHtml(
  semanticHtml: string,
  settings: DocSettings,
): Promise<PaginatedDocument> {
  const geometry = getPageGeometryPx(settings)
  const baseTpl = resolveTemplateBase(settings.template)
  const vars = cssVarsFor(settings)

  // 非浏览器或无真实布局引擎环境（如 jsdom 单元测试）直接单页返回
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return { geometry, tocEntries: [], tocPages: [], pages: [], totalPages: 0 }
  }

  const host = document.createElement('div')
  host.className = `md-preview tpl-${baseTpl.id} md-measure-host`
  for (const [k, v] of Object.entries(vars)) {
    host.style.setProperty(k, v)
  }
  host.style.position = 'fixed'
  host.style.left = '-24000px'
  host.style.top = '0'
  host.style.width = `${geometry.contentW}px`
  host.style.padding = '0'
  host.style.margin = '0'
  host.style.visibility = 'hidden'
  host.style.pointerEvents = 'none'
  host.style.boxSizing = 'border-box'
  host.innerHTML = semanticHtml
  document.body.appendChild(host)

  try {
    await waitImagesReady(host)
    if (typeof document.fonts?.ready !== 'undefined') {
      await Promise.race([
        document.fonts.ready,
        new Promise<void>((r) => setTimeout(r, 800)),
      ])
    }

    const sourceBlocks = Array.from(host.children).filter(
      (el): el is HTMLElement => el instanceof HTMLElement,
    )

    // jsdom 中所有元素 getBoundingClientRect 为 0 → 退化为单页，避免误分页
    const hasLayout = sourceBlocks.some((el) => el.getBoundingClientRect().height > 0)
    if (!hasLayout) {
      return {
        geometry,
        tocEntries: [],
        tocPages: [],
        pages: [{ pageNumber: 1, isFirstPage: true, nodes: sourceBlocks }],
        totalPages: 1,
      }
    }

    const usableH = Math.max(120, geometry.contentH - 4)
    const pagesNodes: HTMLElement[][] = []
    const rawToc: Array<{ level: number; text: string; bodyPageIndex: number }> = []

    let current: HTMLElement[] = []
    let usedH = 0

    const finishPage = () => {
      if (current.length > 0) {
        pagesNodes.push(current)
        current = []
        usedH = 0
      }
    }

    const ensurePage = () => {
      if (pagesNodes.length === 0 && current.length === 0) {
        // 当前即为第 1 页
      }
    }

    const pushToNextPage = () => {
      if (current.length > 0) {
        pagesNodes.push(current)
        current = []
        usedH = 0
      }
    }

    const recordHeadingToc = (el: HTMLElement) => {
      const entry = isTocHeading(el)
      if (entry) {
        rawToc.push({ ...entry, bodyPageIndex: pagesNodes.length })
      }
    }

    const queue = [...sourceBlocks]
    let qIdx = 0

    while (qIdx < queue.length) {
      const node = queue[qIdx]
      const nextNode = queue[qIdx + 1]

      // 1. 显式分页符
      if (node.classList.contains('pagebreak')) {
        if (current.length > 0) pushToNextPage()
        qIdx++
        continue
      }

      // 2. 标题 keep-with-next
      if (/^h[1-6]$/i.test(node.tagName)) {
        const h = measureOuterHeight(node)
        const nextMin = estimateNextMinHeight(nextNode)
        if (current.length > 0 && usedH + h + nextMin > usableH) {
          pushToNextPage()
        }
        current.push(node)
        usedH += h
        recordHeadingToc(node)
        qIdx++
        continue
      }

      // 3. 表题与紧随其后的表格保持同页
      if (node.classList.contains('block-caption') && node.getAttribute('data-kind') === 'tbl' && nextNode?.tagName.toLowerCase() === 'table') {
        const capH = measureOuterHeight(node)
        const nextMin = estimateNextMinHeight(nextNode)
        if (current.length > 0 && usedH + capH + nextMin > usableH) {
          pushToNextPage()
        }
        current.push(node)
        usedH += capH
        qIdx++
        continue
      }

      // 3b. 短引导标签段（如「代码模板：」「残差块代码模板：」「核心：」）跟随紧随的代码块/公式，避免孤悬页底
      if (
        node.tagName.toLowerCase() === 'p' &&
        nextNode &&
        (nextNode.tagName.toLowerCase() === 'pre' || nextNode.classList.contains('math-block'))
      ) {
        const text = (node.textContent || '').trim()
        if (text.length > 0 && text.length <= 36 && /[：:]$/.test(text)) {
          const pH = measureOuterHeight(node)
          const nextH = measureOuterHeight(nextNode)
          const keepH = nextH <= usableH * 0.65 ? nextH : Math.min(nextH, getLineHeightPx(nextNode) * 5)
          if (current.length > 0 && usedH + pH + keepH > usableH) {
            pushToNextPage()
          }
          current.push(node)
          usedH += pH
          qIdx++
          continue
        }
      }

      // 3c. 章节分隔线（---）若紧随大标题，与标题绑定避免页底出现孤立横线
      if (node.tagName.toLowerCase() === 'hr' && nextNode && /^h[1-6]$/i.test(nextNode.tagName)) {
        const hrH = measureOuterHeight(node)
        const hH = measureOuterHeight(nextNode)
        const nextMin = estimateNextMinHeight(queue[qIdx + 2])
        if (current.length > 0 && usedH + hrH + hH + nextMin > usableH) {
          pushToNextPage()
        }
        current.push(node)
        usedH += hrH
        qIdx++
        continue
      }

      // 4. 图片 / Mermaid / 图题成组保持同页
      const isVisualBlock =
        node.classList.contains('mermaid-rendered') ||
        (node.tagName.toLowerCase() === 'p' && node.children.length === 1 && node.firstElementChild?.tagName.toLowerCase() === 'img')
      if (isVisualBlock) {
        let groupH = measureOuterHeight(node)
        const pairedCaption =
          nextNode?.classList.contains('block-caption') && nextNode.getAttribute('data-kind') === 'fig'
            ? nextNode
            : null
        if (pairedCaption) groupH += measureOuterHeight(pairedCaption)

        // 单图/图表超出单页可用高度时自动等比缩放，避免被裁切
        if (groupH > usableH) {
          const img = node.querySelector('img, svg') as HTMLElement | null
          if (img) {
            const rect = img.getBoundingClientRect()
            if (rect.height > 0) {
              const maxImgH = Math.max(120, usableH - (groupH - rect.height) - 12)
              const ratio = maxImgH / rect.height
              if (ratio < 1) {
                img.style.maxHeight = `${Math.floor(maxImgH)}px`
                img.style.width = 'auto'
                img.style.height = 'auto'
                groupH = measureOuterHeight(node) + (pairedCaption ? measureOuterHeight(pairedCaption) : 0)
              }
            }
          }
        }

        if (current.length > 0 && usedH + groupH > usableH) {
          pushToNextPage()
        }
        current.push(node)
        usedH += measureOuterHeight(node)
        if (pairedCaption) {
          current.push(pairedCaption)
          usedH += measureOuterHeight(pairedCaption)
          qIdx += 2
        } else {
          qIdx++
        }
        continue
      }

      // 5. 表格：按行真分页 + 续页自动重复表头
      if (node.tagName.toLowerCase() === 'table') {
        const tableH = measureOuterHeight(node)
        if (usedH + tableH <= usableH) {
          current.push(node)
          usedH += tableH
          qIdx++
          continue
        }

        const tableEl = node as HTMLTableElement
        const colgroup = tableEl.querySelector('colgroup')
        const thead = tableEl.querySelector('thead')
        const theadH = thead ? thead.getBoundingClientRect().height : 0
        const bodyRows = Array.from(tableEl.querySelectorAll(':scope > tbody > tr, :scope > tr')).filter(
          (tr): tr is HTMLTableRowElement => tr instanceof HTMLTableRowElement && !tr.closest('thead'),
        )

        if (bodyRows.length === 0) {
          if (current.length > 0) pushToNextPage()
          current.push(node)
          usedH += tableH
          qIdx++
          continue
        }

        const createTableShell = (): HTMLTableElement => {
          const t = tableEl.cloneNode(false) as HTMLTableElement
          t.removeAttribute('style')
          if (colgroup) t.appendChild(colgroup.cloneNode(true))
          if (thead) t.appendChild(thead.cloneNode(true))
          const tb = document.createElement('tbody')
          t.appendChild(tb)
          return t
        }

        let chunkTable = createTableShell()
        let chunkTbody = chunkTable.querySelector('tbody')!
        let chunkRows = 0
        let chunkH = theadH

        for (const row of bodyRows) {
          const rowH = row.getBoundingClientRect().height + 1
          if (chunkRows > 0 && usedH + chunkH + rowH > usableH) {
            current.push(chunkTable)
            usedH += chunkH + 8
            pushToNextPage()
            chunkTable = createTableShell()
            chunkTbody = chunkTable.querySelector('tbody')!
            chunkRows = 0
            chunkH = theadH
          } else if (chunkRows === 0 && current.length > 0 && usedH + theadH + rowH > usableH) {
            pushToNextPage()
          }
          chunkTbody.appendChild(row)
          chunkH += rowH
          chunkRows++
        }
        if (chunkRows > 0) {
          current.push(chunkTable)
          usedH += chunkH + 8
        }
        qIdx++
        continue
      }

      // 6. 列表：按 <li> 分页，续页保留 <ol start="N">
      if (node.tagName.toLowerCase() === 'ul' || node.tagName.toLowerCase() === 'ol') {
        const listH = measureOuterHeight(node)
        if (usedH + listH <= usableH) {
          current.push(node)
          usedH += listH
          qIdx++
          continue
        }

        const isOrdered = node.tagName.toLowerCase() === 'ol'
        const baseStart = isOrdered ? parseInt(node.getAttribute('start') || '1', 10) || 1 : 1
        const items = Array.from(node.children).filter(
          (c): c is HTMLLIElement => c instanceof HTMLLIElement,
        )

        if (items.length <= 1) {
          if (current.length > 0) pushToNextPage()
          current.push(node)
          usedH += listH
          qIdx++
          continue
        }

        const createListShell = (startNum: number): HTMLElement => {
          const shell = node.cloneNode(false) as HTMLElement
          if (isOrdered && startNum !== 1) shell.setAttribute('start', String(startNum))
          return shell
        }

        let chunkList = createListShell(baseStart)
        let chunkCount = 0

        for (let liIdx = 0; liIdx < items.length; liIdx++) {
          const li = items[liIdx]
          const liH = measureOuterHeight(li)
          if (chunkCount > 0 && usedH + liH > usableH) {
            current.push(chunkList)
            usedH += 8
            pushToNextPage()
            chunkList = createListShell(baseStart + liIdx)
            chunkCount = 0
          } else if (chunkCount === 0 && current.length > 0 && usedH + liH > usableH) {
            pushToNextPage()
          }
          chunkList.appendChild(li)
          usedH += liH
          chunkCount++
        }
        if (chunkCount > 0) {
          current.push(chunkList)
          usedH += 8
        }
        qIdx++
        continue
      }

      // 7. 引用块：含多个段落/块时按子块拆分到多页
      if (node.tagName.toLowerCase() === 'blockquote' && node.children.length > 1) {
        const bqH = measureOuterHeight(node)
        if (usedH + bqH <= usableH) {
          current.push(node)
          usedH += bqH
          qIdx++
          continue
        }
        const children = Array.from(node.children).filter((c): c is HTMLElement => c instanceof HTMLElement)
        let chunkBq = node.cloneNode(false) as HTMLElement
        let chunkCount = 0
        for (const ch of children) {
          const chH = measureOuterHeight(ch)
          if (chunkCount > 0 && usedH + chH > usableH) {
            current.push(chunkBq)
            usedH += 10
            pushToNextPage()
            chunkBq = node.cloneNode(false) as HTMLElement
            chunkCount = 0
          } else if (chunkCount === 0 && current.length > 0 && usedH + chH > usableH) {
            pushToNextPage()
          }
          chunkBq.appendChild(ch)
          usedH += chH
          chunkCount++
        }
        if (chunkCount > 0) {
          current.push(chunkBq)
          usedH += 10
        }
        qIdx++
        continue
      }

      // 8. 超长代码块按行拆分（短/中等代码块若能完整放进下一页则尽量不拆断，保留完整语法高亮）
      if (node.tagName.toLowerCase() === 'pre') {
        const preH = measureOuterHeight(node)
        if (usedH + preH <= usableH) {
          current.push(node)
          usedH += preH
          qIdx++
          continue
        }
        // 整块代码不超过单页高度，且当前页剩余空间放不下一半以上 → 整体挪到下一页，避免无谓腰斩代码
        if (current.length > 0 && preH <= usableH && usableH - usedH < Math.min(preH * 0.6, getLineHeightPx(node) * 6)) {
          pushToNextPage()
        }
        if (usedH + preH <= usableH) {
          current.push(node)
          usedH += preH
          qIdx++
          continue
        }
        if (current.length > 0 && usableH - usedH < getLineHeightPx(node) * 3) {
          pushToNextPage()
        }
        const remaining = current.length > 0 ? usableH - usedH : usableH
        const pieces = splitPreBlock(node, remaining, usableH, host)
        for (let p = 0; p < pieces.length; p++) {
          if (p > 0) pushToNextPage()
          current.push(pieces[p].element)
          usedH += pieces[p].height
        }
        qIdx++
        continue
      }

      // 9. 超长段落按真实行高二分拆分（满足孤行/寡行控制）
      if (canSplitParagraph(node)) {
        const pH = measureOuterHeight(node)
        if (usedH + pH <= usableH) {
          current.push(node)
          usedH += pH
          qIdx++
          continue
        }
        const lh = getLineHeightPx(node)
        const remaining = usableH - usedH
        if (current.length > 0 && remaining >= lh * 2.2) {
          const split = splitParagraphByMeasuredLines(node, remaining)
          if (split) {
            const [firstPart, secondPart] = split
            current.push(firstPart)
            usedH += measureOuterHeight(firstPart)
            pushToNextPage()
            // 把后半段插回队列头部，若仍超一页可继续拆分
            queue.splice(qIdx + 1, 0, secondPart)
            qIdx++
            continue
          }
        }
        if (current.length > 0) {
          pushToNextPage()
        }
        if (pH > usableH) {
          const split = splitParagraphByMeasuredLines(node, usableH)
          if (split) {
            const [firstPart, secondPart] = split
            current.push(firstPart)
            pushToNextPage()
            queue.splice(qIdx + 1, 0, secondPart)
            qIdx++
            continue
          }
        }
        current.push(node)
        usedH += pH
        qIdx++
        continue
      }

      // 10. 其他普通块（块公式、短段落、分隔线等）
      const h = measureOuterHeight(node)
      if (current.length > 0 && usedH + h > usableH) {
        pushToNextPage()
      }
      ensurePage()
      current.push(node)
      usedH += h
      qIdx++
    }

    finishPage()

    // 若启用了目录且存在目录项，前置插入目录页并重算所有最终页码
    let tocPageCount = 0
    let finalTocEntries: PaginatedTocEntry[] = []
    let tocPages: HTMLElement[] = []

    if (settings.includeToc && rawToc.length > 0) {
      // 先按未偏移页码估算目录占几页
      const firstPassEntries = rawToc.map((e) => ({
        level: e.level,
        text: e.text,
        pageNumber: e.bodyPageIndex + 1,
      }))
      tocPageCount = buildTocPages(firstPassEntries, document).length
      finalTocEntries = rawToc.map((e) => ({
        level: e.level,
        text: e.text,
        pageNumber: e.bodyPageIndex + 1 + tocPageCount,
      }))
      tocPages = buildTocPages(finalTocEntries, document)
      tocPageCount = tocPages.length
    }

    const pages: PaginatedPage[] = pagesNodes.map((nodes, idx) => ({
      pageNumber: tocPageCount + idx + 1,
      isFirstPage: tocPageCount === 0 && idx === 0,
      nodes,
    }))

    return {
      geometry,
      tocEntries: finalTocEntries,
      tocPages,
      pages,
      totalPages: tocPages.length + pages.length,
    }
  } finally {
    host.remove()
  }
}

// ─── 页眉 / 页脚 / 页面外壳 DOM 生成（预览区 & 打印 iframe 共用）──────────────

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function buildHeaderFooterText(
  pageIndex: number,
  totalPages: number,
  settings: DocSettings,
): { showHeader: boolean; headerText: string; showFooter: boolean; footerText: string } {
  const hiddenOnFirst = pageIndex === 0 && settings.hideFirstPageNumber
  const headerText = settings.headerText.trim()
  const showHeader = Boolean(headerText) && !hiddenOnFirst

  const wantNum = settings.includePageNumbers
  const footerRaw = settings.footerText.trim()
  let footerText = ''
  if (hiddenOnFirst) {
    // 与 Word 首页不同（titlePg）一致：开启「首页隐藏页码」时首页不显示页眉页脚与页码
    footerText = ''
  } else if (wantNum && footerRaw) {
    footerText = `${footerRaw}　${pageIndex + 1} / ${totalPages}`
  } else if (wantNum) {
    footerText = `${pageIndex + 1} / ${totalPages}`
  } else if (footerRaw) {
    footerText = footerRaw
  }
  return { showHeader, headerText, showFooter: Boolean(footerText), footerText }
}

/** 创建单个分页纸张 DOM（用于右侧预览区与打印文档） */
export function createPageSheetElement(
  doc: Document,
  paginated: PaginatedDocument,
  settings: DocSettings,
  options: {
    pageNumber: number
    pageIndex: number
    isFirstPage: boolean
    contentNodes: HTMLElement[]
    extraClass?: string
  },
): HTMLElement {
  const { geometry, totalPages } = paginated
  const sheet = doc.createElement('section')
  sheet.className = `md-page-sheet${options.extraClass ? ` ${options.extraClass}` : ''}`
  sheet.setAttribute('data-page', String(options.pageNumber))
  sheet.style.width = `${geometry.pageW}px`
  sheet.style.minHeight = `${geometry.pageH}px`
  // 外壳纸张不设 padding，四周边距由内层 .md-page-body 承担：
  // 防止 modern-screenshot 等按 content-box 计算根节点宽高的捕获引擎把右边距裁掉
  sheet.style.padding = '0'
  sheet.style.boxSizing = 'border-box'

  // 页边距太窄（< 42px ≈ 11mm）时不强行塞页眉页脚，防止压到正文
  const canShowHeader = geometry.marginTop >= 42
  const canShowFooter = geometry.marginBottom >= 42
  const hf = buildHeaderFooterText(options.pageIndex, totalPages, settings)

  if (canShowHeader && hf.showHeader) {
    const header = doc.createElement('div')
    header.className = 'md-page-chrome md-page-header'
    header.style.left = `${geometry.marginLeft}px`
    header.style.right = `${geometry.marginRight}px`
    header.style.top = `${Math.max(10, Math.round(geometry.marginTop * 0.42))}px`
    header.textContent = hf.headerText
    sheet.appendChild(header)
  }

  const body = doc.createElement('div')
  body.className = 'md-page-body'
  body.style.boxSizing = 'border-box'
  body.style.width = '100%'
  body.style.minHeight = '100%'
  body.style.padding = `${geometry.marginTop}px ${geometry.marginRight}px ${geometry.marginBottom}px ${geometry.marginLeft}px`
  for (const n of options.contentNodes) {
    body.appendChild(doc.importNode(n, true))
  }
  // 跨页续接的有序列表 <ol start="N"> 同步到 CSS counter-reset（同时写入 data-md-ol-num，
  // 兼容不执行 CSS counter() 的 SVG foreignObject 捕获引擎）
  body.querySelectorAll<HTMLOListElement>('ol[start]').forEach((ol) => {
    const startVal = parseInt(ol.getAttribute('start') || '1', 10)
    if (Number.isFinite(startVal) && startVal > 1) {
      ol.style.setProperty('counter-reset', `md-ol ${startVal - 1}`)
    }
  })
  body.querySelectorAll<HTMLOListElement>('ol:not(.task-list):not(.academic-ref-list)').forEach((ol) => {
    const startVal = parseInt(ol.getAttribute('start') || '1', 10) || 1
    let num = startVal
    Array.from(ol.children).forEach((child) => {
      if (child.tagName.toLowerCase() === 'li') {
        child.setAttribute('data-md-ol-num', `${num}.`)
        num++
      }
    })
  })
  sheet.appendChild(body)

  if (canShowFooter && hf.showFooter) {
    const footer = doc.createElement('div')
    footer.className = `md-page-chrome md-page-footer align-${settings.pageNumberAlign}`
    footer.style.left = `${geometry.marginLeft}px`
    footer.style.right = `${geometry.marginRight}px`
    footer.style.bottom = `${Math.max(10, Math.round(geometry.marginBottom * 0.36))}px`
    footer.textContent = hf.footerText
    sheet.appendChild(footer)
  }

  return sheet
}

/**
 * 把分页结果渲染到预览容器中（所见即所得的多页纸张效果）。
 */
export function renderPaginatedPreview(
  container: HTMLElement,
  paginated: PaginatedDocument,
  settings: DocSettings,
): void {
  container.innerHTML = ''
  container.classList.add('md-paginated-root')
  const doc = container.ownerDocument

  paginated.tocPages.forEach((tocNode, idx) => {
    const sheet = createPageSheetElement(doc, paginated, settings, {
      pageNumber: idx + 1,
      pageIndex: idx,
      isFirstPage: idx === 0,
      contentNodes: [tocNode],
      extraClass: 'md-toc-sheet',
    })
    container.appendChild(sheet)
  })

  paginated.pages.forEach((page, idx) => {
    const sheet = createPageSheetElement(doc, paginated, settings, {
      pageNumber: page.pageNumber,
      pageIndex: paginated.tocPages.length + idx,
      isFirstPage: page.isFirstPage,
      contentNodes: page.nodes,
    })
    container.appendChild(sheet)
  })
}

/**
 * 生成独立、纯净、可直接用于隐藏 iframe 打印或 Electron printToPDF() 的完整 HTML 文档。
 *
 * 关键细节：
 *   - `@page { size: A4/Letter portrait/landscape; margin: 0; }`：由我们的 .md-page-sheet
 *     精确控制纸张边距与页眉页脚，自动屏蔽浏览器默认丑陋的 URL / 日期页眉页脚；
 *   - 自动收集宿主页面全部样式表（KaTeX / highlight.js / preview.css）并解析为绝对 URL，
 *     兼容 GitHub Pages 子路径（./）、本地 dev、Electron file://；
 *   - 强制亮色纸张配色（绝不继承网页的 .dark 暗色主题）；
 *   - `<title>` 设为导出文件名，Chrome/Edge 另存为 PDF 时自动作为默认文件名。
 */
export function buildPrintDocumentHtml(
  paginated: PaginatedDocument,
  settings: DocSettings,
  docTitle: string,
): string {
  const baseTpl = resolveTemplateBase(settings.template)
  const vars = cssVarsFor(settings)
  const varStyle = Object.entries(vars)
    .map(([k, v]) => `${k}:${v}`)
    .join(';')

  // 收集当前页面的全部样式资源（内联 <style> 与绝对化 <link rel="stylesheet">）
  const headStyles: string[] = []
  if (typeof document !== 'undefined') {
    document.querySelectorAll('link[rel="stylesheet"]').forEach((el) => {
      const href = el.getAttribute('href')
      if (!href) return
      let absHref = href
      try {
        absHref = new URL(href, window.location.href).href
      } catch { /* keep raw */ }
      headStyles.push(`<link rel="stylesheet" href="${escapeHtml(absHref)}">`)
    })
    document.querySelectorAll('style').forEach((el) => {
      if (el.textContent) {
        headStyles.push(`<style>${el.textContent}</style>`)
      }
    })
  }

  const printCss = `
@page {
  size: ${paginated.geometry.paper} ${paginated.geometry.orientation};
  margin: 0;
}
* {
  -webkit-print-color-adjust: exact !important;
  print-color-adjust: exact !important;
}
html, body {
  margin: 0 !important;
  padding: 0 !important;
  background: #ffffff !important;
  color: #000000 !important;
  width: auto !important;
  height: auto !important;
  overflow: visible !important;
}
.md-print-document {
  margin: 0;
  padding: 0;
  background: #ffffff;
}
.md-print-document .md-page-sheet {
  margin: 0 !important;
  box-shadow: none !important;
  border: none !important;
  width: ${paginated.geometry.pageW}px !important;
  height: ${paginated.geometry.pageH}px !important;
  min-height: ${paginated.geometry.pageH}px !important;
  max-height: ${paginated.geometry.pageH}px !important;
  overflow: hidden !important;
  box-sizing: border-box !important;
  break-after: page;
  page-break-after: always;
  background: #ffffff !important;
}
.md-print-document .md-page-sheet:last-child {
  break-after: auto;
  page-break-after: auto;
}
.md-print-document .md-page-chrome {
  position: absolute;
  font-family: system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
  font-size: 9pt;
  line-height: 1.2;
  color: #6b707a;
  pointer-events: none;
  user-select: none;
}
`

  // 构建离屏 fragment 序列化为纯净 HTML
  let sheetsHtml = ''
  if (typeof document !== 'undefined') {
    const staging = document.createElement('div')
    staging.className = `md-preview md-print-document tpl-${baseTpl.id}`
    staging.setAttribute('style', varStyle)

    paginated.tocPages.forEach((tocNode, idx) => {
      staging.appendChild(
        createPageSheetElement(document, paginated, settings, {
          pageNumber: idx + 1,
          pageIndex: idx,
          isFirstPage: idx === 0,
          contentNodes: [tocNode],
          extraClass: 'md-toc-sheet',
        }),
      )
    })

    paginated.pages.forEach((page, idx) => {
      staging.appendChild(
        createPageSheetElement(document, paginated, settings, {
          pageNumber: page.pageNumber,
          pageIndex: paginated.tocPages.length + idx,
          isFirstPage: page.isFirstPage,
          contentNodes: page.nodes,
        }),
      )
    })

    sheetsHtml = staging.outerHTML
  }

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<title>${escapeHtml(docTitle || 'document')}</title>
${headStyles.join('\n')}
<style>${printCss}</style>
</head>
<body>${sheetsHtml}</body>
</html>`
}

/** mm → px 辅助（供外部校验） */
export function mmToPx(mm: number): number {
  return Math.round(mm * PX_PER_MM)
}
