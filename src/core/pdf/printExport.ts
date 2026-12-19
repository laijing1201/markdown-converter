/**
 * 一键直出 PDF 引擎（零打印弹窗直接下载 + 矢量打印双通道）
 *
 * 1. Web 端主通道「直接下载 PDF」（exportPdfDirectDownload）：
 *    - 与右侧预览共用同一份 paginateSemanticHtml 分页结果，100% 所见即所得；
 *    - 通过 modern-screenshot（createContext 复用一次字体/样式嵌入 + 2.5× 240DPI 高清光栅）
 *      逐页捕获白纸排版结果，再用 pdf-lib 封装为精准 A4/Letter 尺寸的 .pdf 文件直接下载；
 *    - 全程浏览器本地完成，零打印弹窗、一步保存。
 *
 * 2. Electron 桌面端：
 *    - 自动走主进程 webContents.printToPDF()，零打印弹窗直接弹出「另存为」输出纯矢量可选字 PDF。
 *
 * 3. 可选矢量打印通道（exportPdfViaVectorPrint）：
 *    - 供需要「可选中文字矢量 PDF」或直接连打印机打印的用户按需调用（纯净隐藏 iframe）。
 */

import { PDFDocument } from 'pdf-lib'
import { createContext, destroyContext, domToCanvas } from 'modern-screenshot'
import {
  PX_TO_PT,
  cssVarsFor,
  resolveTemplateBase,
  type DocSettings,
} from '../templates'
import { nextFrame } from '../nextFrame'
import {
  buildPrintDocumentHtml,
  createPageSheetElement,
  paginateSemanticHtml,
  type PaginatedDocument,
} from './paginator'
import { isCapacitorNative } from '../../platform'

export interface DirectPdfExportOptions {
  /** 已渲染完成的语义 HTML（KaTeX / Mermaid / 表格均衡均已完成） */
  semanticHtml: string
  settings: DocSettings
  /** 文档标题（不含 .pdf 扩展名） */
  filename: string
  onProgress?: (pct: number, label: string) => void
  checkCancel?: () => boolean
  /** 捕获倍率（默认 2.5 ≈ 240DPI，清晰度与体积最佳平衡） */
  captureScale?: number
}

export interface PdfExportResult {
  pages: number
  method: 'direct-pdf' | 'electron-print' | 'web-print' | 'fallback-blob'
  durationMs: number
  notices: string[]
  blob?: Blob
}

const PRINT_IFRAME_ID = 'markdoc-print-frame'

/** 等待容器内图片加载完成（带超时兜底） */
function waitImagesDecoded(root: HTMLElement, timeoutMs = 2000): Promise<void> {
  const imgs = Array.from(root.querySelectorAll<HTMLImageElement>('img'))
  if (imgs.length === 0) return Promise.resolve()
  return new Promise<void>((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve()
    }
    const timer = window.setTimeout(finish, timeoutMs)
    Promise.all(
      imgs.map((img) => {
        if (img.complete) return Promise.resolve()
        return new Promise<void>((res) => {
          img.addEventListener('load', () => res(), { once: true })
          img.addEventListener('error', () => res(), { once: true })
        })
      }),
    ).then(finish)
  })
}

/** 将 Canvas 导出为 PNG 字节（无损清晰，文字与公式边缘无压缩噪点） */
function canvasToPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error('页面图像编码失败'))
        return
      }
      blob.arrayBuffer().then((buf) => resolve(new Uint8Array(buf)), reject)
    }, 'image/png')
  })
}

/**
 * 一键直接导出并下载 PDF（Web 端零打印弹窗，直接下载 .pdf 文件；桌面端直出矢量 PDF）。
 */
export async function exportPdfDirectDownload(options: DirectPdfExportOptions): Promise<PdfExportResult> {
  const start = Date.now()
  const { semanticHtml, settings, filename, onProgress, checkCancel } = options
  const notices: string[] = []

  onProgress?.(12, '正在按纸张尺寸智能分页…')
  const paginated = await paginateSemanticHtml(semanticHtml, settings)
  if (checkCancel?.()) {
    return { pages: paginated.totalPages, method: 'direct-pdf', durationMs: Date.now() - start, notices: ['已取消导出'] }
  }

  const { platform, capabilities } = await import('../../platform')

  // Electron 桌面端：优先走原生 printToPDF()（零打印弹窗 + 纯矢量可选字）
  if (capabilities.desktop && typeof platform.printToPdf === 'function') {
    onProgress?.(55, '正在生成矢量 PDF（请选择保存路径）…')
    const printHtml = buildPrintDocumentHtml(paginated, settings, filename)
    const status = await platform.printToPdf({
      html: printHtml,
      defaultName: `${filename}.pdf`,
      paper: settings.paper,
      orientation: settings.orientation,
    })
    if (status === 'cancelled') {
      return {
        pages: paginated.totalPages,
        method: 'electron-print',
        durationMs: Date.now() - start,
        notices: ['已取消保存'],
      }
    }
    return {
      pages: paginated.totalPages,
      method: 'electron-print',
      durationMs: Date.now() - start,
      notices,
    }
  }

  // Web 端 & 移动端：离屏逐页 2.5× 高清捕获 → pdf-lib 封装 → 零弹窗直接下载 .pdf
  const baseTpl = resolveTemplateBase(settings.template)
  const vars = cssVarsFor(settings)
  const scale = options.captureScale ?? 2.5
  const { geometry, totalPages } = paginated
  const pageWpt = geometry.pageW * PX_TO_PT
  const pageHpt = geometry.pageH * PX_TO_PT

  const stage = document.createElement('div')
  stage.className = `md-preview md-direct-pdf-stage tpl-${baseTpl.id}`
  for (const [k, v] of Object.entries(vars)) {
    stage.style.setProperty(k, v)
  }
  stage.style.width = `${geometry.pageW}px`
  document.body.appendChild(stage)

  const allPageSpecs: Array<{
    pageNumber: number
    pageIndex: number
    isFirstPage: boolean
    contentNodes: HTMLElement[]
    extraClass?: string
  }> = [
    ...paginated.tocPages.map((tocNode, idx) => ({
      pageNumber: idx + 1,
      pageIndex: idx,
      isFirstPage: idx === 0,
      contentNodes: [tocNode],
      extraClass: 'md-toc-sheet',
    })),
    ...paginated.pages.map((page, idx) => ({
      pageNumber: page.pageNumber,
      pageIndex: paginated.tocPages.length + idx,
      isFirstPage: page.isFirstPage,
      contentNodes: page.nodes,
      extraClass: undefined,
    })),
  ]

  let context: Awaited<ReturnType<typeof createContext>> | null = null
  try {
    const pdfDoc = await PDFDocument.create()
    pdfDoc.setTitle(filename)
    pdfDoc.setCreator('MarkDoc')

    // 先放一张占位初始化 context，让 modern-screenshot 一次性内联 KaTeX/页面字体与样式表
    const firstSheet = createPageSheetElement(document, paginated, settings, {
      pageNumber: allPageSpecs[0].pageNumber,
      pageIndex: allPageSpecs[0].pageIndex,
      isFirstPage: allPageSpecs[0].isFirstPage,
      contentNodes: [],
    })
    stage.appendChild(firstSheet)
    await waitImagesDecoded(stage)
    if (document.fonts?.ready) {
      await Promise.race([document.fonts.ready, new Promise<void>((r) => setTimeout(r, 1200))])
    }
    context = await createContext(firstSheet, {
      scale,
      backgroundColor: '#ffffff',
      timeout: 8000,
    })
    stage.removeChild(firstSheet)

    for (let i = 0; i < allPageSpecs.length; i++) {
      if (checkCancel?.()) {
        return {
          pages: totalPages,
          method: 'direct-pdf',
          durationMs: Date.now() - start,
          notices: ['已取消导出'],
        }
      }

      const pct = 22 + Math.round(((i + 0.5) / Math.max(1, allPageSpecs.length)) * 68)
      onProgress?.(pct, `正在渲染第 ${i + 1} / ${allPageSpecs.length} 页…`)

      const sheet = createPageSheetElement(document, paginated, settings, allPageSpecs[i])
      sheet.style.boxShadow = 'none'
      sheet.style.margin = '0'
      sheet.style.height = `${geometry.pageH}px`
      sheet.style.overflow = 'hidden'
      stage.appendChild(sheet)

      await waitImagesDecoded(sheet, 2000)
      await nextFrame()

      const canvas = await domToCanvas(sheet, {
        ...context,
        scale,
        width: geometry.pageW,
        height: geometry.pageH,
        backgroundColor: '#ffffff',
        timeout: 8000,
      })

      stage.removeChild(sheet)

      const pngBytes = await canvasToPngBytes(canvas)
      const embedded = await pdfDoc.embedPng(pngBytes)
      const page = pdfDoc.addPage([pageWpt, pageHpt])
      page.drawImage(embedded, { x: 0, y: 0, width: pageWpt, height: pageHpt })
    }

    onProgress?.(94, '正在封装并保存 PDF 文件…')
    const pdfBytes = await pdfDoc.save()
    const blob = new Blob([new Uint8Array(pdfBytes)], { type: 'application/pdf' })
    await platform.saveOrDownload(blob, `${filename}.pdf`)

    onProgress?.(100, 'PDF 导出完成')
    return {
      pages: totalPages,
      method: 'direct-pdf',
      durationMs: Date.now() - start,
      notices,
      blob,
    }
  } finally {
    if (context) {
      try {
        await destroyContext(context)
      } catch { /* ignore */ }
    }
    stage.remove()
  }
}

// ─── 可选通道：隐藏 iframe 原生矢量打印（可选字 / 实体打印机）─────────────────

function waitIframeStyles(doc: Document, timeoutMs = 2500): Promise<void> {
  const links = Array.from(doc.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'))
  if (links.length === 0) return Promise.resolve()
  return new Promise<void>((resolve) => {
    let remaining = links.length
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve()
    }
    const timer = window.setTimeout(finish, timeoutMs)
    const markOne = () => {
      remaining--
      if (remaining <= 0) finish()
    }
    for (const link of links) {
      if (link.sheet) {
        markOne()
        continue
      }
      link.addEventListener('load', markOne, { once: true })
      link.addEventListener('error', markOne, { once: true })
    }
  })
}

function ensurePrintIframe(): HTMLIFrameElement {
  let iframe = document.getElementById(PRINT_IFRAME_ID) as HTMLIFrameElement | null
  if (!iframe) {
    iframe = document.createElement('iframe')
    iframe.id = PRINT_IFRAME_ID
    iframe.setAttribute('aria-hidden', 'true')
    iframe.style.position = 'fixed'
    iframe.style.right = '0'
    iframe.style.bottom = '0'
    iframe.style.width = '0'
    iframe.style.height = '0'
    iframe.style.border = '0'
    iframe.style.visibility = 'hidden'
    iframe.style.pointerEvents = 'none'
    document.body.appendChild(iframe)
  }
  return iframe
}

/**
 * 矢量打印导出通道（供需要「文字可选中复制」或直连打印机的 Web 用户按需选用）。
 */
export async function exportPdfViaVectorPrint(options: DirectPdfExportOptions): Promise<PdfExportResult> {
  const start = Date.now()
  const { semanticHtml, settings, filename, onProgress } = options
  const notices: string[] = []

  onProgress?.(25, '正在按纸张尺寸智能分页…')
  const paginated: PaginatedDocument = await paginateSemanticHtml(semanticHtml, settings)

  onProgress?.(65, '正在组装最终打印排版…')
  const printHtml = buildPrintDocumentHtml(paginated, settings, filename)

  const { platform, capabilities } = await import('../../platform')

  if (capabilities.desktop && typeof platform.printToPdf === 'function') {
    onProgress?.(85, '正在生成矢量 PDF（请选择保存路径）…')
    const status = await platform.printToPdf({
      html: printHtml,
      defaultName: `${filename}.pdf`,
      paper: settings.paper,
      orientation: settings.orientation,
    })
    return {
      pages: paginated.totalPages,
      method: 'electron-print',
      durationMs: Date.now() - start,
      notices: status === 'cancelled' ? ['已取消保存'] : notices,
    }
  }

  if (isCapacitorNative()) {
    return exportPdfDirectDownload(options)
  }

  onProgress?.(80, '正在准备打印预览…')
  const iframe = ensurePrintIframe()
  const win = iframe.contentWindow
  const doc = iframe.contentDocument ?? win?.document
  if (!win || !doc || typeof win.print !== 'function') {
    throw new Error('当前浏览器环境不支持一键打印导出，请使用 Chrome / Edge / Safari 打开')
  }

  doc.open()
  doc.write(printHtml)
  doc.close()

  await waitIframeStyles(doc)
  await waitImagesDecoded(doc.body)
  if (doc.fonts?.ready) {
    await Promise.race([doc.fonts.ready, new Promise<void>((r) => setTimeout(r, 1500))])
  }
  await nextFrame()
  await nextFrame()

  const cleanup = () => {
    try {
      doc.body.innerHTML = ''
    } catch { /* ignore */ }
  }
  win.addEventListener('afterprint', cleanup, { once: true })
  window.setTimeout(cleanup, 120_000)

  onProgress?.(96, '请在打印窗口点击「保存」生成 PDF…')
  win.focus()
  win.print()

  return {
    pages: paginated.totalPages,
    method: 'web-print',
    durationMs: Date.now() - start,
    notices,
  }
}
