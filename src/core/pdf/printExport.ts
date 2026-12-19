/**
 * 原生浏览器打印 PDF 导出引擎（Web 隐藏 iframe 打印 + Electron printToPDF）
 *
 * 彻底替代 Web 端和桌面端笨重的 pdf-lib 逐字坐标绘制：
 *   - 与右侧预览区消费同一份 paginateSemanticHtml 分页结果，100% 所见即所得；
 *   - 直接借力 Chromium/Skia 原生矢量打印引擎：真文本可选中/搜索/复制、
 *     原生系统字体（宋体/黑体/微软雅黑/楷体/仿宋零下载）、KaTeX 矢量公式、
 *     Mermaid 矢量图、可点击超链接；
 *   - Electron 桌面端调用主进程 webContents.printToPDF()，无需经过打印弹窗直接保存；
 *   - Web 端通过纯净隐藏 iframe 直接唤起打印保存（用户点一次「保存」即得 PDF）；
 *   - 安卓 WebView 若不支持 window.print()，自动回退到本地 buildPdf Blob 分享面板。
 */

import type { DocSettings } from '../templates'
import { nextFrame } from '../nextFrame'
import { buildPrintDocumentHtml, paginateSemanticHtml } from './paginator'
import { isCapacitorNative } from '../../platform'

export interface PrintPdfExportOptions {
  /** 已渲染完成的语义 HTML（KaTeX / Mermaid / 表格均衡均已完成） */
  semanticHtml: string
  settings: DocSettings
  /** 文档标题（不含 .pdf 扩展名，用于浏览器打印默认文件名与桌面另存为） */
  filename: string
  onProgress?: (pct: number, label: string) => void
}

export interface PrintPdfExportResult {
  pages: number
  method: 'web-print' | 'electron-print' | 'fallback-blob'
  durationMs: number
  notices: string[]
}

const PRINT_IFRAME_ID = 'markdoc-print-frame'

/** 等待 iframe 内所有外部样式表加载完毕（带超时兜底，绝不挂起） */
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
      // 已解析完成
      if (link.sheet) {
        markOne()
        continue
      }
      link.addEventListener('load', markOne, { once: true })
      link.addEventListener('error', markOne, { once: true })
    }
  })
}

/** 等待 iframe 内所有图片加载完成（带超时兜底） */
function waitIframeImages(doc: Document, timeoutMs = 2000): Promise<void> {
  const imgs = Array.from(doc.querySelectorAll<HTMLImageElement>('img'))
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

/** 获取或创建专用于打印的隐藏 iframe（不能用 display:none，否则部分浏览器拒绝打印） */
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
 * 通过浏览器原生打印引擎导出 PDF：
 *   - Electron 桌面端：webContents.printToPDF() 直接另存为矢量 PDF
 *   - Web 端：隐藏 iframe 纯净文档直接拉起打印保存（默认即「另存为 PDF」）
 *   - Capacitor 安卓端（WebView 无打印能力）：降级回 buildPdf Blob 分享保存
 */
export async function exportPdfViaPrint(options: PrintPdfExportOptions): Promise<PrintPdfExportResult> {
  const start = Date.now()
  const { semanticHtml, settings, filename, onProgress } = options
  const notices: string[] = []

  onProgress?.(25, '正在按纸张尺寸智能分页…')
  const paginated = await paginateSemanticHtml(semanticHtml, settings)

  onProgress?.(65, '正在组装最终打印排版…')
  const printHtml = buildPrintDocumentHtml(paginated, settings, filename)

  const { platform, capabilities } = await import('../../platform')

  // ── 1. Electron 桌面端：主进程 printToPDF()，零打印弹窗直接保存矢量 PDF ──
  if (capabilities.desktop && typeof platform.printToPdf === 'function') {
    onProgress?.(85, '正在生成矢量 PDF（请选择保存路径）…')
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

  // ── 2. Capacitor 安卓 WebView：原生不支持 window.print，回退本地 Blob 分享 ──
  if (isCapacitorNative()) {
    onProgress?.(75, '移动端正在生成 PDF 文件…')
    const { buildPdf } = await import('./export')
    const stage = document.createElement('div')
    stage.className = 'md-preview'
    stage.innerHTML = semanticHtml
    const livePreview = document.getElementById('preview-container') ?? stage
    const res = await buildPdf(livePreview, settings)
    await platform.saveOrDownload(res.blob, `${filename}.pdf`)
    return {
      pages: res.pages,
      method: 'fallback-blob',
      durationMs: Date.now() - start,
      notices: res.notices,
    }
  }

  // ── 3. Web 浏览器：隐藏 iframe 纯净打印文档，一键拉起浏览器原生 PDF 保存 ──
  onProgress?.(80, '正在准备打印预览…')
  const iframe = ensurePrintIframe()
  const win = iframe.contentWindow
  const doc = iframe.contentDocument ?? win?.document
  if (!win || !doc || typeof win.print !== 'function') {
    throw new Error('当前浏览器环境不支持一键打印导出，请使用 Chrome / Edge / Safari 打开或按 Ctrl+P 打印')
  }

  doc.open()
  doc.write(printHtml)
  doc.close()

  await waitIframeStyles(doc)
  await waitIframeImages(doc)
  if (doc.fonts?.ready) {
    await Promise.race([
      doc.fonts.ready,
      new Promise<void>((r) => setTimeout(r, 1500)),
    ])
  }
  await nextFrame()
  await nextFrame()

  // 打印结束后清理 iframe 内容释放图片/字体内存
  const cleanup = () => {
    try {
      doc.body.innerHTML = ''
    } catch { /* ignore */ }
  }
  win.addEventListener('afterprint', cleanup, { once: true })
  // 兜底清理（若某些浏览器未触发 afterprint）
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
