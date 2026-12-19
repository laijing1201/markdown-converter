/**
 * 新版「智能格式整理 + 真实分页预览 + 原生打印导出 PDF」端到端与视觉验证脚本
 *
 * 验证内容：
 *   1. 原始 LaTeX 学术论文直接注入 → 右侧预览自动识别并渲染最终样式（绝不暴露 \section 等源码）
 *   2. 真实 A4 分页纸张（含跨页表格表头重复、页眉页脚、页码、公式与列表）
 *   3. 一键「专注预览」收起左侧编辑区 + 恢复双栏
 *   4. 点击预览区「导出 PDF」按钮 → 校验隐藏打印 iframe 完整结构 + 真实 Chromium page.pdf() 产物：
 *      页数与预览一致、文字可选中提取、跨页表头重复、渲染为 PNG 供视觉核验
 *   5. 分页预览开启状态下导出 Word（.docx）→ 校验原生 OMML 公式、表格完整且无预览页眉/重复表头污染
 *
 * 运行：npm run build && node scripts/test-print-pdf-e2e.mjs
 */

import puppeteer from 'puppeteer-core'
import { createServer } from 'node:http'
import {
  readFileSync, writeFileSync, existsSync, readdirSync, statSync, mkdirSync, rmSync,
} from 'node:fs'
import { join, resolve, dirname, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import JSZip from 'jszip'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DIST = join(ROOT, 'dist')
const OUT = join(ROOT, 'tests/pdf/out/print-verify')
const PORT = 4463
const PAGE_URL = `http://127.0.0.1:${PORT}/`

if (!existsSync(join(DIST, 'index.html'))) {
  console.error('❌ 缺少 dist/，请先运行 npm run build')
  process.exit(1)
}
mkdirSync(OUT, { recursive: true })
for (const f of readdirSync(OUT)) rmSync(join(OUT, f), { force: true })

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.wasm': 'application/wasm', '.json': 'application/json', '.ico': 'image/x-icon',
}

const failedRequests = []
const server = createServer((req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`)
  let urlPath = decodeURIComponent(url.pathname)
  if (urlPath === '/' || urlPath.endsWith('/')) urlPath += 'index.html'
  const filePath = join(DIST, urlPath)
  if (!filePath.startsWith(DIST) || !existsSync(filePath) || statSync(filePath).isDirectory()) {
    failedRequests.push(urlPath)
    res.writeHead(404)
    res.end('404')
    return
  }
  res.writeHead(200, { 'Content-Type': MIME[extname(filePath).toLowerCase()] ?? 'application/octet-stream' })
  res.end(readFileSync(filePath))
})
await new Promise((r) => server.listen(PORT, '127.0.0.1', r))

function findBrowser() {
  const cftDir = join(ROOT, 'tests/ext/browsers')
  if (existsSync(cftDir)) {
    const stack = [cftDir]
    while (stack.length) {
      const dir = stack.pop()
      for (const name of readdirSync(dir)) {
        const full = join(dir, name)
        if (name === 'chrome.exe' && statSync(full).isFile()) return full
        if (statSync(full).isDirectory()) stack.push(full)
      }
    }
  }
  for (const p of [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
  ]) if (existsSync(p)) return p
  return null
}

const browserPath = findBrowser()
if (!browserPath) {
  console.error('❌ 未找到可用 Chromium/Edge 浏览器')
  server.close()
  process.exit(1)
}
console.log(`浏览器：${browserPath}`)

const LATEX_PAPER = String.raw`
\documentclass[12pt,a4paper]{ctexart}
\usepackage{amsmath,amssymb,booktabs}
\newcommand{\R}{\mathbb{R}}
\title{基于原生渲染引擎的智能学术文档排版系统}
\author{张明 \and 李华}
\date{2026年12月}

\begin{document}
\maketitle

\begin{abstract}
针对传统手绘坐标 PDF 引擎排版失真、字体受限与 LaTeX 源码难以直接可视化导出的问题，本文提出一种自动识别文档结构并结合浏览器原生矢量打印引擎的排版方案。实验表明，该方案在公式清晰度、跨页表格还原与所见即所得一致性上均达到 100\% 保真。
\keywords{智能排版, LaTeX 识别, 分页预览, 矢量 PDF}
\end{abstract}

\section{引言} \label{sec:intro}
如第 \ref{sec:intro} 节所述，现代科研写作大量混合使用 Markdown 与 LaTeX 源码，行内公式 $\theta \in \R^d$ 与块级推导需要保持高清晰度矢量渲染。更多细节可参考 \href{https://example.com/spec}{排版规范白皮书}。

\subsection{核心贡献}
\begin{itemize}
  \item \textbf{自动格式识别}：自动区分标准 Markdown、完整 LaTeX 论文、AI 数学片段与未排版文本；
  \item \textit{真实分页预览}：右侧预览区直接呈现带页眉、页脚与页码的最终分页纸张效果；
  \item \texttt{一键导出}：预览区直接提供导出 PDF 按钮，无需通过浏览器右键打印导出。
\end{itemize}

\section{方法与实验对比}
优化目标函数定义为：
\begin{equation}\label{eq:obj}
  \mathcal{L}(\theta) = \frac{1}{N} \sum_{i=1}^{N} \left( y_i - f_\theta(x_i) \right)^2 + \lambda \|\theta\|_2^2
\end{equation}
其梯度更新步长满足 $\eta_t = \eta_0 / \sqrt{t}$：
\begin{align}
  \theta_{t+1} &= \theta_t - \eta_t \nabla \mathcal{L}(\theta_t) \\
  \|\theta_{t+1} - \theta^*\|_2 &\le \rho \|\theta_t - \theta^*\|_2
\end{align}

\begin{table}[htbp]
  \centering
  \caption{30 组评测样本跨页对比表}
  \begin{tabular}{clcc}
    \toprule
    编号 & 测试文档名称 & 排版保真度 & 导出耗时 (s) \\
    \midrule
${Array.from({ length: 24 }, (_, i) => `    S-${String(i + 1).padStart(2, '0')} & 学术论文与数学报告样本 ${i + 1} & 100\\% & ${(0.18 + (i % 5) * 0.03).toFixed(2)} \\\\`).join('\n')}
    \bottomrule
  \end{tabular}
\end{table}

\section{结论与参考文献}
实验验证了系统在多页长表格、数学公式与中文排版场景下的稳定性 \cite{knuth1984}。

\begin{thebibliography}{9}
\bibitem{knuth1984} Knuth D E. The TeXbook. Addison-Wesley, 1984.
\end{thebibliography}

\end{document}
`

const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail })
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`)
}

const browser = await puppeteer.launch({
  executablePath: browserPath,
  headless: 'new',
  args: ['--no-first-run', '--disable-gpu'],
})

try {
  const page = await browser.newPage()
  await page.setViewport({ width: 1440, height: 960, deviceScaleFactor: 1.5 })
  const consoleErrors = []
  page.on('console', (m) => {
    if (m.type() === 'error') {
      consoleErrors.push(m.text())
      console.error('[BROWSER ERROR]', m.text())
    }
  })
  page.on('pageerror', (e) => {
    consoleErrors.push(`pageerror: ${e.message}`)
    console.error('[PAGE ERROR]', e.message)
  })

  const cdp = await page.createCDPSession()
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: OUT, eventsEnabled: true })

  await page.goto(PAGE_URL, { waitUntil: 'networkidle2' })
  check('应用首屏正常挂载', await page.evaluate(() => Boolean(document.getElementById('preview-container') && window.__MARKDOC_TEST__?.ready)))
  check('生产构建无资源 404', failedRequests.length === 0, failedRequests.join(', '))

  // ── 1. 注入完整 LaTeX 学术论文（不手动点任何按钮，直接验证实时识别与分页预览） ──
  await page.evaluate((tex) => {
    const s = window.__MARKDOC_TEST__.getSettings()
    window.__MARKDOC_TEST__.setSettings({
      ...s,
      template: 'academic',
      headerText: 'MarkDoc 智能排版测试论文',
      footerText: 'MarkDoc',
      includePageNumbers: true,
      hideFirstPageNumber: true,
    })
    window.__MARKDOC_TEST__.setRawContent(tex)
  }, LATEX_PAPER)

  try {
    await page.waitForFunction(() => {
      const sheets = document.querySelectorAll('#preview-container .md-page-sheet')
      const maths = document.querySelectorAll('#preview-container .katex')
      return sheets.length >= 2 && maths.length >= 4
    }, { timeout: 12_000 })
  } catch (e) {
    const diag = await page.evaluate(() => {
      const el = document.getElementById('preview-container')
      return {
        sheets: el?.querySelectorAll('.md-page-sheet').length,
        katex: el?.querySelectorAll('.katex').length,
        mathBlock: el?.querySelectorAll('.math-block').length,
        tables: el?.querySelectorAll('table').length,
        latexBanner: document.querySelector('[data-testid="latex-live-notice"]')?.textContent,
        intakeBanner: document.querySelector('[data-testid="intake-notice"]')?.textContent,
        previewText: el?.textContent?.slice(0, 400),
        pageCountBadge: document.querySelector('[data-testid="preview-page-count"]')?.textContent,
        semanticLen: window.__MARKDOC_TEST__.getSemanticHtml()?.length,
      }
    })
    console.error('DIAG:', JSON.stringify(diag, null, 2))
    throw e
  }

  const previewMetrics = await page.evaluate(() => {
    const el = document.getElementById('preview-container')
    const text = el?.textContent || ''
    const sheets = Array.from(el?.querySelectorAll('.md-page-sheet') ?? [])
    const tables = Array.from(el?.querySelectorAll('table') ?? [])
    const theads = tables.map((t) => Boolean(t.querySelector('thead')))
    const hasHeaderOnP2 = Boolean(sheets[1]?.querySelector('.md-page-header')?.textContent?.includes('MarkDoc 智能排版测试论文'))
    const hasFooterOnP2 = Boolean(sheets[1]?.querySelector('.md-page-footer')?.textContent?.includes('2 /'))
    const hasRawLatex = /\\section\{|\\begin\{tabular\}|\\documentclass/.test(text)
    const exportBtn = document.querySelector('button[data-testid="preview-export-pdf"]')
    const focusBtn = document.querySelector('button[data-testid="toggle-focus-preview"]')
    return {
      sheetCount: sheets.length,
      pageCountBadge: document.querySelector('[data-testid="preview-page-count"]')?.textContent?.trim(),
      tableChunks: tables.length,
      allTablesHaveThead: theads.length >= 2 && theads.every(Boolean),
      hasHeaderOnP2,
      hasFooterOnP2,
      hasRawLatex,
      hasLatexLiveBanner: Boolean(document.querySelector('[data-testid="latex-live-notice"]')),
      hasExportBtnInPreview: Boolean(exportBtn && exportBtn.textContent?.includes('导出 PDF')),
      hasFocusBtn: Boolean(focusBtn),
    }
  })

  check('LaTeX 自动识别并渲染排版样式（无源码泄漏）', !previewMetrics.hasRawLatex && previewMetrics.hasLatexLiveBanner)
  check('跨页长表格拆成多页并每页自动重复表头', previewMetrics.tableChunks >= 2 && previewMetrics.allTablesHaveThead, `${previewMetrics.tableChunks} 段表格`)
  check('分页预览包含真实页眉与页码', previewMetrics.hasHeaderOnP2 && previewMetrics.hasFooterOnP2)
  check('预览区明确展示「导出 PDF」按钮与页数徽标', previewMetrics.hasExportBtnInPreview && previewMetrics.sheetCount >= 2, `共 ${previewMetrics.sheetCount} 页 (${previewMetrics.pageCountBadge})`)

  // 截图双栏视图
  await page.screenshot({ path: join(OUT, '01-dual-pane-latex-preview.png') })

  // ── 2. 一键收起左侧进入「专注预览」模式 ──
  await page.click('button[data-testid="toggle-focus-preview"]')
  await new Promise((r) => setTimeout(r, 250))
  const focusState = await page.evaluate(() => {
    const cm = document.querySelector('.cm-editor')
    const btn = document.querySelector('button[data-testid="toggle-focus-preview"]')
    return {
      editorHidden: !cm || cm.getBoundingClientRect().width === 0,
      toggleText: btn?.textContent?.trim(),
    }
  })
  check('一键收起左侧编辑器进入专注预览', focusState.editorHidden && focusState.toggleText?.includes('恢复编辑'), JSON.stringify(focusState))
  await page.screenshot({ path: join(OUT, '02-focus-preview-mode.png') })

  // 恢复双栏
  await page.click('button[data-testid="toggle-focus-preview"]')
  await new Promise((r) => setTimeout(r, 200))

  // ── 3. 点击预览区「导出 PDF」按钮：校验隐藏 iframe 打印通道 + 生成真实 Chromium PDF ──
  await page.evaluate(() => {
    window.__CAPTURED_PRINT__ = null
    const iframe = document.getElementById('markdoc-print-frame')
    if (iframe) iframe.remove()
    const origCreate = Document.prototype.createElement.bind(document)
    Document.prototype.createElement = function (...args) {
      const el = origCreate(...args)
      if (String(args[0]).toLowerCase() === 'iframe') {
        const origAppend = Node.prototype.appendChild.bind(document.body)
        setTimeout(() => {
          const cw = el.contentWindow
          const cd = el.contentDocument
          if (cw && cd) {
            cw.print = () => {
              window.__CAPTURED_PRINT__ = {
                title: cd.title,
                html: '<!DOCTYPE html>\n' + cd.documentElement.outerHTML,
                sheetCount: cd.querySelectorAll('.md-page-sheet').length,
                hasDark: cd.documentElement.classList.contains('dark'),
                invoked: true,
              }
              cw.dispatchEvent(new Event('afterprint'))
            }
          }
        }, 0)
        void origAppend
      }
      return el
    }
  })

  await page.click('button[data-testid="preview-export-pdf"]')
  await page.waitForFunction(() => Boolean(window.__CAPTURED_PRINT__?.invoked), { timeout: 20_000 })
  const captured = await page.evaluate(() => window.__CAPTURED_PRINT__)

  check('点击预览区「导出 PDF」直接调起纯净打印 iframe', Boolean(captured?.invoked && captured?.sheetCount === previewMetrics.sheetCount), `${captured?.sheetCount} 页, title="${captured?.title}"`)
  check('打印文档标题已设为导出文件名且不含暗色主题', Boolean(captured?.title && !captured.title.includes('localhost')) && !captured?.hasDark, captured?.title)

  // 用真实 Chromium page.pdf() 渲染该打印文档（与浏览器打印另存为 PDF / Electron printToPDF 完全一致）
  const printPage = await browser.newPage()
  await printPage.setContent(captured.html, { waitUntil: 'networkidle0' })
  await printPage.evaluate(() => document.fonts.ready)
  const pdfBytes = await printPage.pdf({
    preferCSSPageSize: true,
    printBackground: true,
  })
  const pdfPath = join(OUT, 'exported-latex-paper.pdf')
  writeFileSync(pdfPath, pdfBytes)
  await printPage.close()

  const pdfHeaderOk = Buffer.from(pdfBytes).subarray(0, 5).toString('latin1') === '%PDF-'
  const pdfDoc = await pdfjs.getDocument({ data: new Uint8Array(pdfBytes), useSystemFonts: true }).promise
  const p1Text = (await (await pdfDoc.getPage(1)).getTextContent()).items.map((i) => i.str).join('')
  const p2Text = pdfDoc.numPages >= 2
    ? (await (await pdfDoc.getPage(2)).getTextContent()).items.map((i) => i.str).join('')
    : ''
  let linkAnnots = 0
  for (let p = 1; p <= pdfDoc.numPages; p++) {
    const ann = await (await pdfDoc.getPage(p)).getAnnotations()
    linkAnnots += ann.filter((a) => a.url).length
  }

  check('原生打印生成的 PDF 页数与预览 100% 一致', pdfHeaderOk && pdfDoc.numPages === previewMetrics.sheetCount, `PDF=${pdfDoc.numPages} 页, 预览=${previewMetrics.sheetCount} 页`)
  check('PDF 为矢量真文本，中英文与论文标题可选中提取', p1Text.includes('基于原生渲染引擎的智能学术文档排版系统') && p1Text.includes('摘要'), p1Text.slice(0, 60))
  check('PDF 续页表格表头与数据完整保留', p2Text.includes('测试文档名称') && p2Text.includes('S-'), p2Text.slice(0, 60))
  check('PDF 超链接注解保留可点击', linkAnnots >= 1, `${linkAnnots} 个外链`)

  // 用浏览器打开 PDF 渲染预览截图（同时用 Chromium 渲染 print-page 校验排版）
  const verifyPrintVisual = await browser.newPage()
  await verifyPrintVisual.setViewport({ width: 900, height: 1200, deviceScaleFactor: 1.5 })
  await verifyPrintVisual.setContent(captured.html, { waitUntil: 'networkidle0' })
  await verifyPrintVisual.evaluate(() => document.fonts.ready)
  const firstSheet = await verifyPrintVisual.$('.md-page-sheet:nth-of-type(1)')
  const secondSheet = await verifyPrintVisual.$('.md-page-sheet:nth-of-type(2)')
  if (firstSheet) await firstSheet.screenshot({ path: join(OUT, '03-pdf-page1.png') })
  if (secondSheet) await secondSheet.screenshot({ path: join(OUT, '04-pdf-page2.png') })
  await verifyPrintVisual.close()

  // ── 4. 导出 Word（校验分页预览不污染 DOCX 表格与原生公式）──
  const beforeFiles = new Set(readdirSync(OUT))
  await page.click('button[data-testid="preview-export-word"]')
  await new Promise((r) => setTimeout(r, 800))
  await page.evaluate(() => {
    const b = Array.from(document.querySelectorAll('button')).find((x) => x.textContent?.includes('仍要导出'))
    if (b) b.click()
  })
  let docxFile = null
  for (let i = 0; i < 40; i++) {
    const fresh = readdirSync(OUT).filter((f) => !beforeFiles.has(f) && f.endsWith('.docx'))
    if (fresh.length > 0) { docxFile = join(OUT, fresh[0]); break }
    await new Promise((r) => setTimeout(r, 300))
  }
  check('分页预览模式下成功导出 Word (.docx)', Boolean(docxFile))
  if (docxFile) {
    const zip = await JSZip.loadAsync(readFileSync(docxFile))
    const docXml = await zip.file('word/document.xml')?.async('string') ?? ''
    const ommlCount = (docXml.match(/<m:oMath[\s>]/g) ?? []).length
    const tblCount = (docXml.match(/<w:tbl[\s>]/g) ?? []).length
    check('Word 含原生 OMML 公式且长表格未被预览拆分污染', ommlCount >= 4 && tblCount === 1 && !docXml.includes('MarkDoc 智能排版测试论文'), `oMath=${ommlCount}, tbl=${tblCount}`)
  }

  check('全程无控制台错误', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '))

  const failed = results.filter((r) => !r.ok)
  console.log(`\n汇总：${results.length - failed.length}/${results.length} 项通过`)
  if (failed.length > 0) process.exitCode = 1
} finally {
  await browser.close()
  server.close()
}
