import { useEffect, useRef, useCallback } from 'react'
import { renderPreviewDom } from '../../core/previewDom'
import { prepareForPreview } from '../../core/documentIntake'
import { paginateSemanticHtml, renderPaginatedPreview } from '../../core/pdf/paginator'
import {
  PAGE_SIZE_PX,
  cssVarsFor,
  resolveTemplateBase,
  type DocSettings,
} from '../../core/templates'

interface PreviewPanelProps {
  content: string
  previewId: string
  settings: DocSettings
  a4Mode: boolean
  /** 专注预览缩放倍率（默认 1，不影响布局测量） */
  zoom?: number
  onScrollContainerReady: (el: HTMLElement | null) => void
  /** 每次预览渲染管线完成时回调（KaTeX/Mermaid 均就位），供状态条估算页数等 */
  onRendered?: (pageCount: number) => void
  /** 渲染管线完成时回调本轮渲染对应的原始 content、纯净语义 HTML 与实测页数 */
  onContentRendered?: (content: string, semanticHtml: string, pageCount: number) => void
  /** 当左侧内容为原始 LaTeX 源码并已在预览区自动排版渲染时回调 */
  onLatexLivePreview?: (active: boolean, convertedMarkdown: string) => void
}

/**
 * 最终排版预览面板：
 *   1. 自动识别 LaTeX / Markdown，确保预览区永远呈现整理后的最终样式，不暴露原始命令文本；
 *   2. 语义渲染（marked + KaTeX + Mermaid + 学术启发式 + 编号 + 表格均衡）产出纯净语义 HTML
 *      供 Word 导出与导出前自检共用；
 *   3. 在分页预览模式下按当前纸张与页边距执行真实分页（含表头重复、目录、页眉页脚、页码），
 *      与浏览器原生打印导出 PDF 100% 同构。
 */
export default function PreviewPanel({
  content,
  previewId,
  settings,
  a4Mode,
  zoom = 1,
  onScrollContainerReady,
  onRendered,
  onContentRendered,
  onLatexLivePreview,
}: PreviewPanelProps) {
  const previewRef = useRef<HTMLDivElement>(null)
  const renderKeyRef = useRef(0)

  const setScrollWrapperRef = useCallback(
    (node: HTMLDivElement | null) => {
      onScrollContainerReady(node)
    },
    [onScrollContainerReady],
  )

  useEffect(() => {
    renderKeyRef.current++
    const key = renderKeyRef.current
    const container = previewRef.current
    if (!container) return

    const base = resolveTemplateBase(settings.template)
    const styleVars = cssVarsFor(settings)

    const run = async () => {
      // 1. 智能识别与预览前非破坏性整理（支持直接输入原始 LaTeX 源码即时呈现排版效果）
      const prepared = prepareForPreview(content)
      if (renderKeyRef.current !== key) return
      onLatexLivePreview?.(prepared.autoConvertedLatex, prepared.content)

      // 2. 在与纸张内容区等宽的离屏宿主中完成语义渲染（KaTeX / Mermaid / 表格列宽均衡）
      const stage = document.createElement('div')
      stage.className = `md-preview tpl-${base.id} md-measure-host`
      for (const [k, v] of Object.entries(styleVars)) {
        stage.style.setProperty(k, v)
      }
      const pageDims = PAGE_SIZE_PX[settings.paper]
      const approxW = settings.orientation === 'landscape' ? pageDims.height : pageDims.width
      stage.style.width = `${Math.max(320, approxW - 192)}px`
      document.body.appendChild(stage)

      let semanticHtml = ''
      try {
        await renderPreviewDom(stage, prepared.content, settings)
        if (renderKeyRef.current !== key) return
        semanticHtml = stage.innerHTML
      } finally {
        stage.remove()
      }

      // 3. 按当前视图模式渲染到右侧预览容器
      let pageCount = 1
      if (a4Mode) {
        const paginated = await paginateSemanticHtml(semanticHtml, settings)
        if (renderKeyRef.current !== key) return
        renderPaginatedPreview(container, paginated, settings)
        pageCount = Math.max(1, paginated.totalPages)
      } else {
        container.classList.remove('md-paginated-root')
        container.innerHTML = semanticHtml
        const targetH =
          settings.orientation === 'landscape' ? pageDims.width : pageDims.height
        pageCount = Math.max(1, Math.round((container.scrollHeight || targetH) / targetH))
      }

      if (renderKeyRef.current !== key) return
      onContentRendered?.(content, semanticHtml, pageCount)
      onRendered?.(pageCount)
    }

    void run().catch((err) => {
      console.error('[MarkDoc] preview render failed:', err)
    })

    return () => {
      renderKeyRef.current++
    }
  }, [content, settings, a4Mode, onRendered, onContentRendered, onLatexLivePreview])

  const styleVars = cssVarsFor(settings) as React.CSSProperties

  return (
    <div
      ref={setScrollWrapperRef}
      className="h-full overflow-y-auto bg-slate-100 dark:bg-gray-900"
    >
      <div
        className="min-h-full"
        style={zoom !== 1 ? ({ zoom } as React.CSSProperties) : undefined}
      >
        <div
          id={previewId}
          ref={previewRef}
          style={styleVars}
          className={`md-preview tpl-${resolveTemplateBase(settings.template).id} ${
            a4Mode ? 'md-paginated-root' : 'a4-page'
          } max-w-none bg-white transition-colors min-h-full`}
        />
      </div>
    </div>
  )
}
