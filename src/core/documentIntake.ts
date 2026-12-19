/**
 * 智能格式识别与结构整理入口（Intake Pipeline）
 *
 * 目标：无论用户粘贴或导入的是 Markdown、完整/片段 LaTeX、AI 对话复制的破损混排稿
 * 还是 PDF 提取的纯文本，系统都能自动识别格式并整理出规范的结构化 Markdown，
 * 让右侧预览区、Word 导出、PDF 打印导出三端始终以最终排版样式呈现。
 *
 * 两条使用路径：
 *   1. prepareDocumentContent(raw, { filename })：粘贴/导入文件时调用，
 *      返回整理后的文本 + 识别类型 + 整理摘要 + 是否建议学术模板（支持一键撤销）；
 *   2. prepareForPreview(raw)：实时预览渲染前调用（非破坏性），
 *      确保即使用户直接键入原始 LaTeX 源码，右侧预览区也不会裸露原始命令。
 */

import { detectLatexContent, latexToMarkdown } from './latexParser'
import { repairAiMarkdown } from './repair'
import { fixAiWordContent } from './aiWordFix'
import { smartFormatText } from './formatter'
import type { TemplateId } from './templates'

export type DocumentKind = 'latex-doc' | 'latex-fragment' | 'markdown' | 'dirty-text' | 'plain'

export interface IntakeOptions {
  filename?: string
}

export interface IntakeResult {
  /** 整理后的结构化 Markdown */
  markdown: string
  /** 原始输入（供撤销还原） */
  original: string
  detectedKind: DocumentKind
  /** 给用户看的简短中文标签（如 "LaTeX 论文"、"Markdown"、"AI 粘贴文本"） */
  kindLabel: string
  /** 整理项摘要（最多展示前 4 条） */
  changes: string[]
  /** 是否相对原文产生了实质整理 */
  changed: boolean
  /** 检测到典型学术论文特征时建议切换学术模板 */
  suggestedTemplate?: TemplateId
}

const KIND_LABELS: Record<DocumentKind, string> = {
  'latex-doc': 'LaTeX 文档',
  'latex-fragment': 'LaTeX 片段',
  markdown: 'Markdown',
  'dirty-text': '未排版文本',
  plain: '纯文本',
}

/** 检测是否存在明显的 Markdown 语法标记 */
function hasMarkdownSignals(text: string): boolean {
  let hits = 0
  if (/^#{1,6}\s+\S/m.test(text)) hits += 2
  if (/^```[A-Za-z0-9_-]*$/m.test(text) || /^~~~/m.test(text)) hits += 2
  if (/^\|.+\|\s*$/m.test(text) && /^\|[\s:|-]+\|\s*$/m.test(text)) hits += 2
  if (/\*\*[^*\n]{1,200}\*\*/.test(text)) hits += 1
  if (/^[-*+]\s+\S/m.test(text) || /^\d+\.\s+\S/m.test(text)) hits += 1
  if (/^>\s+\S/m.test(text)) hits += 1
  if (/!?\[[^\]]+\]\([^)]+\)/.test(text)) hits += 1
  return hits >= 2
}

/** 检测是否存在典型「未排版 / PDF 复制 / AI 粘贴脏文本」特征 */
function hasDirtyTextSignals(text: string): boolean {
  let score = 0
  // PDF 页码标记或重复页眉/页脚
  if (/^\s*(?:第\s*\d+\s*页|[-–—]\s*\d+\s*[-–—]|page\s*\d+\s*(?:\/|of)\s*\d+)\s*$/im.test(text)) score += 2
  // Word 线性公式或裸 \begin{cases}
  if (/∑_\(|∫_\(|[∑∫∏]_[^$]*▒/.test(text) || /(?<!\$\$\s*)\\begin\{cases\}/.test(text)) score += 2
  // ASCII 框线表格
  if (/^\s*\+[-=]{3,}\+/m.test(text)) score += 2
  // 中文/章节关键词独占一行但没写 #
  if (/^\s*(?:第[一二三四五六七八九十0-9]+[章节篇]|[一二三四五六七八九十]+、\s*\S|\d+\.\d+\s+\S|摘\s*要|参考文献|Abstract)\s*$/m.test(text)) score += 2
  // 多处硬断行（相邻两行非空中文/字母，且没有列表/标题/表格前缀）
  const lines = text.split('\n')
  let hardBreaks = 0
  for (let i = 0; i + 1 < lines.length; i++) {
    const a = lines[i].trim()
    const b = lines[i + 1].trim()
    if (
      a.length >= 20 &&
      b.length >= 10 &&
      !/^[#>|`*\-+\d]|^\|/.test(a) &&
      !/^[#>|`*\-+]|^\d+\./.test(b) &&
      !/[。！？.!?:：]$/.test(a)
    ) {
      hardBreaks++
    }
  }
  if (hardBreaks >= 3) score += 2
  // 零宽字符 / 软连字符 / 全角字母数字
  if (/[\u200B\u200C\u200D\uFEFF\u00AD]/.test(text) || /[Ａ-Ｚａ-ｚ０-９]/.test(text)) score += 1
  return score >= 3
}

/** 检测是否存在需要触发 AI 修复的具体异常（避免对干净 Markdown 误操作） */
function hasAiWordArtifacts(text: string): boolean {
  return (
    /\\\(|\\\[/.test(text) ||
    /[∑∫∏]_[^$]*▒/.test(text) ||
    /(?<!\$\$\s*)\\begin\{cases\}/.test(text) ||
    /[\u200B\u200C\u200D\uFEFF\u00AD\u00A0]/.test(text) ||
    /[Ａ-Ｚａ-ｚ０-９]/.test(text)
  )
}

/** 综合判定文档格式类型 */
export function detectDocumentKind(raw: string, filename?: string): DocumentKind {
  const trimmed = raw.trim()
  if (!trimmed) return 'plain'

  const latex = detectLatexContent(trimmed, filename)
  if (latex.match) {
    return latex.isFullDoc ? 'latex-doc' : 'latex-fragment'
  }

  if (hasMarkdownSignals(trimmed)) {
    return 'markdown'
  }

  if (hasDirtyTextSignals(trimmed)) {
    return 'dirty-text'
  }

  return 'plain'
}

/**
 * 完整智能识别与结构整理（用于粘贴、文件导入、链接导入、一键整理）。
 * 保证对已规范的 Markdown 零破坏；对 LaTeX / 破损混排 / 纯文本自动还原结构。
 */
export function prepareDocumentContent(raw: string, options: IntakeOptions = {}): IntakeResult {
  if (!raw || !raw.trim()) {
    return {
      markdown: raw,
      original: raw,
      detectedKind: 'plain',
      kindLabel: KIND_LABELS.plain,
      changes: [],
      changed: false,
    }
  }

  const detectedKind = detectDocumentKind(raw, options.filename)
  const changes: string[] = []
  let current = raw
  let suggestedTemplate: TemplateId | undefined

  // 1. LaTeX 文档 / 片段 → 结构化 Markdown
  if (detectedKind === 'latex-doc' || detectedKind === 'latex-fragment') {
    const res = latexToMarkdown(current)
    if (res.markdown.trim()) {
      current = res.markdown
      const parts: string[] = []
      if (res.stats.sections > 0) parts.push(`${res.stats.sections} 个章节`)
      if (res.stats.equations > 0) parts.push(`${res.stats.equations} 处公式`)
      if (res.stats.tables > 0) parts.push(`${res.stats.tables} 张表格`)
      if (res.stats.lists > 0) parts.push(`${res.stats.lists} 组列表`)
      if (res.stats.citations > 0) parts.push(`${res.stats.citations} 处引用`)
      if (res.stats.macrosExpanded > 0) parts.push(`${res.stats.macrosExpanded} 次宏展开`)
      if (res.stats.footnotes > 0) parts.push(`${res.stats.footnotes} 条脚注`)
      changes.push(parts.length > 0 ? `已解析 LaTeX 结构（${parts.join('、')}）` : '已解析 LaTeX 结构')
      if (res.suggestedAcademic) {
        suggestedTemplate = 'academic'
      }
    }
  }

  // 2. AI 内容断层修复（仅在存在具体污染特征或 LaTeX 转换后可能残留 \( \) 时执行）
  if (detectedKind === 'latex-doc' || detectedKind === 'latex-fragment' || hasAiWordArtifacts(current)) {
    const aiRes = fixAiWordContent(current)
    if (aiRes.fixed !== current && aiRes.fixes.length > 0) {
      current = aiRes.fixed
      changes.push(...aiRes.fixes.map((f) => `${f.label}（${f.count} 处）`))
    }
  }

  // 3. 未排版纯文本 / PDF 复制稿 → 智能排版引擎结构化（断行缝合、标题推断、表格还原）
  if (detectedKind === 'dirty-text') {
    const formatted = smartFormatText(current)
    if (formatted !== current && formatted.trim()) {
      current = formatted
      changes.push('已自动整理断行、标题层级与列表表格结构')
    }
  }

  // 4. 通用 Markdown 安全修复（未闭合围栏/公式/粗体、表格缺列、标题 # 缺空格）
  const rep = repairAiMarkdown(current)
  if (rep.fixed !== current && rep.fixes.length > 0) {
    current = rep.fixed
    changes.push(`修复 ${rep.fixes.length} 处 Markdown 破损语法`)
  }

  const changed = current !== raw
  return {
    markdown: current,
    original: raw,
    detectedKind,
    kindLabel: KIND_LABELS[detectedKind],
    changes: changes.slice(0, 5),
    changed,
    suggestedTemplate,
  }
}

/**
 * 预览渲染前的轻量智能整理（非破坏性，不回写编辑器）：
 * 当左侧编辑器内直接键入或保留了原始 LaTeX 源码时，右侧预览区依然直接呈现
 * 整理好的最终排版样式，而不会把 \section{...} 原样暴露给用户。
 */
export function prepareForPreview(raw: string): { content: string; detectedKind: DocumentKind; autoConvertedLatex: boolean } {
  if (!raw || !raw.trim()) {
    return { content: raw, detectedKind: 'plain', autoConvertedLatex: false }
  }
  const kind = detectDocumentKind(raw)
  if (kind === 'latex-doc' || kind === 'latex-fragment') {
    const converted = latexToMarkdown(raw).markdown
    const repaired = repairAiMarkdown(converted).fixed
    return {
      content: repaired || raw,
      detectedKind: kind,
      autoConvertedLatex: repaired !== raw,
    }
  }
  return { content: raw, detectedKind: kind, autoConvertedLatex: false }
}
