import { useState, useCallback, useEffect, useMemo, useRef, useDeferredValue } from 'react'
import EditorPanel, { type EditorHandle } from './components/layout/EditorPanel'
import PreviewPanel from './components/layout/PreviewPanel'
import PreviewToolbar from './components/layout/PreviewToolbar'
import Toolbar from './components/layout/Toolbar'
import StatusBar, { countTables, countMath, countImages } from './components/layout/StatusBar'
import DeepFixModal from './components/modals/DeepFixModal'
import SmartFormatModal from './components/modals/SmartFormatModal'
import DocumentSettingsModal from './components/modals/DocumentSettingsModal'
import HistoryModal from './components/modals/HistoryModal'
import PreExportModal from './components/modals/PreExportModal'
import ExportProgressModal from './components/modals/ExportProgressModal'
import AuthModal, { type AuthModalMode } from './components/modals/AuthModal'
import ImportLinkModal from './components/modals/ImportLinkModal'
import BatchExportModal from './components/modals/BatchExportModal'
import AccountModal from './components/modals/AccountModal'
import Landing from './components/Landing'
import { prepareDocumentContent, type IntakeResult } from './core/documentIntake'
import {
  accountEnabled,
  onAuthChange,
  refreshRemaining,
  requestExportTicket,
  saveCloudHistory,
  saveCloudDraft,
  signOut,
  type AccountUser,
  type Remaining,
} from './core/account'
import { validateMarkdown, detectEncodingIssues } from './core/validator'
import { smartFormatText } from './core/formatter'
import { repairAiMarkdown, type RepairFix } from './core/repair'
import { runPreflight, type PreflightResult } from './core/preflight'
import { saveToHistory, clearHistory, consumeHistoryError, type HistoryEntry } from './core/history'
import { buildExportFilename } from './core/filename'
import { extractFormulas } from './core/markdown'
import ExportReportModal, { type ExportQualityReport } from './components/modals/ExportReportModal'

/** 导出日志用的源文本残留预警（只报类型，不携带内容） */
function sourceWarnings(md: string): string[] {
  const w: string[] = []
  if (/^[ \t]*[=]{3,}[ \t]*page[ \t]+\d+[ \t]*[=]{3,}[ \t]*$/gim.test(md)) w.push('源文本含 PDF 分页标记')
  if (/\\\*\\\*[^*\n]{1,300}\\\*\\\*/.test(md)) w.push('源文本含转义加粗标记')
  if (/&lt;(table|tr|td)[\s&gt;]/i.test(md)) w.push('源文本含转义 HTML 表格')
  return w
}

/**
 * 把导出降级的公式对照回源 Markdown 行号（自检报告「第 N 行」的来源）。
 * 匹配按「去空白后相等 → 互相包含」两级进行，命中即从候选池移除，
 * 保证重复公式各归各的行。
 */
function matchFormulaLines(
  degraded: string[],
  md: string,
): { formula: string; line?: number }[] {
  const pool = extractFormulas(md).map((f) => ({
    line: f.line,
    norm: f.formula.replace(/\s+/g, ''),
  }))
  return degraded.map((formula) => {
    const norm = formula.replace(/\s+/g, '')
    const idx = pool.findIndex((f) => f.norm === norm)
    const hit = idx >= 0 ? idx : pool.findIndex((f) => f.norm.includes(norm) || norm.includes(f.norm))
    if (hit < 0) return { formula }
    const line = pool[hit].line
    pool.splice(hit, 1)
    return { formula, line }
  })
}
// 导出链路按需加载：docx / pdf-lib / 字体子集化体积大且只有导出时用到，
// 动态导入使其不进首屏 chunk（首次导出会有一次性的模块加载，可忽略）
import {
  loadDocSettings,
  saveDocSettings,
  loadCustomTemplates,
  getTemplateLabel,
  seedSettingsFromTemplate,
  applyLayoutDensity,
  detectLayoutDensity,
  type DocSettings,
  type CustomTemplate,
  type LayoutDensity,
  type TemplateId,
} from './core/templates'
import { platform, capabilities, isCapacitorNative } from './platform'

const A4_KEY = 'markdoc.a4mode.v1'

const DEFAULT_CONTENT = `# MarkDoc

把 **ChatGPT / DeepSeek / Kimi** 的回答粘贴到左侧，一键导出排版好的 **Word 和 PDF** —— 公式在 Word 中是原生可编辑公式，在 PDF 中保持矢量清晰，表格自动套用学术三线表。

---

## 🧮 LaTeX 数学公式

行内公式：质能方程 $E = mc^2$ 以及 $\\alpha^2 + \\beta^2 = \\gamma^2$

块级公式：

$$\\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi}$$

$$\\sum_{n=1}^{\\infty} \\frac{1}{n^2} = \\frac{\\pi^2}{6}$$

矩阵与分段函数：

$$\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}$$

$$\\begin{cases} x^2, & x \\ge 0 \\\\ -x, & x < 0 \\end{cases}$$

## 📋 表格与有序列表

| 模型 | 参数量 | 上下文长度 |
|------|--------|-----------|
| Model A | 7B | 32K |
| Model B | 32B | 128K |

1. 粘贴 AI 回答（格式破损会自动修复）
2. 在右侧确认排版效果，可先切「最终效果」检查分页
3. 点击「导出 Word」或「导出 PDF」

---

## 📊 Mermaid 流程图

\`\`\`mermaid
graph TD
    A[开始] --> B{判断条件}
    B -->|条件成立| C[执行操作]
    B -->|条件不成立| D[结束]
    C --> D
\`\`\`

## 💻 代码

\`\`\`python
def quicksort(arr):
    if len(arr) <= 1:
        return arr
    pivot = arr[len(arr) // 2]
    left = [x for x in arr if x < pivot]
    right = [x for x in arr if x >= pivot]
    return quicksort(left) + quicksort(right)
\`\`\`

> 💡 试试右上角的「⚙ 文档设置」切换模板、字体、页眉页脚，还能另存为我的模板。
`

interface ToastState {
  id: number
  icon: string
  message: string
  details?: string[]
  /** 存在时点击 toast 复制诊断信息 */
  diagnostics?: string
}

function loadA4Mode(): boolean {
  try {
    const raw = localStorage.getItem(A4_KEY)
    if (raw !== null) return raw === 'true'
  } catch { /* ignore */ }
  return true
}

export default function App() {
  const [markdownContent, setMarkdownContent] = useState('')
  // 偏好初始化：上次的选择 > 系统深色 > 默认值
  const [darkMode, setDarkMode] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('markdoc.uiPrefs.v1') ?? '{}') as { darkMode?: boolean; scrollSyncEnabled?: boolean }
      if (typeof saved.darkMode === 'boolean') return saved.darkMode
    } catch { /* ignore */ }
    try {
      return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches
    } catch { return false }
  })
  const [scrollSyncEnabled, setScrollSyncEnabled] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('markdoc.uiPrefs.v1') ?? '{}') as { darkMode?: boolean; scrollSyncEnabled?: boolean }
      if (typeof saved.scrollSyncEnabled === 'boolean') return saved.scrollSyncEnabled
    } catch { /* ignore */ }
    return true
  })
  const [editorScrollEl, setEditorScrollEl] = useState<HTMLElement | null>(null)
  const [previewScrollEl, setPreviewScrollEl] = useState<HTMLElement | null>(null)
  const [dismissedWarnings, setDismissedWarnings] = useState<number>(0)
  const [showDeepFix, setShowDeepFix] = useState(false)
  const [showSmartFormat, setShowSmartFormat] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [showHistory, setShowHistory] = useState(false)
  const [settings, setSettings] = useState<DocSettings>(loadDocSettings)
  const [customTemplates, setCustomTemplates] = useState<CustomTemplate[]>(loadCustomTemplates)
  const [a4Mode, setA4Mode] = useState<boolean>(loadA4Mode)
  const [editorCollapsed, setEditorCollapsed] = useState<boolean>(false)
  const [previewZoom, setPreviewZoom] = useState<number>(1)
  const [previewPageCount, setPreviewPageCount] = useState<number | null>(null)
  const [intakeNotice, setIntakeNotice] = useState<IntakeResult | null>(null)
  const [latexLivePreview, setLatexLivePreview] = useState<{ active: boolean; converted: string }>({
    active: false,
    converted: '',
  })
  const [mobileTab, setMobileTab] = useState<'editor' | 'preview'>('editor')
  const [preflight, setPreflight] = useState<PreflightResult | null>(null)
  const [pendingExport, setPendingExport] = useState<'docx' | 'pdf' | null>(null)
  const semanticHtmlRef = useRef<string>('')

  // ── 账号体系状态（未配置 Supabase 时 accountEnabled=false，全部逻辑旁路）──
  const [authModal, setAuthModal] = useState<{ open: boolean; mode: AuthModalMode; banner?: string; resume: 'docx' | 'pdf' | null }>({ open: false, mode: 'login', resume: null })
  const [authUser, setAuthUser] = useState<AccountUser | null>(null)
  const [quotaRemaining, setQuotaRemaining] = useState<Remaining | null>(null)
  const [busy, setBusy] = useState(false)
  const exportInFlightRef = useRef(false)
  const [exportProgress, setExportProgress] = useState<{ pct: number; label: string } | null>(null)
  const [exportReport, setExportReport] = useState<ExportQualityReport | null>(null)
  const [showImportLink, setShowImportLink] = useState(false)
  const [showBatchExport, setShowBatchExport] = useState(false)
  const [showAccount, setShowAccount] = useState(false)
  const exportCancelRef = useRef(false)
  const [toast, setToast] = useState<ToastState | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const editorRef = useRef<EditorHandle>(null)
  const previewId = 'preview-container'

  // ── 落地页：首次进入先看到产品介绍，点「立即体验」进入编辑器 ─────────────
  // 直接跳过落地页的场景：扩展导入（#ext-import=）、Electron 桌面版、
  // 安卓原生壳、自动化会话（web e2e 断言首屏即编辑器）
  const [entered, setEntered] = useState(
    () =>
      window.location.hash.startsWith('#ext-import=') ||
      capabilities.desktop ||
      isCapacitorNative() ||
      navigator.webdriver === true,
  )
  const [landingLeaving, setLandingLeaving] = useState(false)

  const enterApp = useCallback(() => {
    setLandingLeaving(true)
    window.setTimeout(() => setEntered(true), 280)
  }, [])

  const handleLandingAuth = useCallback((mode: 'login' | 'register') => {
    setAuthModal((m) => ({ ...m, open: true, mode, resume: null }))
  }, [])

  /** 大文档性能：预览渲染与告警扫描使用延迟值，输入不被阻塞 */
  const deferredContent = useDeferredValue(markdownContent)

  const lastExportRef = useRef<'ok' | 'fail' | null>(null)
  const lastPreflightRef = useRef<PreflightResult | null>(null)
  const lastHistoryToastRef = useRef<string>('')

  // ── Settings / A4 persistence ────────────────────────────────────────────
  useEffect(() => {
    saveDocSettings(settings)
  }, [settings])
  useEffect(() => {
    localStorage.setItem(A4_KEY, a4Mode ? 'true' : 'false')
  }, [a4Mode])

  // ── Toast auto dismiss ───────────────────────────────────────────────────
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 5000)
    return () => clearTimeout(t)
  }, [toast])

  const showToast = useCallback((icon: string, message: string, details?: string[], diagnostics?: string) => {
    setToast({ id: Date.now(), icon, message, details, diagnostics })
  }, [])

  // ── 浏览器扩展导入桥（#ext-import=<id>）────────────────────────────────────
  //  流程：扩展把内容存入临时区（30 分钟 TTL，一次性）→ 打开本站 →
  //  本站 postMessage 请求 → 扩展桥 content script 转发 → 内容回填编辑器。
  useEffect(() => {
    const m = window.location.hash.match(/^#ext-import=([A-Za-z0-9_-]+)$/)
    if (!m) return
    const importId = m[1]
    let settled = false

    const finish = (payload: { markdown?: string; documentTitle?: string; platform?: string } | null) => {
      if (settled) return
      settled = true
      window.removeEventListener('message', onMessage)
      if (payload?.markdown) {
        const intake = prepareDocumentContent(payload.markdown)
        setMarkdownContent(intake.markdown)
        setIntakeNotice(intake.changed ? intake : null)
        const from = payload.platform ? `来自 ${payload.platform}` : '来自扩展'
        showToast('✅', `${from}：已导入「${payload.documentTitle || '未命名内容'}」到编辑器`,
          intake.changes.length > 0 ? intake.changes : undefined)
      } else {
        showToast('⚠️', '未能取回扩展内容：导入已过期（30 分钟有效期）或扩展未启用')
      }
      // 清理 hash，避免刷新重复导入
      window.history.replaceState(null, '', window.location.pathname + window.location.search)
    }

    const onMessage = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== window.location.origin) return
      const data = event.data as { source?: string; type?: string; id?: string; payload?: unknown } | null
      if (!data || data.source !== 'markdoc-ext' || data.type !== 'EXT_IMPORT_CONTENT' || data.id !== importId) return
      finish((data.payload as { markdown?: string; documentTitle?: string; platform?: string }) ?? null)
    }
    window.addEventListener('message', onMessage)

    // 请求内容（扩展桥收到后转发给 background）
    window.postMessage({ source: 'markdoc-web', type: 'EXT_IMPORT_REQUEST', id: importId }, window.location.origin)
    // 桥未就绪时重试一次；5s 超时给出明确提示
    const retry = setTimeout(() => {
      if (!settled) window.postMessage({ source: 'markdoc-web', type: 'EXT_IMPORT_REQUEST', id: importId }, window.location.origin)
    }, 800)
    const timeout = setTimeout(() => {
      if (!settled) {
        showToast('💡', '未检测到 MarkDoc 扩展响应：内容只经扩展本地通道传输，请确认已安装并启用扩展')
        settled = true
        window.removeEventListener('message', onMessage)
        window.history.replaceState(null, '', window.location.pathname + window.location.search)
      }
    }, 5000)

    return () => {
      settled = true
      clearTimeout(retry)
      clearTimeout(timeout)
      window.removeEventListener('message', onMessage)
    }
  }, [showToast])

  // ── Validation (live banner) ─────────────────────────────────────────────
  const warnings = useMemo(() => {
    if (!deferredContent) return []
    const mdWarnings = validateMarkdown(deferredContent)
    const encWarnings = detectEncodingIssues(deferredContent)
    return [...mdWarnings, ...encWarnings]
  }, [deferredContent])

  useEffect(() => {
    setDismissedWarnings(0)
  }, [warnings.length])

  // ── Scroll sync ──────────────────────────────────────────────────────────
  useEffect(() => {
    if (!scrollSyncEnabled || !editorScrollEl || !previewScrollEl) return

    let isSyncing = false
    let rafId = 0

    const onEditor = () => {
      if (isSyncing) return
      isSyncing = true
      const ratio = editorScrollEl.scrollTop / (editorScrollEl.scrollHeight - editorScrollEl.clientHeight)
      previewScrollEl.scrollTop = ratio * (previewScrollEl.scrollHeight - previewScrollEl.clientHeight)
      rafId = requestAnimationFrame(() => { isSyncing = false })
    }
    const onPreview = () => {
      if (isSyncing) return
      isSyncing = true
      const ratio = previewScrollEl.scrollTop / (previewScrollEl.scrollHeight - previewScrollEl.clientHeight)
      editorScrollEl.scrollTop = ratio * (editorScrollEl.scrollHeight - editorScrollEl.clientHeight)
      rafId = requestAnimationFrame(() => { isSyncing = false })
    }

    editorScrollEl.addEventListener('scroll', onEditor, { passive: true })
    previewScrollEl.addEventListener('scroll', onPreview, { passive: true })

    return () => {
      cancelAnimationFrame(rafId)
      editorScrollEl.removeEventListener('scroll', onEditor)
      previewScrollEl.removeEventListener('scroll', onPreview)
    }
  }, [scrollSyncEnabled, editorScrollEl, previewScrollEl])

  // ── Dark mode ────────────────────────────────────────────────────────────
  // 偏好持久化（刷新后保持）；首次访问跟随系统深色设置
  useEffect(() => {
    if (darkMode) {
      document.documentElement.classList.add('dark')
    } else {
      document.documentElement.classList.remove('dark')
    }
    try {
      localStorage.setItem('markdoc.uiPrefs.v1', JSON.stringify({ darkMode, scrollSyncEnabled }))
    } catch { /* 存储不可用时静默 */ }
  }, [darkMode, scrollSyncEnabled])

  // ── History autosave (debounced) ─────────────────────────────────────────
  // 需求：历史跟随账号——登录后编辑自动保存进云端（与导出同一列表，最多 10 条，
  // 退出登录不可见、重新登录恢复）；未登录不产生任何历史；
  // 未启用账号体系的旧部署保持原本地历史行为。
  useEffect(() => {
    if (!markdownContent) return
    if (accountEnabled) {
      if (!authUser) return
      const t = setTimeout(() => { void saveCloudDraft(markdownContent) }, 1500)
      return () => clearTimeout(t)
    }
    const t = setTimeout(() => {
      saveToHistory(markdownContent)
      const err = consumeHistoryError()
      // 同一条错误只提示一次，避免连续编辑时反复打扰
      if (err && err !== lastHistoryToastRef.current) {
        lastHistoryToastRef.current = err
        showToast('⚠️', err)
      }
    }, 1500)
    return () => clearTimeout(t)
  }, [markdownContent, authUser, showToast])

  // ── Basic handlers ───────────────────────────────────────────────────────
  const handleContentChange = useCallback((value: string) => {
    setMarkdownContent(value)
  }, [])

  const handleClear = useCallback(() => {
    setMarkdownContent('')
    setIntakeNotice(null)
    setLatexLivePreview({ active: false, converted: '' })
  }, [])

  const handleLoadExample = useCallback(() => {
    setMarkdownContent(DEFAULT_CONTENT)
    setIntakeNotice(null)
    showToast('💡', '已载入示例内容')
  }, [showToast])

  /** 统一内容导入/粘贴智能整理入口：自动识别 LaTeX / Markdown / 未排版文本并还原格式 */
  const applyIntakeContent = useCallback((raw: string, filename?: string) => {
    const intake = prepareDocumentContent(raw, { filename })
    setMarkdownContent(intake.markdown)
    setIntakeNotice(intake.changed ? intake : null)
    return intake
  }, [])

  const handleImportFile = useCallback(async (file: File) => {
    try {
      const text = await file.text()
      const intake = applyIntakeContent(text, file.name)
      if (intake.changed) {
        showToast('✨', `已识别为 ${intake.kindLabel} 并自动整理排版`, intake.changes.slice(0, 3))
      } else {
        showToast('📂', `已导入 ${file.name}`)
      }
    } catch {
      showToast('⚠️', '文件读取失败，请重试')
    }
  }, [applyIntakeContent, showToast])

  /** 快速模式：工具栏模板缩略图一键切换（语义与高级设置里的系统模板一致） */
  const handleTemplateChange = useCallback((id: TemplateId) => {
    setSettings(seedSettingsFromTemplate(id, settings))
  }, [settings])

  /** 预览区一键版面密度切换（紧凑 / 标准 / 宽松） */
  const handleDensityChange = useCallback((density: LayoutDensity) => {
    setSettings((prev) => applyLayoutDensity(prev, density))
  }, [])

  /** 桌面版：原生对话框打开本地 Markdown / LaTeX；Web 回退到文件选择 input */
  const handleOpenLocalFile = useCallback(async () => {
    if (capabilities.openLocalFile) {
      const opened = await platform.openMarkdownFile()
      if (opened) {
        const intake = applyIntakeContent(opened.content, opened.name)
        if (intake.changed) {
          showToast('✨', `已识别为 ${intake.kindLabel} 并自动整理排版`, intake.changes.slice(0, 3))
        } else {
          showToast('📂', `已导入 ${opened.name}`)
        }
      }
      return
    }
    fileInputRef.current?.click()
  }, [applyIntakeContent, showToast])

  /** 桌面版：Markdown 另存为本地文件（Web 无此能力，按钮不显示） */
  const handleSaveLocalFile = useCallback(async () => {
    if (!markdownContent.trim()) {
      showToast('💡', '当前没有可保存的内容')
      return
    }
    const name = buildExportFilename(markdownContent, settings.documentTitle)
    const result = await platform.saveMarkdownFile(name, markdownContent)
    if (result === 'saved') showToast('💾', '已保存到本地')
    else if (result === 'cancelled') showToast('ℹ️', '已取消保存')
  }, [markdownContent, settings.documentTitle, showToast])

  /** 空状态「从剪贴板粘贴」：自动识别 LaTeX / Markdown / AI 脏文本并整理结构 */
  const handleClipboardPaste = useCallback(async () => {
    try {
      if (!navigator.clipboard?.readText) {
        throw new Error('Clipboard API unavailable')
      }
      const text = await navigator.clipboard.readText()
      if (!text.trim()) {
        showToast('📋', '剪贴板是空的，请先复制内容')
        return
      }
      const intake = applyIntakeContent(text)
      if (intake.changed) {
        showToast(
          '✨',
          `已识别为 ${intake.kindLabel} 并自动整理排版`,
          intake.changes.slice(0, 4),
        )
      } else {
        showToast('✅', '已粘贴剪贴板内容')
      }
    } catch (err) {
      console.warn('clipboard read failed', err)
      showToast('⚠️', '无法读取剪贴板，请在编辑器中按 Ctrl+V 粘贴')
    }
  }, [applyIntakeContent, showToast])

  const handlePasteRepaired = useCallback((fixes: RepairFix[]) => {
    showToast(
      '✨',
      `已自动修复 ${fixes.length} 处 AI 格式问题`,
      fixes.slice(0, 4).map((f) => `第 ${f.line} 行：${f.message}`),
    )
  }, [showToast])

  const handleEditorAutoFormatted = useCallback((intake: IntakeResult) => {
    setIntakeNotice(intake.changed ? intake : null)
    showToast(
      '✨',
      `已识别为 ${intake.kindLabel} 并自动整理排版`,
      intake.changes.slice(0, 4),
    )
  }, [showToast])

  const handleEditorReplaceContent = useCallback((content: string, filename?: string) => {
    const intake = applyIntakeContent(content, filename)
    if (intake.changed) {
      showToast('✨', `已识别为 ${intake.kindLabel} 并自动整理排版`, intake.changes.slice(0, 3))
    }
  }, [applyIntakeContent, showToast])

  const handleRepairFormat = useCallback(() => {
    if (!markdownContent.trim()) {
      showToast('💡', '当前没有可修复的内容')
      return
    }
    const { fixed, fixes } = repairAiMarkdown(markdownContent)
    if (fixes.length === 0) {
      showToast('✓', '未发现可自动修复的问题')
      return
    }
    setMarkdownContent(fixed)
    showToast('🪄', `已修复 ${fixes.length} 处格式问题`, fixes.slice(0, 4).map((f) => `第 ${f.line} 行：${f.message}`))
  }, [markdownContent, showToast])

  const handleDeepFixApply = useCallback((result: { fixed: string; summary: string[] }) => {
    setMarkdownContent(result.fixed)
    showToast('🧩', result.summary[0] ?? '已应用 AI 内容修复', result.summary.slice(1, 4))
  }, [showToast])

  // ── 「修复并导出 Word」：应用修复 → 等预览真正渲染出这份内容 → 再走导出链路。
  // 此前是固定 600ms 定时，Mermaid 动态 import 慢时图表会以源码降级进 Word（竞态）。
  const exportWordRef = useRef<(() => void) | null>(null)
  exportWordRef.current = () => handleExport('docx')
  const pendingExportContentRef = useRef<string | null>(null)
  const exportFallbackTimerRef = useRef<number | null>(null)

  const handleContentRendered = useCallback((rendered: string, semanticHtml: string, pageCount: number) => {
    semanticHtmlRef.current = semanticHtml
    setPreviewPageCount(pageCount)
    if (pendingExportContentRef.current !== null && rendered === pendingExportContentRef.current) {
      pendingExportContentRef.current = null
      if (exportFallbackTimerRef.current) {
        clearTimeout(exportFallbackTimerRef.current)
        exportFallbackTimerRef.current = null
      }
      // 下一帧再导出：确保本轮渲染彻底收尾（busy 状态、DOM 事件等）
      setTimeout(() => exportWordRef.current?.(), 50)
    }
  }, [])

  const handleLatexLivePreview = useCallback((active: boolean, convertedMarkdown: string) => {
    setLatexLivePreview((prev) =>
      prev.active === active && prev.converted === convertedMarkdown
        ? prev
        : { active, converted: convertedMarkdown },
    )
  }, [])

  const handleDeepFixApplyAndExport = useCallback((result: { fixed: string; summary: string[] }) => {
    // 空内容防御：修复结果为空时不进入导出链路（避免导出示例内容）
    if (!result.fixed.trim()) return
    setMarkdownContent(result.fixed)
    showToast('🧩', result.summary[0] ?? '已应用 AI 内容修复', result.summary.slice(1, 4))
    // 等待预览渲染出与 result.fixed 一致的内容（onContentRendered 精确匹配），
    // 8s 兜底：极端情况（渲染管线异常/标签页休眠）下仍然导出
    pendingExportContentRef.current = result.fixed
    if (exportFallbackTimerRef.current) clearTimeout(exportFallbackTimerRef.current)
    exportFallbackTimerRef.current = window.setTimeout(() => {
      if (pendingExportContentRef.current !== null) {
        pendingExportContentRef.current = null
        exportWordRef.current?.()
      }
    }, 8000)
  }, [showToast])

  const handleSmartFormatApply = useCallback(() => {
    setMarkdownContent((prev) => {
      const intake = prepareDocumentContent(prev)
      if (intake.detectedKind === 'latex-doc' || intake.detectedKind === 'latex-fragment') {
        setIntakeNotice(intake.changed ? intake : null)
        return intake.markdown
      }
      const formatted = smartFormatText(prev)
      return repairAiMarkdown(formatted).fixed
    })
    setShowSmartFormat(false)
  }, [])

  // ── Export orchestration: preflight → modal or direct export ────────────
  const doExportDocx = useCallback(async () => {
    const previewEl = document.getElementById(previewId)
    const semanticHtml = semanticHtmlRef.current || previewEl?.innerHTML || ''
    if (!semanticHtml || !markdownContent.trim()) return
    setBusy(true)
    const startedAt = Date.now()
    try {
      const name = buildExportFilename(markdownContent, settings.documentTitle)
      const { exportToDocx, getLastDocxExportStats } = await import('./core/exporter')
      await exportToDocx(semanticHtml, name, { settings })
      lastExportRef.current = 'ok'
      const stats = getLastDocxExportStats()
      const { recordExportEvent } = await import('./core/exportLog')
      recordExportEvent({
        ts: new Date().toISOString(), format: 'docx', outcome: 'ok',
        durationMs: Date.now() - startedAt, ...stats ?? {},
        warnings: sourceWarnings(markdownContent),
      })
      if (stats) {
        // 质量自检报告：逐条列出转原生公式失败的公式（含源码行号）
        setExportReport({
          durationMs: Date.now() - startedAt,
          mathTotal: stats.mathTotal,
          mathOmml: stats.mathOmml,
          degraded: matchFormulaLines(stats.degradedFormulas, markdownContent),
          tables: stats.tables,
          tablesFromEmbeddedText: stats.tablesFromEmbeddedText,
          mermaidTotal: stats.mermaidTotal,
          mermaidCaptured: stats.mermaidCaptured,
          warnings: sourceWarnings(markdownContent),
        })
      }
      showToast('✅', 'Word 导出成功，公式可在 Word 中直接编辑')
    } catch (err) {
      lastExportRef.current = 'fail'
      console.error('DOCX export failed:', err)
      const { recordExportEvent } = await import('./core/exportLog')
      recordExportEvent({
        ts: new Date().toISOString(), format: 'docx', outcome: 'fail',
        durationMs: Date.now() - startedAt,
        error: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
      })
      showToast('⚠️', 'DOCX 导出失败，请重试')
    } finally {
      setBusy(false)
    }
  }, [markdownContent, settings, showToast])

  const doExportPdf = useCallback(async () => {
    const previewEl = document.getElementById(previewId)
    const semanticHtml = semanticHtmlRef.current || previewEl?.innerHTML || ''
    if (!semanticHtml || !markdownContent.trim()) return
    setBusy(true)
    const startedAt = Date.now()
    exportCancelRef.current = false
    setExportProgress({ pct: 8, label: '正在整理分页与排版样式…' })
    try {
      const name = buildExportFilename(markdownContent, settings.documentTitle)
      const { exportPdfDirectDownload } = await import('./core/pdf/printExport')
      const result = await exportPdfDirectDownload({
        semanticHtml,
        settings,
        filename: name,
        checkCancel: () => exportCancelRef.current,
        onProgress: (pct, label) => setExportProgress({ pct, label }),
      })
      lastExportRef.current = 'ok'
      const pages = result.pages
      const secs = (result.durationMs / 1000).toFixed(1)
      const { recordExportEvent } = await import('./core/exportLog')
      recordExportEvent({
        ts: new Date().toISOString(), format: 'pdf', outcome: 'ok',
        durationMs: result.durationMs, pages,
        warnings: [...(result.notices?.length ? ['渲染提示: ' + result.notices[0]] : []), ...sourceWarnings(markdownContent)],
      })
      if (result.notices[0] === '已取消导出' || result.notices[0] === '已取消保存') {
        showToast('ℹ️', result.notices[0])
      } else {
        showToast(
          '✅',
          `PDF 已直接保存（${pages} 页 · ${secs}s）`,
          result.notices.length > 0 ? result.notices.slice(0, 4) : ['与右侧分页预览 100% 一致，已直接下载到本地'],
        )
      }
    } catch (err) {
      lastExportRef.current = 'fail'
      console.error('PDF export failed:', err)
      const details = err instanceof Error ? err.message : String(err)
      const { recordExportEvent } = await import('./core/exportLog')
      recordExportEvent({
        ts: new Date().toISOString(), format: 'pdf', outcome: 'fail',
        durationMs: Date.now() - startedAt, error: details,
      })
      showToast('⚠️', `PDF 导出失败：${details}`, undefined, details)
    } finally {
      setBusy(false)
      setExportProgress(null)
    }
  }, [markdownContent, settings, showToast])

  /** 可选次级入口：调用浏览器原生矢量打印通道（适合需要文字可选中或直连打印机的场景） */
  const doExportPdfVector = useCallback(async () => {
    const previewEl = document.getElementById(previewId)
    const semanticHtml = semanticHtmlRef.current || previewEl?.innerHTML || ''
    if (!semanticHtml || !markdownContent.trim()) return
    setBusy(true)
    const startedAt = Date.now()
    setExportProgress({ pct: 15, label: '正在准备矢量打印文档…' })
    try {
      const name = buildExportFilename(markdownContent, settings.documentTitle)
      const { exportPdfViaVectorPrint } = await import('./core/pdf/printExport')
      const result = await exportPdfViaVectorPrint({
        semanticHtml,
        settings,
        filename: name,
        onProgress: (pct, label) => setExportProgress({ pct, label }),
      })
      lastExportRef.current = 'ok'
      const pages = result.pages
      if (result.method === 'web-print') {
        showToast(
          '🖨️',
          `已打开矢量打印保存（共 ${pages} 页）`,
          ['目标打印机选择「另存为 PDF」，点击保存即可获得可选中文字的矢量 PDF'],
        )
      } else if (result.notices[0] === '已取消保存') {
        showToast('ℹ️', '已取消 PDF 导出')
      } else {
        const secs = (result.durationMs / 1000).toFixed(1)
        showToast('✅', `PDF 导出成功（${pages} 页 · ${secs}s）`)
      }
    } catch (err) {
      lastExportRef.current = 'fail'
      console.error('Vector PDF print failed:', err)
      const details = err instanceof Error ? err.message : String(err)
      showToast('⚠️', `矢量打印失败：${details}`, undefined, details)
    } finally {
      setBusy(false)
      setExportProgress(null)
    }
  }, [markdownContent, settings, showToast])

  const handleExportPdfVector = useCallback(() => {
    const previewEl = document.getElementById(previewId)
    const semanticHtml = semanticHtmlRef.current || previewEl?.innerHTML || ''
    if (!semanticHtml || !markdownContent.trim()) {
      showToast('💡', '请先在左侧输入或粘贴内容')
      return
    }
    void doExportPdfVector()
  }, [markdownContent, doExportPdfVector, showToast])

  /**
   * 导出统一入口（配额执法点）：preflight 通过后、真正导出前向服务端申请票据。
   * 匿名免费次数用完（服务端或本地兜底）→ 弹注册引导；登录后不限次（system_configs 可改）。
   * 票据成功且已登录 → 异步保存云端历史（不阻塞导出）。
   */
  const runExportGated = useCallback(async (target: 'docx' | 'pdf') => {
    if (exportInFlightRef.current) return
    exportInFlightRef.current = true
    setBusy(true)
    try {
      if (!accountEnabled) {
        if (target === 'pdf') await doExportPdf()
        else await doExportDocx()
        return
      }
      const res = await requestExportTicket(target)
      // 徽标 / 复制拦截依赖的剩余次数视图随票据结果即时刷新（匿名）
      setQuotaRemaining(res.remaining ?? null)
      if (res.ok) {
        if (res.kind === 'user') {
          void saveCloudHistory({
            format: target,
            title: buildExportFilename(markdownContent, settings.documentTitle),
            contentMd: markdownContent,
            options: settings as unknown as Record<string, unknown>,
          })
        }
        if (target === 'pdf') await doExportPdf()
        else await doExportDocx()
        return
      }
      if (res.reason === 'QUOTA_EXCEEDED') {
        setAuthModal({ open: true, mode: 'register', banner: res.message, resume: target })
      } else if (res.reason === 'AUTH_REQUIRED') {
        setAuthModal({ open: true, mode: 'login', banner: '请先登录后继续导出', resume: target })
      } else {
        showToast('⚠️', res.message || '网络错误，请稍后重试')
      }
    } finally {
      exportInFlightRef.current = false
      setBusy(false)
    }
  }, [markdownContent, settings, doExportDocx, doExportPdf, showToast])

  const handleExport = useCallback((target: 'docx' | 'pdf') => {
    const previewEl = document.getElementById(previewId)
    const semanticHtml = semanticHtmlRef.current || previewEl?.innerHTML || ''
    if (!semanticHtml || !markdownContent.trim()) {
      showToast('💡', '请先在左侧输入或粘贴内容')
      return
    }
    const prepared = prepareDocumentContent(markdownContent).markdown
    const result = runPreflight(prepared, semanticHtml, target)
    lastPreflightRef.current = result
    if (result.issues.length > 0) {
      setPendingExport(target)
      setPreflight(result)
    } else {
      void runExportGated(target)
    }
  }, [markdownContent, runExportGated, showToast])

  const handleExportWord = useCallback(() => handleExport('docx'), [handleExport])
  const handleExportPdf = useCallback(() => handleExport('pdf'), [handleExport])

  const handleConfirmExport = useCallback(() => {
    const target = pendingExport
    setPreflight(null)
    setPendingExport(null)
    if (target) void runExportGated(target)
  }, [pendingExport, runExportGated])

  // ── Rich copy（粘贴进 Word 保留排版）──────────────────────────────────────
  const handleCopyRich = useCallback(async () => {
    // 空文档时预览渲染的是示例内容（DEFAULT_CONTENT），不拦截会把示例复制进剪贴板
    if (!markdownContent.trim()) {
      showToast('💡', '当前没有可复制的内容')
      return
    }
    const previewEl = document.getElementById(previewId)
    const semanticHtml = semanticHtmlRef.current || previewEl?.innerHTML || ''
    if (!semanticHtml) return
    // 复制与导出同属「把排版结果拿走」：匿名免费额度用完后同样引导注册
    if (accountEnabled && !authUser && quotaRemaining?.deviceLeft === 0) {
      setAuthModal({ open: true, mode: 'register', banner: '免费试用已结束，注册后可继续导出与复制。', resume: null })
      return
    }
    const plain = previewEl?.innerText || ''
    try {
      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
        const item = new ClipboardItem({
          'text/html': new Blob([semanticHtml], { type: 'text/html' }),
          'text/plain': new Blob([plain], { type: 'text/plain' }),
        })
        await navigator.clipboard.write([item])
      } else {
        await navigator.clipboard.writeText(plain)
      }
      showToast('📋', '已复制渲染内容，直接粘贴进 Word 可保留排版')
    } catch {
      try {
        await navigator.clipboard.writeText(plain)
        showToast('📋', '已复制纯文本内容')
      } catch {
        showToast('⚠️', '复制失败，请手动选择内容复制')
      }
    }
  }, [showToast, authUser, quotaRemaining, markdownContent])

  const handleRestoreHistory = useCallback((entry: HistoryEntry) => {
    applyIntakeContent(entry.content)
    setShowHistory(false)
    showToast('🕘', '已恢复历史文档')
  }, [applyIntakeContent, showToast])

  /** AI 对话链接导入：已有内容时以分隔线追加，避免覆盖用户正在编辑的内容 */
  const handleImportLinkApply = useCallback((markdown: string, messageCount: number) => {
    setMarkdownContent((prev) => {
      const combined = prev.trim() ? `${prev.trimEnd()}\n\n---\n\n${markdown}` : markdown
      const intake = prepareDocumentContent(combined)
      setIntakeNotice(intake.changed ? intake : null)
      return intake.markdown
    })
    setShowImportLink(false)
    setMobileTab('editor')
    showToast('🔗', `已导入 ${messageCount} 条对话消息，右侧已实时呈现最终排版`)
  }, [showToast])

  const templateLabel = getTemplateLabel(settings.template, customTemplates)

  // ── 状态条统计（轻量正则，不渲染 DOM）──────────────────────────────────────
  const docStats = useMemo(() => {
    const effective = latexLivePreview.active && latexLivePreview.converted
      ? latexLivePreview.converted
      : deferredContent
    return {
      chars: effective.replace(/\s+/g, '').length,
      math: countMath(effective),
      tables: countTables(effective),
      images: countImages(effective),
    }
  }, [deferredContent, latexLivePreview])

  /** 预计页数：优先使用分页引擎实测页数，流式模式下回退估算 */
  const [previewTick, setPreviewTick] = useState(0)
  const onPreviewRendered = useCallback((pageCount?: number) => {
    if (typeof pageCount === 'number' && pageCount > 0) setPreviewPageCount(pageCount)
    setPreviewTick(t => t + 1)
  }, [])
  const estPages = useMemo(() => {
    void previewTick
    if (!deferredContent.trim()) return null
    if (previewPageCount && previewPageCount > 0) return previewPageCount
    return Math.max(1, Math.ceil(deferredContent.replace(/\s+/g, '').length / 900))
  }, [deferredContent, previewPageCount, previewTick])

  /** 状态条点击：打开导出前 Preflight 报告（默认按 PDF 目标，检查项最全） */
  const handleOpenPreflight = useCallback(() => {
    const previewEl = document.getElementById(previewId)
    const semanticHtml = semanticHtmlRef.current || previewEl?.innerHTML || ''
    if (!semanticHtml || !markdownContent.trim()) {
      showToast('💡', '请先在左侧输入或粘贴内容')
      return
    }
    const prepared = prepareDocumentContent(markdownContent).markdown
    const result = runPreflight(prepared, semanticHtml, 'pdf')
    lastPreflightRef.current = result
    setPendingExport('pdf')
    setPreflight(result)
  }, [markdownContent, showToast])

  // E2E 测试钩子（仅测试环境使用）：让自动化脚本注入内容、读取语义/分页与打印 HTML
  useEffect(() => {
    const w = window as unknown as { __MARKDOC_TEST__?: unknown }
    w.__MARKDOC_TEST__ = {
      setContent: (md: string) => setMarkdownContent(md),
      setRawContent: (md: string) => {
        setMarkdownContent(md)
        setIntakeNotice(null)
      },
      getContent: () => markdownContent,
      getSemanticHtml: () => semanticHtmlRef.current,
      getPreviewPageCount: () => previewPageCount,
      setEditorCollapsed: (v: boolean) => setEditorCollapsed(v),
      getSettings: () => settings,
      setSettings: (s: DocSettings) => setSettings(s),
      ready: true,
    }
  }, [markdownContent, settings, previewPageCount])

  // ── 账号体系：登录态监听 + 剩余次数展示 ──────────────────────────────────
  useEffect(() => {
    if (!accountEnabled) return
    let cleanup: (() => void) | null = null
    void onAuthChange((u) => {
      setAuthUser(u)
      // 需求：历史记录仅登录后存在——退出登录 / 会话失效即清空本机历史
      if (!u) clearHistory()
      void refreshRemaining().then((r) => setQuotaRemaining(u ? null : r))
    }).then((un) => { cleanup = un })
    void refreshRemaining().then((r) => setQuotaRemaining(r))
    return () => cleanup?.()
  }, [])

  // 插件端注册引导跳转：markdocUrl?auth=register 直开注册弹窗
  useEffect(() => {
    const auth = new URLSearchParams(location.search).get('auth')
    if (!accountEnabled) {
      // 全站免费开放后不再有登录弹窗：老链接（?auth=register / login）落进来给一句实话
      if (auth === 'register' || auth === 'login') {
        showToast('✅', 'MarkDoc 已全面免费开放：无需注册登录，打开即可无限次使用')
      }
      return
    }
    if (auth === 'register' || auth === 'login') {
      setAuthModal({
        open: true,
        mode: auth,
        banner: auth === 'register' ? '注册并验证邮箱后，网站与插件的导出记录都会随账号保存。' : undefined,
        resume: null,
      })
    }
  }, [])

  const handleAuthed = useCallback((resume: 'docx' | 'pdf' | null) => {
    setQuotaRemaining(null)
    if (resume) void runExportGated(resume)
  }, [runExportGated])

  const handleSignOut = useCallback(() => {
    void signOut()
    setAuthUser(null)
    clearHistory() // 历史记录仅登录后存在：退出即清空本机历史
  }, [])

  // 工具栏徽标：未登录显示「登录 · 剩余 N 次」（需求 UI/UX §6），用完显示「注册后继续」
  const accountBadge = accountEnabled ? (
    authUser ? (
      <button
        onClick={() => setShowAccount(true)}
        className="max-w-[11rem] truncate px-2.5 py-1.5 text-xs rounded-md bg-emerald-50 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 transition-colors"
        title={`已登录：${authUser.email}（点击打开账号中心：修改密码 / 退出所有设备 / 数据导出 / 注销）`}
      >
        {authUser.email}
      </button>
    ) : quotaRemaining?.deviceLeft === 0 ? (
      <button
        onClick={() => setAuthModal({ open: true, mode: 'register', banner: '免费试用已结束，请注册后继续使用。', resume: null })}
        className="px-2.5 py-1.5 text-xs rounded-md bg-amber-50 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/60 transition-colors whitespace-nowrap"
        title="免费试用已结束，注册并验证邮箱后可继续使用"
      >
        注册后继续
      </button>
    ) : (
      <button
        onClick={() => setAuthModal({ open: true, mode: 'login', resume: null })}
        className="px-2.5 py-1.5 text-xs rounded-md bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors whitespace-nowrap"
        title="登录后历史记录随账号保存，任意设备可查看"
      >
        登录
        {quotaRemaining?.deviceLeft != null ? ` · 免费剩余 ${quotaRemaining.deviceLeft} 次` : ''}
      </button>
    )
  ) : undefined

  // AuthModal 与 Toast 提升为共享元素：落地页与编辑器两个分支都要渲染
  const authModalEl = (
    <AuthModal
      open={authModal.open}
      initialMode={authModal.mode}
      banner={authModal.banner}
      resumeTarget={authModal.resume}
      onClose={() => setAuthModal((m) => ({ ...m, open: false }))}
      onAuthed={handleAuthed}
    />
  )

  const toastEl = toast ? (
    <div
      key={toast.id}
      onClick={() => {
        if (toast.diagnostics && navigator.clipboard?.writeText) {
          void navigator.clipboard.writeText(toast.diagnostics).then(() => {
            setToast({ id: Date.now(), icon: '📋', message: '诊断信息已复制到剪贴板' })
          }).catch(() => setToast(null))
        } else {
          setToast(null)
        }
      }}
      className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[60] cursor-pointer bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-600 rounded-xl shadow-xl px-4 py-3 max-w-md animate-[toast-in_.2s_ease-out]"
    >
      <p className="text-sm font-medium text-gray-800 dark:text-gray-100">
        {toast.icon} {toast.message}
      </p>
      {toast.details && (
        <ul className="mt-1.5 space-y-0.5 text-xs text-gray-500 dark:text-gray-400">
          {toast.details.map((d, i) => (
            <li key={i}>· {d}</li>
          ))}
          {toast.details.length >= 4 && <li>…</li>}
        </ul>
      )}
      {toast.diagnostics && (
        <p className="mt-1 text-[11px] text-blue-500">点击复制诊断信息（详见浏览器控制台）</p>
      )}
    </div>
  ) : null

  // ── 落地页分支：功能介绍 + 立即体验；AuthModal 直接叠加在其上 ───────────
  if (!entered) {
    return (
      <>
        <Landing leaving={landingLeaving} onEnter={enterApp} onAuth={handleLandingAuth} />
        {authModalEl}
        {toastEl}
      </>
    )
  }

  return (
    <div className="h-screen flex flex-col bg-gray-50 dark:bg-gray-900 transition-colors app-fade-in">
      <Toolbar
        busy={busy}
        onExportWord={handleExportWord}
        onExportPdf={handleExportPdf}
        onCopyRich={() => void handleCopyRich()}
        onSmartFormat={() => setShowSmartFormat(true)}
        onDeepFix={() => setShowDeepFix(true)}
        onRepairFormat={handleRepairFormat}
        onOpenSettings={() => setShowSettings(true)}
        onOpenHistory={() => setShowHistory(true)}
        onImportLink={() => setShowImportLink(true)}
        onBatchExport={() => setShowBatchExport(true)}
        darkMode={darkMode}
        onToggleDarkMode={() => setDarkMode(v => !v)}
        scrollSyncEnabled={scrollSyncEnabled}
        onToggleScrollSync={() => setScrollSyncEnabled(v => !v)}
        templateId={settings.template}
        onTemplateChange={handleTemplateChange}
        desktop={capabilities.desktop}
        accountBadge={accountBadge}
      />

      {/* ── 移动端编辑/预览切换 ──────────────────────────────────────── */}
      <div className="md:hidden shrink-0 flex border-b border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800">
        {(['editor', 'preview'] as const).map((tab) => (
          <button
            key={tab}
            onClick={() => setMobileTab(tab)}
            className={`flex-1 py-2 text-sm font-medium transition-colors ${
              mobileTab === tab
                ? 'text-blue-600 dark:text-blue-400 border-b-2 border-blue-600 dark:border-blue-400'
                : 'text-gray-500 dark:text-gray-400'
            }`}
          >
            {tab === 'editor' ? '✏️ 编辑' : '👁 预览'}
          </button>
        ))}
      </div>

      {/* ── Modals ──────────────────────────────────────────────────── */}
      {authModalEl}
      {showDeepFix && (
        <DeepFixModal
          content={markdownContent}
          onApply={handleDeepFixApply}
          onApplyAndExport={handleDeepFixApplyAndExport}
          onClose={() => setShowDeepFix(false)}
        />
      )}

      {showSmartFormat && (
        <SmartFormatModal
          onApply={handleSmartFormatApply}
          onClose={() => setShowSmartFormat(false)}
        />
      )}

      {showSettings && (
        <DocumentSettingsModal
          settings={settings}
          customs={customTemplates}
          onChange={setSettings}
          onCustomsChange={setCustomTemplates}
          onClose={() => setShowSettings(false)}
          diagnosticsProvider={() => ({
            markdown: markdownContent,
            preflight: lastPreflightRef.current,
            lastExport: lastExportRef.current,
          })}
          onToast={(icon, message) => showToast(icon, message)}
        />
      )}

      {showHistory && (
        <HistoryModal
          authed={Boolean(authUser)}
          onRequireAuth={() => {
            setShowHistory(false)
            setAuthModal({ open: true, mode: 'login', banner: '登录后即可使用历史记录：自动保存、云端同步、任意设备可查看。', resume: null })
          }}
          onRestore={handleRestoreHistory}
          onClose={() => setShowHistory(false)}
        />
      )}

      {showImportLink && (
        <ImportLinkModal
          onApply={handleImportLinkApply}
          onClose={() => setShowImportLink(false)}
        />
      )}

      {showBatchExport && (
        <BatchExportModal
          settings={settings}
          templateLabel={templateLabel}
          onToast={showToast}
          onBlocked={(banner) => setAuthModal({ open: true, mode: 'register', banner, resume: null })}
          onClose={() => setShowBatchExport(false)}
        />
      )}

      {exportReport && (
        <ExportReportModal
          report={exportReport}
          onClose={() => setExportReport(null)}
        />
      )}

      {showAccount && authUser && (
        <AccountModal
          user={authUser}
          onToast={(icon, message) => showToast(icon, message)}
          onClose={() => setShowAccount(false)}
          onDeleted={() => {
            // 全设备登出 / 注销成功：清登录态并刷新（云端历史随之锁定）
            setShowAccount(false)
            void signOut()
            setAuthUser(null)
            clearHistory()
            showToast('✓', '已退出登录（所有设备）')
          }}
        />
      )}

      {preflight && (
        <PreExportModal
          result={preflight}
          target={pendingExport ?? 'docx'}
          onExport={handleConfirmExport}
          onClose={() => {
            setPreflight(null)
            setPendingExport(null)
          }}
        />
      )}

      {exportProgress && (
        <ExportProgressModal
          label={exportProgress.label}
          pct={exportProgress.pct}
          onCancel={() => {
            exportCancelRef.current = true
          }}
        />
      )}

      {/* ── Validation warnings ─────────────────────────────────────── */}
      {warnings.length > 0 && dismissedWarnings < warnings.length && (
        <div className="flex items-start gap-2 px-4 py-2 bg-yellow-50 dark:bg-yellow-900/20 border-b border-yellow-200 dark:border-yellow-800 text-sm">
          <span className="mt-0.5 shrink-0" title="警告">⚠️</span>
          <div className="flex-1 space-y-0.5">
            {warnings.slice(0, 3).map((w, i) => (
              <div key={i} className={`${w.type === 'error' ? 'text-red-700 dark:text-red-300 font-medium' : 'text-yellow-800 dark:text-yellow-200'}`}>
                {w.type === 'error' ? '🔴 ' : '🟡 '}第 {w.line} 行：{w.message}
              </div>
            ))}
            {warnings.length > 3 && (
              <div className="text-gray-500 dark:text-gray-400 text-xs">
                …还有 {warnings.length - 3} 个警告
              </div>
            )}
          </div>
          <button
            onClick={() => setDismissedWarnings(warnings.length)}
            className="shrink-0 text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 text-lg leading-none"
            aria-label="关闭警告"
            title="关闭"
          >
            ✕
          </button>
        </div>
      )}

      <div className="flex-1 flex flex-col md:flex-row overflow-hidden">
        {/* ── Editor（支持一键收起进入右侧专注预览模式）───────────────────── */}
        <div
          className={`${
            editorCollapsed
              ? 'hidden'
              : mobileTab === 'editor'
                ? 'flex'
                : 'hidden md:flex'
          } w-full md:w-1/2 h-full border-r border-gray-200 dark:border-gray-700 flex-col`}
        >
          <div className="shrink-0 px-3 py-2 bg-gray-100 dark:bg-gray-800 border-b border-gray-200 dark:border-gray-700 text-xs font-medium text-gray-600 dark:text-gray-400 flex items-center justify-between gap-2">
            <span>源码输入（支持 Markdown / LaTeX / AI 回答，拖入 .md / .tex 文件）</span>
            <span className="flex gap-1 shrink-0">
              <input
                ref={fileInputRef}
                type="file"
                accept=".md,.markdown,.txt,.tex,.latex"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  if (f) void handleImportFile(f)
                  e.target.value = ''
                }}
              />
              <button
                onClick={() => void handleOpenLocalFile()}
                className="px-2 py-0.5 rounded hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors"
                title={capabilities.openLocalFile ? '用系统文件选择器打开 .md / .tex / .txt 文件' : '导入 .md / .tex / .txt 文件'}
              >
                📂 导入
              </button>
              {capabilities.nativeSave && (
                <button
                  onClick={() => void handleSaveLocalFile()}
                  className="px-2 py-0.5 rounded hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors"
                  title="另存为本地 .md 文件（桌面版功能）"
                >
                  💾 保存
                </button>
              )}
              <button
                onClick={handleLoadExample}
                className="px-2 py-0.5 rounded hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors"
                title="载入示例内容"
              >
                💡 示例
              </button>
              <button
                onClick={() => editorRef.current?.insertSnippet('\n<!-- pagebreak -->\n')}
                className="px-2 py-0.5 rounded hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors"
                title="在光标处插入分页符，导出 Word / PDF 时会真正分页"
              >
                📄 分页符
              </button>
              <button
                onClick={handleClear}
                className="px-2 py-0.5 rounded hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors"
                title="清空编辑器"
              >
                ✕ 清空
              </button>
            </span>
          </div>

          {/* ── 首次使用空状态（输入后自然消失，不遮挡编辑区） ── */}
          {!markdownContent && (
            <div className="shrink-0 px-6 pt-8 pb-4 flex justify-center bg-gray-100 dark:bg-gray-800/50 border-b border-gray-200 dark:border-gray-700">
              <div className="text-center max-w-md pointer-events-auto">
                <p className="text-lg font-bold tracking-tight bg-gradient-to-r from-blue-600 to-indigo-600 dark:from-blue-400 dark:to-indigo-400 bg-clip-text text-transparent mb-1.5">
                  把 AI 回答一键变成排版好的 Word / PDF
                </p>
                <p className="text-xs text-gray-500 dark:text-gray-400 mb-4">
                  自动识别 Markdown、LaTeX 文档与 AI 脏文本，右侧直接呈现真实分页样式，一键导出 PDF
                </p>
                <div className="flex items-center justify-center gap-2 flex-wrap">
                  <button
                    onClick={() => void handleClipboardPaste()}
                    className="px-4 py-2 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white text-sm font-semibold rounded-md shadow-sm transition-all"
                  >
                    📋 从剪贴板粘贴
                  </button>
                  <button
                    onClick={() => fileInputRef.current?.click()}
                    className="px-4 py-2 text-sm font-medium rounded-md border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
                  >
                    📂 导入 .md / .tex
                  </button>
                  <button
                    onClick={handleLoadExample}
                    className="px-4 py-2 text-sm font-medium rounded-md border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
                  >
                    💡 查看示例
                  </button>
                </div>
                <p className="text-[11px] text-gray-400 dark:text-gray-500 mt-3.5">
                  免费使用 · 无需登录 · 历史自动存本地（最近 10 份）· 内容本地处理
                  {' · Word 公式可编辑 · PDF 所见即所得'}
                </p>
              </div>
            </div>
          )}

          <div className="flex-1 min-h-0">
            <EditorPanel
              ref={editorRef}
              value={markdownContent}
              placeholderText="在此粘贴 Markdown / LaTeX 源码或 AI 回答…"
              onChange={handleContentChange}
              onScrollContainerReady={setEditorScrollEl}
              onRepaired={handlePasteRepaired}
              onAutoFormatted={handleEditorAutoFormatted}
              onReplaceContent={handleEditorReplaceContent}
            />
          </div>

          {/* ── 文档状态条 ── */}
          {!!markdownContent && (
            <StatusBar
              stats={docStats}
              estPages={estPages}
              issueCount={warnings.length}
              onOpenPreflight={handleOpenPreflight}
            />
          )}
        </div>

        {/* ── Final Styled Preview（真实分页样式 + 一键导出 PDF + 专注模式）── */}
        <div
          className={`${
            editorCollapsed
              ? 'flex w-full'
              : mobileTab === 'preview'
                ? 'flex w-full md:w-1/2'
                : 'hidden md:flex w-full md:w-1/2'
          } h-full flex-col`}
        >
          <PreviewToolbar
            templateId={settings.template}
            onTemplateChange={handleTemplateChange}
            density={detectLayoutDensity(settings)}
            onDensityChange={handleDensityChange}
            pageCount={previewPageCount}
            a4Mode={a4Mode}
            onToggleA4Mode={() => setA4Mode((v) => !v)}
            editorCollapsed={editorCollapsed}
            onToggleEditorCollapsed={() => setEditorCollapsed((v) => !v)}
            zoom={previewZoom}
            onZoomChange={setPreviewZoom}
            busy={busy}
            onExportPdf={handleExportPdf}
            onExportPdfVector={handleExportPdfVector}
            onExportWord={handleExportWord}
            isLatexLivePreview={latexLivePreview.active}
          />

          {/* 自动格式识别与整理提示条（支持一键撤销还原原文 / 同步整理到源码） */}
          {intakeNotice && (
            <div
              data-testid="intake-notice"
              className="shrink-0 px-3 py-1.5 bg-indigo-50/90 dark:bg-indigo-950/60 border-b border-indigo-200/80 dark:border-indigo-800 text-xs text-indigo-800 dark:text-indigo-200 flex items-center justify-between gap-2 flex-wrap"
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="font-semibold shrink-0">✨ 已识别为「{intakeNotice.kindLabel}」并自动整理格式</span>
                {intakeNotice.changes.length > 0 && (
                  <span className="text-[11px] text-indigo-600/90 dark:text-indigo-300 truncate">
                    · {intakeNotice.changes[0]}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {intakeNotice.suggestedTemplate === 'academic' && settings.template !== 'academic' && (
                  <button
                    type="button"
                    onClick={() => handleTemplateChange('academic')}
                    className="px-2 py-0.5 rounded bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-medium transition-colors"
                  >
                    切换学术模板
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setMarkdownContent(intakeNotice.original)
                    setIntakeNotice(null)
                    showToast('↩️', '已还原为原始输入文本')
                  }}
                  className="px-2 py-0.5 rounded border border-indigo-300 dark:border-indigo-700 hover:bg-indigo-100 dark:hover:bg-indigo-900 text-[11px] transition-colors"
                >
                  撤销还原
                </button>
                <button
                  type="button"
                  onClick={() => setIntakeNotice(null)}
                  className="text-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-200 px-1"
                  aria-label="关闭整理提示"
                >
                  ✕
                </button>
              </div>
            </div>
          )}

          {!intakeNotice && latexLivePreview.active && (
            <div
              data-testid="latex-live-notice"
              className="shrink-0 px-3 py-1.5 bg-emerald-50/90 dark:bg-emerald-950/60 border-b border-emerald-200/80 dark:border-emerald-800 text-xs text-emerald-800 dark:text-emerald-200 flex items-center justify-between gap-2 flex-wrap"
            >
              <span>✨ 检测到左侧为 LaTeX 源码，预览区已自动按最终样式排版渲染</span>
              <button
                type="button"
                onClick={() => {
                  setMarkdownContent(latexLivePreview.converted)
                  setLatexLivePreview({ active: false, converted: '' })
                  showToast('✨', '已将整理后的结构化 Markdown 同步到左侧编辑区')
                }}
                className="px-2 py-0.5 rounded border border-emerald-300 dark:border-emerald-700 hover:bg-emerald-100 dark:hover:bg-emerald-900 text-[11px] font-medium transition-colors"
              >
                同步整理到左侧
              </button>
            </div>
          )}

          <div className="flex-1 min-h-0 relative">
            {!markdownContent && (
              <div className="absolute top-4 right-4 text-xs font-semibold px-2 py-1 bg-green-100 text-green-700 rounded-md z-10 opacity-70 pointer-events-none">
                示例预览模式
              </div>
            )}
            <PreviewPanel
              content={deferredContent || DEFAULT_CONTENT}
              previewId={previewId}
              settings={settings}
              a4Mode={a4Mode}
              zoom={editorCollapsed ? previewZoom : 1}
              onScrollContainerReady={setPreviewScrollEl}
              onRendered={onPreviewRendered}
              onContentRendered={handleContentRendered}
              onLatexLivePreview={handleLatexLivePreview}
            />
          </div>
        </div>
      </div>

      {/* ── Toast ─────────────────────────────────────────────────────── */}
      {toastEl}
    </div>
  )
}
