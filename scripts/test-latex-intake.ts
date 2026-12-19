/**
 * 智能格式识别、LaTeX 文档/片段解析与围栏保护单元测试
 *
 * 运行：npx tsx scripts/test-latex-intake.ts
 */
import { JSDOM } from 'jsdom'
import { detectLatexContent, latexToMarkdown } from '../src/core/latexParser'
import { detectDocumentKind, prepareDocumentContent, prepareForPreview } from '../src/core/documentIntake'
import { smartFormatText } from '../src/core/formatter'

// markdownToSafeHtml 依赖 DOMPurify，需先挂载 JSDOM window
const dom = new JSDOM('<!doctype html><html><body></body></html>')
Object.assign(globalThis, { window: dom.window, document: dom.window.document })

const { markdownToSafeHtml } = await import('../src/core/markdown')

let pass = 0
let fail = 0

function check(name: string, cond: boolean, detail = '') {
  if (cond) {
    console.log(`  ✓ ${name}`)
    pass++
  } else {
    console.log(`  ✗ ${name}${detail ? ` —— ${detail}` : ''}`)
    fail++
  }
}

// ── 1. 完整学术论文 LaTeX 转换 ───────────────────────────────────────────────
console.log('1. 完整学术论文 LaTeX 转换')
{
  const tex = String.raw`
\documentclass[12pt,a4paper]{ctexart}
\usepackage{amsmath,amssymb,booktabs}
\newcommand{\R}{\mathbb{R}}
\newcommand{\norm}[1]{\left\| #1 \right\|}
% 这是一条导言区注释，不应出现在正文
\title{基于注意力机制的\textbf{高效文档排版}研究}
\author{张三 \and 李四}
\date{2026年12月}

\begin{document}
\maketitle

\begin{abstract}
本文提出了一种面向 Markdown 与 LaTeX 混合排版的智能引擎\footnote{本项目受开放科研基金资助。}，在 $\R^n$ 空间中验证了 $\norm{x}_2$ 的收敛性。
\keywords{智能排版, LaTeX 解析, 矢量 PDF}
\end{abstract}

\section{引言} \label{sec:intro}
如第 \ref{sec:intro} 节所述，现有方案在跨页表格与公式对齐上仍有不足，性能提升达 50\% 且误差低于 \$0.01。

\subsection{主要贡献}
\begin{itemize}
  \item \textbf{自动识别}：支持 Markdown 与 \texttt{LaTeX} 源码；
  \item \textit{真实分页}：支持 \href{https://example.com}{在线预览} 与一键导出。
\end{itemize}

\section{实验结果}
\begin{table}[htbp]
  \centering
  \caption{不同导出引擎指标对比}
  \begin{tabular}{lcc}
    \toprule
    引擎 & 保真度 & \multicolumn{2}{c}{可搜索矢量} \\
    \midrule
    新打印管线 & 100\% & 是 & 支持 \\
    旧手绘引擎 & 72\% & 部分 & 缓慢 \\
    \bottomrule
  \end{tabular}
\end{table}

核心损失函数如式 \eqref{eq:loss} 所示：
\begin{equation}\label{eq:loss}
  \mathcal{L}(\theta) = \frac{1}{N} \sum_{i=1}^{N} \ell(f_\theta(x_i), y_i)
\end{equation}

\begin{align}
  f(x) &= \begin{cases} x^2, & x \ge 0 \\ -x, & x < 0 \end{cases} \nonumber \\
  g(x) &= \int_0^x f(t)\,dt \label{eq:g}
\end{align}

\begin{theorem}[收敛性]
对任意初始参数 $\theta_0 \in \R$，迭代序列单调递减。
\end{theorem}
\begin{proof}
由式 \eqref{eq:g} 直接可得。
\end{proof}

\begin{lstlisting}[language=Python]
def hello(x):
    # 保留代码中的 $x$ 和 % 注释
    return x * 2
\end{lstlisting}

\begin{thebibliography}{9}
\bibitem{vaswani2017} Vaswani A, et al. Attention is all you need. NeurIPS, 2017.
\bibitem{knuth1984} Knuth D E. The TeXbook. Addison-Wesley, 1984.
\end{thebibliography}

\end{document}
`
  const det = detectLatexContent(tex, 'paper.tex')
  check('识别为完整 LaTeX 文档', det.match && det.isFullDoc, JSON.stringify(det))

  const res = latexToMarkdown(tex)
  check('生成学术论文一级标题', res.markdown.includes('# 基于注意力机制的**高效文档排版**研究'), res.markdown)
  check('生成作者与日期副标题', res.markdown.includes('*张三 · 李四 · 2026年12月*'), res.markdown)
  check('建议切换学术模板', res.suggestedAcademic)
  check('导言区注释与 \\usepackage 已剥离', !res.markdown.includes('\\usepackage') && !res.markdown.includes('导言区注释'))
  check('自定义宏 \\R 与 \\norm 正确展开', res.markdown.includes('$\\mathbb{R}^n$') && res.markdown.includes('$\\left\\| x \\right\\|_2$'), res.markdown)
  check('摘要与关键词正确转换', res.markdown.includes('**摘要：**') && res.markdown.includes('**关键词：**'))
  check('脚注提取并保留编号与正文', res.markdown.includes('<sup>[1]</sup>') && res.markdown.includes('本项目受开放科研基金资助'))
  check('章节在标题存在时从 ## 起步（适配 tpl-academic）', res.markdown.includes('## 引言') && res.markdown.includes('### 主要贡献'))
  check('\\ref 节号解析正确', res.markdown.includes('如第 1 节所述'), res.markdown)
  check('转义 \\% 与 \\$ 还原正确', res.markdown.includes('50%') && res.markdown.includes('\\$0.01'))
  check('嵌套行内命令与链接正确转换', res.markdown.includes('**自动识别**') && res.markdown.includes('`LaTeX`') && res.markdown.includes('[在线预览](https://example.com)'))
  check('booktabs 表格与表题转换正确', res.markdown.includes('*表：不同导出引擎指标对比*') && res.markdown.includes('| 引擎 | 保真度 | 可搜索矢量 |  |'), res.markdown)
  check('equation 与 align 环境保留为块级公式', (res.markdown.match(/\$\$/g) || []).length >= 4 && res.markdown.includes('\\begin{aligned}'))
  check('定理与证明环境格式化正确', res.markdown.includes('> **定理（收敛性）：**') && res.markdown.includes('> **证明**'), res.markdown)
  check('lstlisting 转为带语言围栏代码块且内部原样保留', res.markdown.includes('```Python\ndef hello(x):') && res.markdown.includes('# 保留代码中的 $x$'))
  check('参考文献与 \\cite 编号还原', res.markdown.includes('## 参考文献') && res.markdown.includes('[1] Vaswani A'))
  check('无未清理的 \\section / \\begin / \\end 残留', !/\\(?:section|subsection|begin\{document\}|end\{document\}|maketitle|documentclass)/.test(res.markdown), res.markdown)
}

// ── 2. AI 生成的 LaTeX 片段（无 \documentclass）──────────────────────────────
console.log('2. AI 生成 LaTeX 作业/报告片段')
{
  const frag = String.raw`
\section*{习题 3 解答}
\begin{enumerate}
  \item 求极限：
  \[
    \lim_{n \to \infty} \left(1 + \frac{1}{n}\right)^n = e
  \]
  \item 证明矩阵 $A = \begin{pmatrix} 1 & 2 \\ 0 & 1 \end{pmatrix}$ 可逆。
\end{enumerate}
`
  const det = detectLatexContent(frag)
  check('无 documentclass 也能识别为 LaTeX 片段', det.match && !det.isFullDoc, JSON.stringify(det))
  const converted = latexToMarkdown(frag).markdown
  check('无标题时 section 转为一级标题 #', converted.includes('# 习题 3 解答'), converted)
  check('有序列表与公式保留完整', converted.includes('1. 求极限：') && converted.includes('$$') && converted.includes('2. 证明矩阵'))
}

// ── 3. 标准 Markdown（含公式）零误伤 ─────────────────────────────────────────
console.log('3. 标准 Markdown 零误伤')
{
  const md = `# 周报总结

本周完成了以下工作：

1. 优化公式渲染 $E = mc^2$
2. 修复表格导出

| 项目 | 状态 |
| --- | --- |
| 解析 | 完成 |
`
  check('不会把带公式的 Markdown 误判为 LaTeX', !detectLatexContent(md).match)
  check('detectDocumentKind 返回 markdown', detectDocumentKind(md) === 'markdown')
  const intake = prepareDocumentContent(md)
  check('规范 Markdown 保持原样零改动', !intake.changed && intake.markdown === md)
}

// ── 4. 脏文本 / PDF 复制稿自动整理 ───────────────────────────────────────────
console.log('4. 未排版文本与 AI 脏稿自动整理')
{
  const dirty = [
    '第 1 页',
    '摘要',
    '本文探讨了人工智能在现代文档排版中的核心作用，并分析',
    '了多页分栏、跨页表格和公式对齐三个关键难点。',
    '一、核心公式',
    '行内线性公式：∑_(i=1)^n▒x_i',
    '+-------+------+',
    '| 名称    | 得分 |',
    '+-------+------+',
    '| 排版    | 99   |',
    '+-------+------+',
  ].join('\n')

  const kind = detectDocumentKind(dirty)
  check('识别为 dirty-text', kind === 'dirty-text', kind)
  const intake = prepareDocumentContent(dirty)
  check('自动整理产生了结构化输出', intake.changed && (intake.markdown.includes('#') || intake.markdown.includes('##')), intake.markdown)
  check('Word 线性公式转为 LaTeX', /\\sum_\{i=1\}\^n\s*x_i/.test(intake.markdown), intake.markdown)
  check('页码噪点已剔除', !intake.markdown.includes('第 1 页'), intake.markdown)
}

// ── 5. prepareForPreview 实时预览自动识别 LaTeX ───────────────────────────────
console.log('5. prepareForPreview 实时 LaTeX 预览')
{
  const rawTex = '\\section{实验分析}\n结果满足 \\textbf{显著提升}：$p < 0.01$。'
  const pv = prepareForPreview(rawTex)
  check('预览自动识别 LaTeX 并转换', pv.autoConvertedLatex && pv.content.includes('# 实验分析') && pv.content.includes('**显著提升**'), pv.content)
}

// ── 6. formatter.ts 与 markdown.ts 围栏状态机一致性 ─────────────────────────
console.log('6. 围栏保护与并发安全')
{
  const tildeMd = [
    '~~~python',
    '第 1 页',
    '',
    '',
    'x = 1',
    '~~~',
    '',
    '正文段落。',
  ].join('\n')
  const formatted = smartFormatText(tildeMd)
  check('formatter.ts 保护 ~~~ 围栏内页码与空行不被篡改', formatted.includes('第 1 页') && formatted.includes('x = 1'), formatted)

  const fencedMath = [
    '```latex',
    '$E = mc^2$',
    '\\*\\*不是加粗\\*\\*',
    '```',
    '',
    '正文公式 $a^2 + b^2 = c^2$。',
  ].join('\n')
  const html = markdownToSafeHtml(fencedMath)
  check('markdown.ts 代码围栏内 $ 不被提取为 KaTeX 占位', html.includes('$E = mc^2$') && !html.includes('data-formula="E'), html)
  check('markdown.ts 代码围栏外公式正常提取', html.includes('data-formula="a%5E2%20%2B%20b%5E2%20%3D%20c%5E2"'), html)
  check('markdown.ts 代码围栏内 \\*\\* 不被反转义', html.includes('\\*\\*不是加粗\\*\\*'), html)

  // 并发/连续调用 markdownToSafeHtml 不串扰
  const h1 = markdownToSafeHtml('公式一：$x_1$')
  const h2 = markdownToSafeHtml('公式二：$y_2$')
  check('连续调用 markdownToSafeHtml 互不串扰', h1.includes('x_1') && h2.includes('y_2'))
}

console.log(`\n结果：${pass} 通过，${fail} 失败`)
if (fail > 0) process.exit(1)
