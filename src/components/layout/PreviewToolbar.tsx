import {
  TEMPLATE_CONFIGS,
  TEMPLATE_ORDER,
  type LayoutDensity,
  type TemplateId,
} from '../../core/templates'
import { ExpandPreviewIcon, FileDownIcon, PagesIcon, SplitViewIcon } from './icons'

interface PreviewToolbarProps {
  templateId: string
  onTemplateChange: (id: TemplateId) => void
  density: LayoutDensity
  onDensityChange: (density: LayoutDensity) => void
  pageCount: number | null
  a4Mode: boolean
  onToggleA4Mode: () => void
  editorCollapsed: boolean
  onToggleEditorCollapsed: () => void
  zoom: number
  onZoomChange: (next: number) => void
  busy: boolean
  onExportPdf: () => void
  onExportPdfVector: () => void
  onExportWord: () => void
  isLatexLivePreview?: boolean
}

const ZOOM_STEPS = [0.75, 0.85, 1, 1.15, 1.25]
const DENSITY_OPTIONS: Array<{ id: LayoutDensity; label: string; tip: string }> = [
  { id: 'compact', label: '紧凑', tip: '9.5pt 字号 + 窄边距，一页容纳更多内容（适合复习提纲/代码速查）' },
  { id: 'standard', label: '标准', tip: '10.5pt 五号正文 + 1.8cm 边距，阅读与容量平衡（推荐）' },
  { id: 'comfortable', label: '宽松', tip: '12pt 小四正文 + 2.54cm 边距，传统大字号公文风格' },
]

/**
 * 右侧最终排版预览区顶部操作栏：
 *   - 模板即点即换（通用 / 学术 / 商务）+ 一键版面密度（紧凑 / 标准 / 宽松）
 *   - 实时精确页数徽标
 *   - 分页视图 / 流式视图切换
 *   - 专注预览模式（一键收起左侧编辑区）+ 缩放控制
 *   - 醒目的主操作「导出 PDF」按钮（零弹窗直接下载 .pdf）+ 可选「矢量打印」次级入口
 */
export default function PreviewToolbar({
  templateId,
  onTemplateChange,
  density,
  onDensityChange,
  pageCount,
  a4Mode,
  onToggleA4Mode,
  editorCollapsed,
  onToggleEditorCollapsed,
  zoom,
  onZoomChange,
  busy,
  onExportPdf,
  onExportPdfVector,
  onExportWord,
  isLatexLivePreview,
}: PreviewToolbarProps) {
  const activeBase = templateId in TEMPLATE_CONFIGS ? (templateId as TemplateId) : 'general'

  const stepZoom = (delta: number) => {
    const idx = ZOOM_STEPS.reduce(
      (best, v, i) => (Math.abs(v - zoom) < Math.abs(ZOOM_STEPS[best] - zoom) ? i : best),
      2,
    )
    const next = ZOOM_STEPS[Math.max(0, Math.min(ZOOM_STEPS.length - 1, idx + delta))]
    onZoomChange(next)
  }

  return (
    <div className="shrink-0 px-3 py-1.5 bg-white dark:bg-gray-800 border-b border-gray-200 dark:border-gray-700 flex items-center justify-between gap-2 flex-wrap">
      {/* 左侧：预览标题 + 模板快切 + 精确页数 */}
      <div className="flex items-center gap-2 min-w-0 flex-wrap">
        <span className="text-xs font-semibold text-gray-700 dark:text-gray-200 whitespace-nowrap">
          最终排版预览
        </span>

        <select
          aria-label="快速切换排版模板"
          value={activeBase}
          onChange={(e) => onTemplateChange(e.target.value as TemplateId)}
          className="text-xs px-2 py-0.5 rounded border border-gray-200 dark:border-gray-600 bg-gray-50 dark:bg-gray-700 text-gray-700 dark:text-gray-200 focus:outline-none focus:ring-1 focus:ring-blue-500 cursor-pointer"
          title="切换排版模板，预览与导出 PDF 实时同步"
        >
          {TEMPLATE_ORDER.map((id) => (
            <option key={id} value={id}>
              {TEMPLATE_CONFIGS[id].name}
            </option>
          ))}
          {!(templateId in TEMPLATE_CONFIGS) && (
            <option value={activeBase}>自定义模板</option>
          )}
        </select>

        <div
          className="inline-flex rounded-md overflow-hidden border border-gray-200 dark:border-gray-600 text-[11px]"
          role="group"
          aria-label="版面密度"
        >
          {DENSITY_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              data-testid={`density-${opt.id}`}
              onClick={() => onDensityChange(opt.id)}
              title={opt.tip}
              className={`px-2 py-0.5 transition-colors ${
                density === opt.id
                  ? 'bg-blue-50 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300 font-semibold'
                  : 'bg-white dark:bg-gray-800 text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {pageCount !== null && (
          <span
            data-testid="preview-page-count"
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-900/40 text-indigo-700 dark:text-indigo-300 text-[11px] font-medium whitespace-nowrap"
            title="按当前纸张与页边距实测的分页数"
          >
            <PagesIcon className="h-3 w-3" />
            共 {pageCount} 页
          </span>
        )}

        {isLatexLivePreview && (
          <span className="px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300 text-[10px] font-medium whitespace-nowrap">
            LaTeX 已自动排版
          </span>
        )}
      </div>

      {/* 右侧：分页模式 / 专注预览缩放 / 一键收起编辑 / 明确导出 PDF 按钮 */}
      <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
        <div className="flex rounded-md overflow-hidden border border-gray-200 dark:border-gray-600 text-[11px]" role="tablist" aria-label="预览排版模式">
          <button
            role="tab"
            aria-selected={a4Mode}
            onClick={() => { if (!a4Mode) onToggleA4Mode() }}
            className={`px-2 py-1 transition-colors ${
              a4Mode
                ? 'bg-blue-50 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300 font-semibold'
                : 'bg-white dark:bg-gray-800 text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700'
            }`}
            title="真实分页视图：按纸张尺寸分页，呈现页眉、页脚与页码（与导出 PDF 完全一致）"
          >
            分页预览
          </button>
          <button
            role="tab"
            aria-selected={!a4Mode}
            onClick={() => { if (a4Mode) onToggleA4Mode() }}
            className={`px-2 py-1 transition-colors ${
              !a4Mode
                ? 'bg-blue-50 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300 font-semibold'
                : 'bg-white dark:bg-gray-800 text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700'
            }`}
            title="流式长页视图：连续滚动浏览全文"
          >
            流式
          </button>
        </div>

        {editorCollapsed && (
          <div className="hidden sm:flex items-center border border-gray-200 dark:border-gray-600 rounded-md overflow-hidden text-[11px]">
            <button
              onClick={() => stepZoom(-1)}
              disabled={zoom <= ZOOM_STEPS[0]}
              className="px-1.5 py-1 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-40"
              title="缩小预览"
            >
              －
            </button>
            <button
              onClick={() => onZoomChange(1)}
              className="px-1.5 py-1 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 tabular-nums"
              title="恢复 100% 缩放"
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              onClick={() => stepZoom(1)}
              disabled={zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]}
              className="px-1.5 py-1 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-40"
              title="放大预览"
            >
              ＋
            </button>
          </div>
        )}

        <button
          type="button"
          data-testid="toggle-focus-preview"
          onClick={onToggleEditorCollapsed}
          className={`inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded-md border transition-colors ${
            editorCollapsed
              ? 'border-blue-300 dark:border-blue-700 bg-blue-50 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300'
              : 'border-gray-200 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700'
          }`}
          title={editorCollapsed ? '恢复左侧源码编辑区（双栏对照）' : '收起左侧编辑区，全宽专注查看最终排版效果'}
        >
          {editorCollapsed ? <SplitViewIcon className="h-3.5 w-3.5" /> : <ExpandPreviewIcon className="h-3.5 w-3.5" />}
          <span>{editorCollapsed ? '恢复编辑' : '专注预览'}</span>
        </button>

        <button
          type="button"
          data-testid="preview-export-word"
          onClick={onExportWord}
          disabled={busy}
          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md border border-gray-200 dark:border-gray-600 text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors disabled:opacity-50"
          title="导出排版好的 Word 文档（.docx）"
        >
          Word
        </button>

        <button
          type="button"
          data-testid="preview-export-pdf-vector"
          onClick={onExportPdfVector}
          disabled={busy}
          className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md border border-gray-200 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors disabled:opacity-50"
          title="可选：调用浏览器矢量打印引擎生成可选中文字的 PDF（会弹出打印确认窗）"
        >
          矢量打印
        </button>

        <button
          type="button"
          data-testid="preview-export-pdf"
          onClick={onExportPdf}
          disabled={busy}
          className="inline-flex items-center gap-1.5 px-3 py-1 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white text-xs font-semibold rounded-md shadow-sm transition-all disabled:opacity-50"
          title="直接按当前预览样式生成并下载高清 PDF（不弹打印窗口）"
        >
          <FileDownIcon className="h-3.5 w-3.5" />
          <span>{busy ? '导出中…' : '导出 PDF'}</span>
        </button>
      </div>
    </div>
  )
}
