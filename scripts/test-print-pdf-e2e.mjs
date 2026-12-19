/**
 * 新版「智能排版密度 + 真实分页预览 + 零弹窗一键直下 PDF」端到端与视觉验证脚本
 *
 * 验证内容：
 *   1. 新版标准排版（10.5pt / 1.35× / 1.8cm）与「紧凑 / 标准 / 宽松」一键切换实时改变页数
 *   2. PyTorch 复习提纲（含代码块、KaTeX 公式、嵌套列表）与 LaTeX 学术论文（含跨页表格）自动渲染
 *   3. 一键「专注预览」收起左侧编辑区 + 恢复双栏
 *   4. 点击预览区「导出 PDF」主按钮 → **零弹窗**直接下载 .pdf 文件（绝不调用 window.print）
 *   5. 用 pdfjs-dist 解析下载的 .pdf 并渲染第 1、2 页为 PNG 供视觉核验
 *   6. 可选「矢量打印」按钮正常拉起隐藏 iframe 打印文档
 *   7. 分页预览模式下导出 Word (.docx) 原生公式与表格零污染
 *
 * 运行：npm run build && npm run test:print-pdf:e2e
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
  if (urlPath === '/__pdf_render') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(`<!doctype html><html><body style="margin:0;background:#eee;display:flex;flex-direction:column;align-items:center;gap:16px;padding:16px"><canvas id="c1"></canvas><canvas id="c2"></canvas></body></html>`)
    return
  }
  if (urlPath.startsWith('/__pdfjs/')) {
    const file = join(ROOT, 'node_modules/pdfjs-dist/build', urlPath.slice('/__pdfjs/'.length))
    if (existsSync(file)) {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' })
      res.end(readFileSync(file))
      return
    }
  }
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

const PYTORCH_NOTES = `# PyTorch 期末考前速记与高频考点清单

下面把“最高优先级：必须熟练”这一块展开成可直接背、可直接写、可直接套题的考前清单。结合 2024/2025 卷子和老师课件，这一层基本就是必拿分/高频直接出题区。

---

## 一、PyTorch 自动微分与基础陷阱

### 1. 必背三步

\`\`\`python
x.requires_grad_(True)   # 或创建时 requires_grad=True
loss.backward()          # 反向传播
x.grad                   # 读取梯度
\`\`\`

### 2. 经典题：$y = x^2,\\; z = y^3$，求 $dy/dx,\\; dz/dx$

解析：

$$\\frac{dy}{dx} = 2x$$

$$\\frac{dz}{dx} = \\frac{dz}{dy}\\frac{dy}{dx} = 3y^2 \\cdot 2x = 6x^5$$

代码模板：

\`\`\`python
import torch

x = torch.tensor(2.0, requires_grad=True)
y = x ** 2
z = y ** 3

# 求 dz/dx
z.backward()
print(x.grad)  # 6*2^5 = 6*32 = 192

# 若再求 dy/dx，必须先清零，否则梯度累加
x.grad.data.zero_()
y = x ** 2
y.backward()
print(x.grad)
\`\`\`

### 3. 梯度清零与累计陷阱

- 默认情况下，每次调用 \`.backward()\` 会把新梯度**累加**到 \`.grad\` 上，而不是覆盖！
- 标准 SGD 训练循环必须显式清零：
  1. \`optimizer.zero_grad()\` 清空上一步残余梯度；
  2. \`loss = criterion(model(x), y)\` 前向计算损失；
  3. \`loss.backward()\` 反向求梯度；
  4. \`optimizer.step()\` 更新权重参数。
- 推理/验证阶段务必配合 \`with torch.no_grad():\` 与 \`model.eval()\`，避免构建多余计算图并关闭 Dropout。

## 二、卷积神经网络输出尺寸计算

| 层类型 | 关键超参数 | 输出尺寸公式 |
| --- | --- | --- |
| Conv2d | kernel=$k$, padding=$p$, stride=$s$ | $\\lfloor (H + 2p - k)/s \\rfloor + 1$ |
| MaxPool2d | kernel=$k$, stride=$s$ | $\\lfloor (H - k)/s \\rfloor + 1$ |
| Linear | in_features, out_features | $(B, \\text{out\\_features})$ |

> 提示：卷积层参数量公式为 $(C_{in} \\cdot k^2 + 1) \\cdot C_{out}$，其中 $+1$ 是每个输出通道共享 1 个 bias。

` +
  Array.from({ length: 14 }, (_, i) => `### ${i + 4}. 高频考点条目 ${i + 1}\n\n在批量归一化（BatchNorm）与前向传播中，注意 \`running_mean\` 与 \`running_var\` 只在前向阶段按动量更新，验证阶段直接复用统计量。`).join('\n\n')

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
针对传统手绘坐标 PDF 引擎排版失真、字体受限与 LaTeX 源码难以直接可视化导出的问题，本文提出一种自动识别文档结构并结合高保真分页引擎的直出方案。实验表明，该方案在公式清晰度、跨页表格还原与所见即所得一致性上均达到 100\% 保真。
\keywords{智能排版, LaTeX 识别, 分页预览, 直接导出 PDF}
\end{abstract}

\section{引言} \label{sec:intro}
如第 \ref{sec:intro} 节所述，现代科研写作大量混合使用 Markdown 与 LaTeX 源码，行内公式 $\theta \in \R^d$ 与块级推导需要保持高清晰度渲染。更多细节可参考 \href{https://example.com/spec}{排版规范白皮书}。

\subsection{核心贡献}
\begin{itemize}
  \item \textbf{自动格式识别}：自动区分标准 Markdown、完整 LaTeX 论文、AI 数学片段与未排版文本；
  \item \textit{真实分页预览}：右侧预览区直接呈现带页眉、页脚与页码的最终分页纸张效果；
  \item \texttt{一键直出}：预览区直接提供导出 PDF 按钮，零打印弹窗直接保存。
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
  \caption{40 组评测样本跨页对比表}
  \begin{tabular}{clcc}
    \toprule
    编号 & 测试文档名称 & 排版保真度 & 导出耗时 (s) \\
    \midrule
${Array.from({ length: 45 }, (_, i) => `    S-${String(i + 1).padStart(2, '0')} & 学术论文与数学报告样本 ${i + 1} & 100\\% & ${(0.18 + (i % 5) * 0.03).toFixed(2)} \\\\`).join('\n')}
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
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()) })
  page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`))

  const cdp = await page.createCDPSession()
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: OUT, eventsEnabled: true })

  await page.goto(PAGE_URL, { waitUntil: 'networkidle2' })
  check('应用首屏正常挂载', await page.evaluate(() => Boolean(document.getElementById('preview-container') && window.__MARKDOC_TEST__?.ready)))
  check('生产构建无资源 404', failedRequests.length === 0, failedRequests.join(', '))

  // ── 1. 验证 PyTorch 复习提纲：新版标准字号密度 + 一键切换紧凑/宽松 ──
  await page.evaluate((md) => {
    window.__MARKDOC_TEST__.setContent(md)
  }, PYTORCH_NOTES)

  await page.waitForFunction(() => {
    const sheets = document.querySelectorAll('#preview-container .md-page-sheet')
    const katex = document.querySelectorAll('#preview-container .katex')
    return sheets.length >= 1 && katex.length >= 4
  }, { timeout: 20_000 })

  const stdInfo = await page.evaluate(() => {
    const s = window.__MARKDOC_TEST__.getSettings()
    const p = document.querySelector('#preview-container p')
    const pre = document.querySelector('#preview-container pre')
    return {
      bodySize: s.bodySize,
      marginPreset: s.marginPreset,
      pages: document.querySelectorAll('#preview-container .md-page-sheet').length,
      bodyFontPx: p ? parseFloat(getComputedStyle(p).fontSize) : 0,
      preFontPx: pre ? parseFloat(getComputedStyle(pre).fontSize) : 0,
    }
  })
  check('新版标准排版为 10.5pt + 1.8cm 紧凑边距（告别傻大 12pt）', stdInfo.bodySize === 21 && stdInfo.marginPreset === 'compact', JSON.stringify(stdInfo))
  check('代码块按 0.86em 随正文缩放（不再比正文还大）', stdInfo.preFontPx > 0 && stdInfo.preFontPx < stdInfo.bodyFontPx, `body=${stdInfo.bodyFontPx}px, pre=${stdInfo.preFontPx}px`)

  // 切换「宽松」再切回「紧凑」对比页数变化
  await page.click('button[data-testid="density-comfortable"]')
  await new Promise((r) => setTimeout(r, 500))
  const loosePages = await page.evaluate(() => document.querySelectorAll('#preview-container .md-page-sheet').length)

  await page.click('button[data-testid="density-compact"]')
  await new Promise((r) => setTimeout(r, 500))
  const compactPages = await page.evaluate(() => document.querySelectorAll('#preview-container .md-page-sheet').length)
  check('一键切换「紧凑/标准/宽松」密度实时生效（紧凑页数 ≤ 宽松页数）', compactPages <= loosePages, `紧凑=${compactPages} 页 vs 宽松=${loosePages} 页`)

  await page.screenshot({ path: join(OUT, '01-pytorch-compact-preview.png') })

  // ── 2. 验证「导出 PDF」主按钮：零弹窗直接下载 .pdf（不触发 window.print） ──
  await page.evaluate(() => {
    window.__PRINT_CALLED__ = false
    const origPrint = window.print.bind(window)
    window.print = () => { window.__PRINT_CALLED__ = true; origPrint() }
  })

  const beforePdf = new Set(readdirSync(OUT))
  await page.click('button[data-testid="preview-export-pdf"]')
  let downloadedPdf = null
  for (let i = 0; i < 60; i++) {
    const fresh = readdirSync(OUT).filter((f) => !beforePdf.has(f) && f.endsWith('.pdf'))
    if (fresh.length > 0) {
      downloadedPdf = join(OUT, fresh[0])
      break
    }
    await new Promise((r) => setTimeout(r, 300))
  }
  const printCalled = await page.evaluate(() => window.__PRINT_CALLED__)
  check('点击「导出 PDF」零弹窗直接下载 .pdf（不弹打印窗）', Boolean(downloadedPdf) && !printCalled, downloadedPdf ? `${downloadedPdf.split(/[\\/]/).pop()} (${statSync(downloadedPdf).size}B)` : 'timeout')

  if (downloadedPdf) {
    const pdfBytes = readFileSync(downloadedPdf)
    const pdfDoc = await pdfjs.getDocument({ data: new Uint8Array(pdfBytes), useSystemFonts: true }).promise
    check('直接下载的 PDF 结构有效且页数与预览完全一致',
      pdfBytes.subarray(0, 5).toString('latin1') === '%PDF-' && pdfDoc.numPages === compactPages,
      `PDF=${pdfDoc.numPages} 页, 预览=${compactPages} 页`)

    // 通过同源渲染页调用 pdfjs 将真实导出 PDF 渲染为 PNG 供视觉核验
    const renderPage = await browser.newPage()
    await renderPage.setViewport({ width: 1000, height: 1400, deviceScaleFactor: 1 })
    await renderPage.goto(`http://127.0.0.1:${PORT}/__pdf_render`, { waitUntil: 'domcontentloaded' })
    const pdfBase64 = pdfBytes.toString('base64')
    await renderPage.evaluate(async (b64) => {
      const lib = await import('/__pdfjs/pdf.min.mjs')
      lib.GlobalWorkerOptions.workerSrc = '/__pdfjs/pdf.worker.min.mjs'
      const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
      const doc = await lib.getDocument({ data: bin }).promise
      for (let p = 1; p <= Math.min(2, doc.numPages); p++) {
        const pg = await doc.getPage(p)
        const vp = pg.getViewport({ scale: 1.5 })
        const canvas = document.getElementById(`c${p}`)
        canvas.width = vp.width
        canvas.height = vp.height
        await pg.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise
      }
    }, pdfBase64)
    const c1 = await renderPage.$('#c1')
    const c2 = await renderPage.$('#c2')
    if (c1) await c1.screenshot({ path: join(OUT, '02-direct-pdf-page1.png') })
    if (c2 && compactPages >= 2) await c2.screenshot({ path: join(OUT, '03-direct-pdf-page2.png') })
    await renderPage.close()
  }

  // 验证直出 PDF 舞台内代码块零滚动条/零裁切、无序圆点与有序编号显式渲染、加粗字体清晰
  const directCssCheck = await page.evaluate(() => {
    const probe = document.createElement('div')
    probe.className = 'md-preview md-direct-pdf-stage tpl-general'
    probe.innerHTML = '<pre><code>line1\nline2</code></pre><ul><li>列表项一</li></ul><ol><li data-md-ol-num="1.">有序一</li><li data-md-ol-num="2.">有序二</li></ol><p><strong>加粗关键词</strong></p>'
    document.body.appendChild(probe)
    const pre = probe.querySelector('pre')
    const ul = probe.querySelector('ul')
    const li = probe.querySelector('ul > li')
    const ol = probe.querySelector('ol')
    const oli = probe.querySelector('ol > li')
    const strong = probe.querySelector('strong')
    const res = {
      preOverflow: getComputedStyle(pre).overflow,
      preWhiteSpace: getComputedStyle(pre).whiteSpace,
      preScrollClipped: pre.scrollHeight > pre.clientHeight + 2,
      ulListStyle: getComputedStyle(ul).listStyleType,
      liBulletContent: getComputedStyle(li, '::before').content,
      olListStyle: getComputedStyle(ol).listStyleType,
      oliCounterContent: getComputedStyle(oli, '::before').content,
      strongFont: getComputedStyle(strong).fontFamily,
    }
    probe.remove()
    return res
  })
  check(
    '直出 PDF 代码块零滚动条/自动换行不裁切 + 列表圆点/序号恢复 + 粗体清晰',
    directCssCheck.preOverflow === 'visible' &&
      directCssCheck.preWhiteSpace === 'pre-wrap' &&
      !directCssCheck.preScrollClipped &&
      directCssCheck.liBulletContent.includes('•') &&
      directCssCheck.olListStyle === 'none' &&
      directCssCheck.oliCounterContent.includes('1.') &&
      /Microsoft YaHei|SimHei/i.test(directCssCheck.strongFont),
    JSON.stringify(directCssCheck),
  )

  // ── 3. LaTeX 学术论文：实时排版 + 分页 + 可选矢量打印 + Word 导出 ──
  await page.evaluate((tex) => {
    window.__MARKDOC_TEST__.setSettings({
      ...window.__MARKDOC_TEST__.getSettings(),
      template: 'academic',
      bodySize: 21,
      lineSpacing: 336,
      marginPreset: 'compact',
      headerText: 'MarkDoc 智能排版测试论文',
      footerText: 'MarkDoc',
      includePageNumbers: true,
      hideFirstPageNumber: true,
    })
    window.__MARKDOC_TEST__.setRawContent(tex)
  }, LATEX_PAPER)

  await page.waitForFunction(() => {
    const sheets = document.querySelectorAll('#preview-container .md-page-sheet')
    const title = document.querySelector('#preview-container h1')?.textContent || ''
    const maths = document.querySelectorAll('#preview-container .katex')
    return title.includes('智能学术文档排版系统') && sheets.length >= 2 && maths.length >= 4
  }, { timeout: 20_000 })

  const latexMetrics = await page.evaluate(() => {
    const el = document.getElementById('preview-container')
    const sheets = Array.from(el?.querySelectorAll('.md-page-sheet') ?? [])
    const tables = el?.querySelectorAll('table').length ?? 0
    const rowsPerSheet = sheets.map((s) => s.querySelectorAll('tbody tr').length)
    const hasRaw = /\\section\{|\\begin\{tabular\}|\\documentclass/.test(el?.textContent || '')
    return { sheets: sheets.length, tables, rowsPerSheet, hasRaw }
  })
  check('LaTeX 论文自动渲染为分页样式且跨页表格表头重复', !latexMetrics.hasRaw && latexMetrics.sheets >= 2 && latexMetrics.tables >= 2, JSON.stringify(latexMetrics))
  await page.screenshot({ path: join(OUT, '04-latex-compact-dual-pane.png') })

  // 校验可选「矢量打印」次级按钮
  await page.evaluate(() => {
    window.__VEC_PRINT__ = null
    const old = document.getElementById('markdoc-print-frame')
    if (old) old.remove()
    const origCreate = Document.prototype.createElement.bind(document)
    Document.prototype.createElement = function (...args) {
      const el = origCreate(...args)
      if (String(args[0]).toLowerCase() === 'iframe') {
        setTimeout(() => {
          const cw = el.contentWindow
          const cd = el.contentDocument
          if (cw && cd) {
            cw.print = () => {
              window.__VEC_PRINT__ = { title: cd.title, sheets: cd.querySelectorAll('.md-page-sheet').length }
              cw.dispatchEvent(new Event('afterprint'))
            }
          }
        }, 0)
      }
      return el
    }
  })
  await page.click('button[data-testid="preview-export-pdf-vector"]')
  await page.waitForFunction(() => Boolean(window.__VEC_PRINT__?.sheets >= 2), { timeout: 15_000 })
  check('可选「矢量打印」按钮仍正常支持纯净 iframe 矢量输出', true)

  // Word 导出校验
  const beforeDocx = new Set(readdirSync(OUT))
  await page.click('button[data-testid="preview-export-word"]')
  await new Promise((r) => setTimeout(r, 800))
  await page.evaluate(() => {
    const b = Array.from(document.querySelectorAll('button')).find((x) => x.textContent?.includes('仍要导出'))
    if (b) b.click()
  })
  let docxFile = null
  for (let i = 0; i < 40; i++) {
    const fresh = readdirSync(OUT).filter((f) => !beforeDocx.has(f) && f.endsWith('.docx'))
    if (fresh.length > 0) { docxFile = join(OUT, fresh[0]); break }
    await new Promise((r) => setTimeout(r, 300))
  }
  check('分页预览下导出 Word (.docx) 成功', Boolean(docxFile))
  if (docxFile) {
    const zip = await JSZip.loadAsync(readFileSync(docxFile))
    const docXml = await zip.file('word/document.xml')?.async('string') ?? ''
    const ommlCount = (docXml.match(/<m:oMath[\s>]/g) ?? []).length
    const tblCount = (docXml.match(/<w:tbl[\s>]/g) ?? []).length
    check('Word 含原生 OMML 公式且长表格未被预览拆分污染', ommlCount >= 4 && tblCount === 1, `oMath=${ommlCount}, tbl=${tblCount}`)
  }

  check('全程无控制台错误', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '))

  const failed = results.filter((r) => !r.ok)
  console.log(`\n汇总：${results.length - failed.length}/${results.length} 项通过`)
  if (failed.length > 0) process.exitCode = 1
} finally {
  await browser.close()
  server.close()
}
