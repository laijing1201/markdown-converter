/**
 * 文档级 / 片段级 LaTeX → 结构化 Markdown 转换引擎
 *
 * 覆盖场景：
 *   - 标准学术论文（\documentclass / \title / \author / \maketitle / abstract /
 *     \section / \subsection / \begin{tabular} / \begin{equation} / thebibliography）
 *   - 课程作业与实验报告（enumerate / itemize / theorem / proof / lstlisting）
 *   - AI 生成的 LaTeX 数学与报告片段（无 \documentclass，直接含 \section / align / cases 等）
 *
 * 设计要点：
 *   - 基于平衡花括号与嵌套环境解析，而非脆弱正则；
 *   - 优先保护 verbatim/代码与数学环境，避免公式里的 _ ^ \ & ~ -- 被正文排版误伤；
 *   - 永不静默丢弃正文内容：未知宏安全降级为可读文本或保留参数。
 */

export interface LatexDetection {
  match: boolean
  /** 是否包含完整文档壳（\documentclass 或 \begin{document}） */
  isFullDoc: boolean
  /** 特征得分（越高越确定是 LaTeX 文档/片段而非带公式 Markdown） */
  score: number
  signals: string[]
}

export interface LatexConvertStats {
  sections: number
  equations: number
  lists: number
  tables: number
  figures: number
  citations: number
  macrosExpanded: number
  footnotes: number
}

export interface LatexConvertResult {
  markdown: string
  isDocument: boolean
  hasTitleBlock: boolean
  hasAbstract: boolean
  hasBibliography: boolean
  suggestedAcademic: boolean
  stats: LatexConvertStats
}

// ─── 特征检测 ────────────────────────────────────────────────────────────────

const FULL_DOC_RE = /\\documentclass(?:\[[^\]]*\])?\{[^}]+\}|\\begin\{document\}/
const LATEX_STRUCTURAL_PATTERNS: Array<{ re: RegExp; weight: number; label: string }> = [
  { re: /\\documentclass(?:\[[^\]]*\])?\{/, weight: 5, label: 'documentclass' },
  { re: /\\begin\{document\}/, weight: 5, label: 'document' },
  { re: /\\usepackage(?:\[[^\]]*\])?\{/, weight: 3, label: 'usepackage' },
  { re: /\\maketitle\b/, weight: 3, label: 'maketitle' },
  { re: /\\title\{/, weight: 2, label: 'title' },
  { re: /\\begin\{abstract\}/, weight: 3, label: 'abstract' },
  { re: /\\(?:sub)*section\*?\{/, weight: 3, label: 'section' },
  { re: /\\chapter\*?\{/, weight: 3, label: 'chapter' },
  { re: /\\begin\{(?:itemize|enumerate|description)\}/, weight: 2, label: 'list-env' },
  { re: /\\begin\{(?:tabular|tabularx|longtable|table)\*?\}/, weight: 3, label: 'table-env' },
  { re: /\\begin\{(?:equation|align|gather|multline|flalign|eqnarray)\*?\}/, weight: 2, label: 'math-env' },
  { re: /\\begin\{(?:figure)\*?\}/, weight: 2, label: 'figure-env' },
  { re: /\\begin\{(?:thebibliography)\}/, weight: 3, label: 'bibliography' },
  { re: /\\bibitem(?:\[[^\]]*\])?\{/, weight: 2, label: 'bibitem' },
  { re: /\\textbf\{|\\textit\{|\\emph\{|\\texttt\{/, weight: 1, label: 'inline-cmd' },
  { re: /\\item\b/, weight: 1, label: 'item' },
]

/**
 * 判定文本是否为 LaTeX 文档或结构化 LaTeX 片段。
 * 纯 Markdown 里夹带 $...$ / $$...$$ 公式不会触发（得分为 0）。
 */
export function detectLatexContent(text: string, filename?: string): LatexDetection {
  const signals: string[] = []
  let score = 0
  const isFullDoc = FULL_DOC_RE.test(text)

  if (filename && /\.(tex|latex|ltx)$/i.test(filename)) {
    score += 6
    signals.push('ext:.tex')
  }

  for (const p of LATEX_STRUCTURAL_PATTERNS) {
    const matches = text.match(new RegExp(p.re.source, 'g'))
    if (matches && matches.length > 0) {
      score += p.weight + Math.min(matches.length - 1, 3)
      signals.push(p.label)
    }
  }

  // Markdown 特征明显且没有 LaTeX 文档壳时，防止误判（例如 Markdown 里引用了一段 \section 示例）
  if (!isFullDoc && !filename?.match(/\.(tex|latex|ltx)$/i)) {
    const hasMdFence = /^```/m.test(text) || /^~~~/m.test(text)
    const hasMdHeading = /^#{1,6}\s+\S/m.test(text)
    const hasMdTable = /^\|.+\|\s*$/m.test(text)
    if (hasMdHeading && !/\\(?:sub)*section\*?\{/.test(text)) {
      score -= 3
    }
    if (hasMdFence && score < 6) score -= 2
    if (hasMdTable && !/\\begin\{(?:tabular|table)/.test(text)) score -= 1
  }

  // 单个 \textbf 不足以判定为 LaTeX 片段，至少需达到阈值 4 或为完整文档
  const match = isFullDoc || score >= 4
  return { match, isFullDoc, score, signals }
}

// ─── 平衡花括号与参数解析工具 ────────────────────────────────────────────────

/** 跳过从 pos 开始的空白（含换行） */
function skipSpaces(src: string, pos: number): number {
  let i = pos
  while (i < src.length && (src[i] === ' ' || src[i] === '\t')) i++
  return i
}

/**
 * 从 pos（指向 `{`）读取平衡花括号内容。
 * 返回 `{ content, end }`，其中 `end` 指向闭合 `}` 之后的下一个索引；
 * 若 pos 不是 `{` 或未闭合则返回 null。
 */
function readBalancedBrace(src: string, pos: number): { content: string; end: number } | null {
  if (pos >= src.length || src[pos] !== '{') return null
  let depth = 1
  let i = pos + 1
  while (i < src.length && depth > 0) {
    const ch = src[i]
    if (ch === '\\' && i + 1 < src.length) {
      // 跳过转义字符（\{ \} \\ 等）
      i += 2
      continue
    }
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) {
        return { content: src.slice(pos + 1, i), end: i + 1 }
      }
    }
    i++
  }
  return null
}

/**
 * 从 pos（指向 `[`）读取可选方括号参数 `[...]`（尊重内部花括号嵌套）。
 */
function readOptionalBracket(src: string, pos: number): { content: string; end: number } | null {
  if (pos >= src.length || src[pos] !== '[') return null
  let braceDepth = 0
  let bracketDepth = 0
  let i = pos
  while (i < src.length) {
    const ch = src[i]
    if (ch === '\\' && i + 1 < src.length) {
      i += 2
      continue
    }
    if (ch === '{') braceDepth++
    else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1)
    else if (braceDepth === 0) {
      if (ch === '[') bracketDepth++
      else if (ch === ']') {
        bracketDepth--
        if (bracketDepth === 0) {
          return { content: src.slice(pos + 1, i), end: i + 1 }
        }
      }
    }
    i++
  }
  return null
}

/** 读取 LaTeX 命令名（不含前导反斜杠） */
function readCommandName(src: string, slashPos: number): { name: string; end: number } | null {
  if (src[slashPos] !== '\\') return null
  let i = slashPos + 1
  if (i >= src.length) return null
  // 单符号命令如 \\ \, \; \! \  \% \_ \& \# \$ \{ \}
  if (!/[A-Za-z]/.test(src[i])) {
    return { name: src[i], end: i + 1 }
  }
  while (i < src.length && /[A-Za-z]/.test(src[i])) i++
  const name = src.slice(slashPos + 1, i)
  // 命令后紧跟一个 *（如 \section*）
  if (i < src.length && src[i] === '*') {
    return { name: `${name}*`, end: i + 1 }
  }
  return { name, end: i }
}

/** 读取连续 N 个花括号参数 */
function readNArgs(src: string, pos: number, count: number): { args: string[]; end: number } | null {
  const args: string[] = []
  let cur = pos
  for (let k = 0; k < count; k++) {
    cur = skipSpaces(src, cur)
    const arg = readBalancedBrace(src, cur)
    if (!arg) return null
    args.push(arg.content)
    cur = arg.end
  }
  return { args, end: cur }
}

// ─── Step 0: 注释剥离与简单宏展开 ───────────────────────────────────────────

/** 剥离 LaTeX 注释（保留转义 \% 以及 verbatim 环境内的内容） */
function stripLatexComments(src: string): string {
  const out: string[] = []
  let i = 0
  const n = src.length
  while (i < n) {
    // 跳过 verbatim / lstlisting / minted 块，内部 % 原样保留
    if (src.startsWith('\\begin{verbatim}', i) || src.startsWith('\\begin{lstlisting}', i) || src.startsWith('\\begin{minted}', i)) {
      const envName = src.startsWith('\\begin{verbatim}', i)
        ? 'verbatim'
        : src.startsWith('\\begin{lstlisting}', i)
          ? 'lstlisting'
          : 'minted'
      const closeToken = `\\end{${envName}}`
      const closeIdx = src.indexOf(closeToken, i)
      if (closeIdx >= 0) {
        const end = closeIdx + closeToken.length
        out.push(src.slice(i, end))
        i = end
        continue
      }
    }
    const ch = src[i]
    if (ch === '\\' && i + 1 < n) {
      out.push(src.slice(i, i + 2))
      i += 2
      continue
    }
    if (ch === '%') {
      // 注释到行尾（连同换行一起吃掉，避免 LaTeX 行尾注释把单词切断）
      let j = i + 1
      while (j < n && src[j] !== '\n') j++
      if (j < n && src[j] === '\n') j++
      i = j
      continue
    }
    out.push(ch)
    i++
  }
  return out.join('')
}

interface MacroDef {
  argCount: number
  body: string
}

/**
 * 提取并展开常见简单 \newcommand / \renewcommand（0~3 个参数）。
 * 避免复杂递归爆炸：最多迭代 4 轮。
 */
function extractAndExpandMacros(src: string): { text: string; expandedCount: number } {
  const macros = new Map<string, MacroDef>()
  let out = ''
  let i = 0
  const n = src.length

  while (i < n) {
    if (src.startsWith('\\newcommand', i) || src.startsWith('\\renewcommand', i) || src.startsWith('\\providecommand', i)) {
      const cmdLen = src.startsWith('\\renewcommand', i)
        ? '\\renewcommand'.length
        : src.startsWith('\\providecommand', i)
          ? '\\providecommand'.length
          : '\\newcommand'.length
      let cur = skipSpaces(src, i + cmdLen)
      // 允许 \newcommand{\R}{...} 或 \newcommand\R{...} 或 \newcommand{\R}[1]{...}
      let name = ''
      if (src[cur] === '{') {
        const br = readBalancedBrace(src, cur)
        if (br) {
          name = br.content.trim()
          cur = br.end
        }
      } else if (src[cur] === '\\') {
        const c = readCommandName(src, cur)
        if (c) {
          name = `\\${c.name}`
          cur = c.end
        }
      }
      cur = skipSpaces(src, cur)
      let argCount = 0
      const opt = readOptionalBracket(src, cur)
      if (opt) {
        const parsed = parseInt(opt.content.trim(), 10)
        if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 4) argCount = parsed
        cur = opt.end
      }
      // 可选默认值 [default] 跳过
      cur = skipSpaces(src, cur)
      const optDefault = readOptionalBracket(src, cur)
      if (optDefault) {
        // 含可选默认参数的宏跳过展开，避免误替换
        i = optDefault.end
        continue
      }
      cur = skipSpaces(src, cur)
      const bodyBr = readBalancedBrace(src, cur)
      if (name.startsWith('\\') && argCount <= 3 && bodyBr) {
        macros.set(name, { argCount, body: bodyBr.content })
        i = bodyBr.end
        continue
      }
    }
    out += src[i]
    i++
  }

  if (macros.size === 0) return { text: out, expandedCount: 0 }

  let text = out
  let expandedCount = 0
  for (let pass = 0; pass < 4; pass++) {
    let changed = false
    let rebuilt = ''
    let j = 0
    while (j < text.length) {
      if (text[j] === '\\') {
        const cmd = readCommandName(text, j)
        if (cmd) {
          const key = `\\${cmd.name}`
          const def = macros.get(key)
          if (def) {
            const parsed = readNArgs(text, cmd.end, def.argCount)
            if (parsed) {
              let replaced = def.body
              for (let k = 0; k < parsed.args.length; k++) {
                replaced = replaced.split(`#${k + 1}`).join(parsed.args[k])
              }
              rebuilt += replaced
              j = parsed.end
              expandedCount++
              changed = true
              continue
            }
          }
        }
      }
      rebuilt += text[j]
      j++
    }
    text = rebuilt
    if (!changed) break
  }

  return { text, expandedCount }
}

// ─── Step 1: 保护占位符仓库（代码 / 数学公式）────────────────────────────────

interface Vault {
  blocks: Map<string, string>
  inlines: Map<string, string>
  seq: number
  putBlock(content: string): string
  putInline(content: string): string
  restore(text: string): string
}

function createVault(): Vault {
  const blocks = new Map<string, string>()
  const inlines = new Map<string, string>()
  let seq = 0
  return {
    blocks,
    inlines,
    seq,
    putBlock(content: string) {
      const token = `@@LATEXBLOCK${seq++}@@`
      blocks.set(token, content)
      return `\n\n${token}\n\n`
    },
    putInline(content: string) {
      const token = `@@LATEXINLINE${seq++}@@`
      inlines.set(token, content)
      return token
    },
    restore(text: string) {
      let out = text
      // 多轮恢复以处理嵌套占位符（如表格或标题内含行内公式）
      for (let pass = 0; pass < 4; pass++) {
        const next = out
          .replace(/@@LATEXINLINE(\d+)@@/g, (m, id) => inlines.get(`@@LATEXINLINE${id}@@`) ?? m)
          .replace(/@@LATEXBLOCK(\d+)@@/g, (m, id) => blocks.get(`@@LATEXBLOCK${id}@@`) ?? m)
        if (next === out) break
        out = next
      }
      return out
    },
  }
}

/** 清理数学环境内部对 KaTeX 不友好的 LaTeX 杂项命令（保留公式本体） */
function cleanMathBody(raw: string, envName?: string): string {
  let body = raw
    .replace(/\\label\{[^}]*\}/g, '')
    .replace(/\\(?:nonumber|notag|allowdisplaybreaks)\b/g, '')
    // \tag{1} 在 KaTeX 中合法，保留
    .trim()

  // \intertext{...} → KaTeX 兼容文本行
  body = body.replace(/\\intertext\{([^}]*)\}/g, (_m, t: string) => `\\\\ \\quad\\text{${t.trim()}}\\quad \\\\`)

  // \begin{equation} 本身在 KaTeX 0.16 中支持，但去掉外层冗余 equation 壳更干净；
  // align / gather / multline / flalign / eqnarray 转为 KaTeX 最稳定的 aligned / gathered
  if (envName === 'equation' || envName === 'equation*' || envName === 'displaymath') {
    return body
  }
  if (envName === 'eqnarray' || envName === 'eqnarray*') {
    // eqnarray 的 & col1 & col2 & → aligned 仅保留单对齐符
    const cleaned = body.replace(/&\s*([=<>±≈≠≤≥∈subset]+)\s*&/g, '& $1 ')
    return `\\begin{aligned}\n${cleaned}\n\\end{aligned}`
  }
  if (envName === 'align' || envName === 'align*' || envName === 'flalign' || envName === 'flalign*') {
    return `\\begin{aligned}\n${body}\n\\end{aligned}`
  }
  if (envName === 'gather' || envName === 'gather*') {
    return `\\begin{gathered}\n${body}\n\\end{gathered}`
  }
  if (envName === 'multline' || envName === 'multline*') {
    return `\\begin{aligned}\n${body}\n\\end{aligned}`
  }
  return body
}

/** 保护 verbatim / lstlisting / minted 代码块与 \verb */
function protectCodeAndVerbatim(src: string, vault: Vault): string {
  let out = src

  // 1. 块级代码环境
  out = out.replace(
    /\\begin\{(verbatim\*?|lstlisting|minted|alltt)\}(?:\[([^\]]*)\])?(?:\{([^}]*)\})?([\s\S]*?)\\end\{\1\}/g,
    (_m, env: string, opt: string | undefined, arg: string | undefined, body: string) => {
      let lang = ''
      if (env === 'lstlisting' && opt) {
        const lm = opt.match(/language\s*=\s*([A-Za-z0-9_+#-]+)/i)
        if (lm) lang = lm[1]
      } else if (env === 'minted' && arg) {
        lang = arg.trim()
      }
      const cleaned = body.replace(/^\r?\n/, '').replace(/\r?\n[ \t]*$/, '')
      return vault.putBlock(`\`\`\`${lang}\n${cleaned}\n\`\`\``)
    },
  )

  // 2. 行内 \verb|...| 或 \verb*|...|
  out = out.replace(/\\verb\*?([^A-Za-z0-9\s])([\s\S]*?)\1/g, (_m, _delim: string, code: string) =>
    vault.putInline(`\`${code}\``),
  )

  return out
}

/** 保护数学环境与行内公式 */
function protectMath(src: string, vault: Vault, stats: LatexConvertStats, labelMap: Map<string, string>): string {
  let out = src

  // 1. 显式数学环境（equation / align / gather / multline / eqnarray / flalign / displaymath）
  out = out.replace(
    /\\begin\{(equation\*?|align\*?|gather\*?|multline\*?|flalign\*?|eqnarray\*?|displaymath)\}([\s\S]*?)\\end\{\1\}/g,
    (_m, env: string, body: string) => {
      stats.equations++
      const labels = Array.from(body.matchAll(/\\label\{([^}]+)\}/g))
      for (const l of labels) {
        const nextEq = Array.from(labelMap.values()).filter((v) => /^\(\d+\)$/.test(v)).length + 1
        labelMap.set(l[1].trim(), `(${nextEq})`)
      }
      const cleaned = cleanMathBody(body, env)
      return vault.putBlock(`$$\n${cleaned}\n$$`)
    },
  )

  // 2. \[ ... \] 块级公式
  out = out.replace(/\\\[([\s\S]*?)\\\]/g, (_m, body: string) => {
    stats.equations++
    return vault.putBlock(`$$\n${cleanMathBody(body)}\n$$`)
  })

  // 3. $$ ... $$ 块级公式
  out = out.replace(/\$\$([\s\S]*?)\$\$/g, (_m, body: string) => {
    stats.equations++
    return vault.putBlock(`$$\n${cleanMathBody(body)}\n$$`)
  })

  // 4. \( ... \) 行内公式
  out = out.replace(/\\\(([\s\S]*?)\\\)/g, (_m, body: string) =>
    vault.putInline(`$${body.trim()}$`),
  )

  // 5. $ ... $ 行内公式（跳过转义 \$）
  out = out.replace(/(?<!\\)\$([^$\n]+?)(?<!\\)\$/g, (_m, body: string) =>
    vault.putInline(`$${body.trim()}$`),
  )

  // 6. 裸 \begin{cases} ... \end{cases}（AI 输出中常见未包 $$）
  out = out.replace(/\\begin\{cases\}[\s\S]*?\\end\{cases\}/g, (m) => {
    stats.equations++
    return vault.putBlock(`$$\n${m.trim()}\n$$`)
  })

  return out
}

// ─── Step 2: 表格解析（tabular / tabularx / longtable）───────────────────────

interface ParsedColSpec {
  count: number
  aligns: Array<'left' | 'center' | 'right'>
}

/** 解析 \begin{tabular}{l c | r p{3cm}} 的列规格 */
function parseTabularColspec(spec: string): ParsedColSpec {
  const aligns: Array<'left' | 'center' | 'right'> = []
  let i = 0
  while (i < spec.length) {
    const ch = spec[i]
    if (ch === 'l' || ch === 'L') {
      aligns.push('left')
      i++
    } else if (ch === 'c' || ch === 'C') {
      aligns.push('center')
      i++
    } else if (ch === 'r' || ch === 'R') {
      aligns.push('right')
      i++
    } else if (ch === 'p' || ch === 'm' || ch === 'b' || ch === 'X') {
      aligns.push('left')
      i++
      if (ch !== 'X' && spec[i] === '{') {
        const br = readBalancedBrace(spec, i)
        if (br) i = br.end
      }
    } else if (ch === '>' || ch === '<' || ch === '@' || ch === '!') {
      // 跳过列修饰符如 >{\raggedright\arraybackslash}
      i++
      if (spec[i] === '{') {
        const br = readBalancedBrace(spec, i)
        if (br) i = br.end
      }
    } else if (ch === '*' && spec[i + 1] === '{') {
      // *{3}{c} 重复列写法
      const countBr = readBalancedBrace(spec, i + 1)
      if (countBr) {
        const repeat = parseInt(countBr.content.trim(), 10)
        const bodyBr = readBalancedBrace(spec, countBr.end)
        if (bodyBr && Number.isFinite(repeat) && repeat > 0 && repeat <= 20) {
          const inner = parseTabularColspec(bodyBr.content)
          for (let k = 0; k < repeat; k++) aligns.push(...inner.aligns)
          i = bodyBr.end
          continue
        }
      }
      i++
    } else {
      // 忽略 | : 空白等
      i++
    }
  }
  return { count: Math.max(1, aligns.length), aligns: aligns.length > 0 ? aligns : ['left'] }
}

/** 按 LaTeX 换行符 `\\` 拆分表格行（不拆花括号内部的 `\\`，如 \begin{cases} 内部） */
function splitLatexRows(body: string): string[] {
  const rows: string[] = []
  let cur = ''
  let braceDepth = 0
  let i = 0
  while (i < body.length) {
    const ch = body[i]
    if (ch === '\\' && i + 1 < body.length) {
      if (body[i + 1] === '\\' && braceDepth === 0) {
        rows.push(cur)
        cur = ''
        i += 2
        // 跳过 \\[4pt] 可选行距参数
        if (body[i] === '[') {
          const opt = readOptionalBracket(body, i)
          if (opt) i = opt.end
        }
        continue
      }
      // 跳过其他转义（如 \{ \& \%）
      cur += body.slice(i, i + 2)
      i += 2
      continue
    }
    if (ch === '{') braceDepth++
    else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1)
    cur += ch
    i++
  }
  if (cur.trim()) rows.push(cur)
  return rows
}

/** 按未在花括号内的 `&` 拆分单元格 */
function splitLatexCells(row: string): string[] {
  const cells: string[] = []
  let cur = ''
  let braceDepth = 0
  let i = 0
  while (i < row.length) {
    const ch = row[i]
    if (ch === '\\' && i + 1 < row.length) {
      cur += row.slice(i, i + 2)
      i += 2
      continue
    }
    if (ch === '{') braceDepth++
    else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1)
    else if (ch === '&' && braceDepth === 0) {
      cells.push(cur.trim())
      cur = ''
      i++
      continue
    }
    cur += ch
    i++
  }
  cells.push(cur.trim())
  return cells
}

/** 将 tabular 内容转换为 GFM Markdown 表格 */
function convertTabular(body: string, colspecRaw: string, inlineFn: (s: string) => string, vault: Vault): string {
  const spec = parseTabularColspec(colspecRaw)
  const colCount = spec.count

  // 剔除 booktabs 与横线命令
  const stripped = body
    .replace(/\\(?:toprule|midrule|bottomrule|hline)(?:\[[^\]]*\])?/g, '')
    .replace(/\\cline\{[^}]*\}/g, '')
    .replace(/\\(?:centering|raggedright|raggedleft|small|footnotesize|scriptsize|tiny|normalsize|arraystretch)\b(?:\{[^}]*\})?/g, '')
    .replace(/\\setlength\{[^}]*\}\{[^}]*\}/g, '')

  const rawRows = splitLatexRows(stripped)
  const matrix: string[][] = []

  for (const rawRow of rawRows) {
    const trimmed = rawRow.trim()
    if (!trimmed) continue
    // 跳过纯横线/空行残余
    if (/^(?:\\(?:toprule|midrule|bottomrule|hline|cline\{[^}]*\})\s*)+$/.test(trimmed)) continue

    const rawCells = splitLatexCells(trimmed)
    const expanded: string[] = []
    for (const cell of rawCells) {
      // 处理 \multicolumn{n}{align}{content}
      const mc = cell.match(/^\\multicolumn\s*\{(\d+)\}\s*\{[^}]*\}\s*\{/)
      if (mc) {
        const span = parseInt(mc[1], 10)
        const contentBr = readBalancedBrace(cell, mc[0].length - 1)
        const text = contentBr ? inlineFn(contentBr.content) : ''
        expanded.push(text)
        for (let k = 1; k < span; k++) expanded.push('')
        continue
      }
      // 处理 \multirow{n}{width}{content}
      const mr = cell.match(/^\\multirow\s*\{(\d+)\}\s*\{[^}]*\}\s*\{/)
      if (mr) {
        const contentBr = readBalancedBrace(cell, mr[0].length - 1)
        expanded.push(contentBr ? inlineFn(contentBr.content) : '')
        continue
      }
      expanded.push(inlineFn(cell))
    }

    if (expanded.every((c) => !c.trim())) continue
    while (expanded.length < colCount) expanded.push('')
    matrix.push(expanded.slice(0, Math.max(colCount, expanded.length)))
  }

  if (matrix.length === 0) return ''

  const finalCols = Math.max(...matrix.map((r) => r.length))
  const padded = matrix.map((r) => {
    const copy = [...r]
    while (copy.length < finalCols) copy.push('')
    return copy
  })

  const escapePipe = (cell: string) =>
    cell
      .replace(/\r?\n+/g, ' ')
      // 保护表格单元格内的字面竖线
      .replace(/(?<!\\)\|/g, '\\|')
      .trim()

  const alignRow = Array.from({ length: finalCols }, (_, idx) => {
    const a = spec.aligns[idx] ?? 'left'
    if (a === 'center') return ':---:'
    if (a === 'right') return '---:'
    return ':---'
  })

  const lines: string[] = []
  lines.push(`| ${padded[0].map(escapePipe).join(' | ')} |`)
  lines.push(`| ${alignRow.join(' | ')} |`)
  for (let r = 1; r < padded.length; r++) {
    lines.push(`| ${padded[r].map(escapePipe).join(' | ')} |`)
  }

  return vault.putBlock(lines.join('\n'))
}

// ─── Step 3: 嵌套列表解析（itemize / enumerate / description）─────────────────

/** 按顶层 `\item` 拆解列表环境内容 */
function splitListItems(body: string): Array<{ label?: string; content: string }> {
  const items: Array<{ label?: string; content: string }> = []
  let i = 0
  const n = body.length
  let current: { label?: string; start: number } | null = null
  let envDepth = 0

  while (i < n) {
    if (body.startsWith('\\begin{', i)) {
      envDepth++
      i += 7
      continue
    }
    if (body.startsWith('\\end{', i)) {
      envDepth = Math.max(0, envDepth - 1)
      i += 5
      continue
    }
    if (envDepth === 0 && body.startsWith('\\item', i)) {
      const after = body[i + 5]
      if (!after || !/[A-Za-z]/.test(after)) {
        if (current) {
          items.push({ label: current.label, content: body.slice(current.start, i).trim() })
        }
        let cur = i + 5
        cur = skipSpaces(body, cur)
        let label: string | undefined
        if (body[cur] === '[') {
          const opt = readOptionalBracket(body, cur)
          if (opt) {
            label = opt.content.trim()
            cur = opt.end
          }
        }
        current = { label, start: cur }
        i = cur
        continue
      }
    }
    i++
  }

  if (current) {
    items.push({ label: current.label, content: body.slice(current.start).trim() })
  }
  return items
}

// ─── 主转换函数 ──────────────────────────────────────────────────────────────

const THEOREM_LABELS: Record<string, string> = {
  theorem: '定理',
  lemma: '引理',
  proposition: '命题',
  corollary: '推论',
  definition: '定义',
  example: '例',
  remark: '注',
  proof: '证明',
  assumption: '假设',
  problem: '问题',
  solution: '解',
}

const MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const MONTHS_ZH = ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月']

function formatDate(rawDate: string, isZh: boolean): string {
  const trimmed = rawDate.trim()
  if (!trimmed) return ''
  if (/^\\today$/.test(trimmed)) {
    const d = new Date()
    return isZh
      ? `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日`
      : `${MONTHS_EN[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`
  }
  if (/^\\the\s*month$/.test(trimmed)) {
    return isZh ? MONTHS_ZH[new Date().getMonth()] : MONTHS_EN[new Date().getMonth()]
  }
  return trimmed.replace(/\\today\b/g, () => {
    const d = new Date()
    return isZh ? `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日` : `${MONTHS_EN[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`
  })
}

/**
 * 将完整或片段 LaTeX 文本转换为结构化 Markdown（保留数学公式、表格、代码、章节与参考文献）。
 */
export function latexToMarkdown(source: string): LatexConvertResult {
  const stats: LatexConvertStats = {
    sections: 0,
    equations: 0,
    lists: 0,
    tables: 0,
    figures: 0,
    citations: 0,
    macrosExpanded: 0,
    footnotes: 0,
  }

  const detection = detectLatexContent(source)
  const vault = createVault()

  // 1. 剥离注释 + 展开简单宏
  const noComments = stripLatexComments(source)
  const macroRes = extractAndExpandMacros(noComments)
  stats.macrosExpanded = macroRes.expandedCount
  let text = macroRes.text

  // 2. 若含 \begin{document} ... \end{document}，只取文档正文，但先从导言区捕获 \title / \author / \date
  let preamble = ''
  const docBegin = text.match(/\\begin\{document\}/)
  if (docBegin && docBegin.index !== undefined) {
    preamble = text.slice(0, docBegin.index)
    const afterBegin = docBegin.index + docBegin[0].length
    const docEndIdx = text.search(/\\end\{document\}/)
    text = docEndIdx >= afterBegin ? text.slice(afterBegin, docEndIdx) : text.slice(afterBegin)
  }

  const extractMeta = (src: string, cmd: string): string => {
    const re = new RegExp(`\\\\${cmd}(?:\\[[^\\]]*\\])?\\s*\\{`)
    const m = src.match(re)
    if (!m || m.index === undefined) return ''
    const br = readBalancedBrace(src, m.index + m[0].length - 1)
    return br ? br.content.trim() : ''
  }

  const rawTitle = extractMeta(text, 'title') || extractMeta(preamble, 'title')
  const rawAuthor = extractMeta(text, 'author') || extractMeta(preamble, 'author')
  const rawDate = extractMeta(text, 'date') || extractMeta(preamble, 'date')

  const isZhDoc = /[\u4e00-\u9fa5]/.test(source.slice(0, 2000)) || /ctex|xeCJK|zh/i.test(preamble)
  const hasTitleBlock = Boolean(rawTitle)

  const labelMap = new Map<string, string>()

  // 3. 保护代码块与数学环境（在任何结构改写之前，同时记录公式 \label 编号）
  text = protectCodeAndVerbatim(text, vault)
  text = protectMath(text, vault, stats, labelMap)

  // 4. 移除 preamble 已提取的元信息命令与布局指令
  const stripCommandWithArgs = (src: string, cmdPattern: string, optCount = 0, argCount = 1): string => {
    const re = new RegExp(`\\\\(?:${cmdPattern})(?![A-Za-z])`, 'g')
    let result = ''
    let last = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(src)) !== null) {
      let cur = m.index + m[0].length
      let ok = true
      for (let k = 0; k < optCount; k++) {
        cur = skipSpaces(src, cur)
        const opt = readOptionalBracket(src, cur)
        if (opt) cur = opt.end
      }
      for (let k = 0; k < argCount; k++) {
        cur = skipSpaces(src, cur)
        const br = readBalancedBrace(src, cur)
        if (!br) {
          ok = false
          break
        }
        cur = br.end
      }
      if (!ok) continue
      result += src.slice(last, m.index)
      last = cur
      re.lastIndex = cur
    }
    result += src.slice(last)
    return result
  }

  // 记录章节 / 表格 / 插图 \label 编号供 \ref / \eqref 解析
  {
    let secNum = 0
    let tblNum = 0
    let figNum = 0
    const secCounterRe = /\\(chapter|section|subsection)\*?(?![A-Za-z])/g
    let sm: RegExpExecArray | null
    while ((sm = secCounterRe.exec(text)) !== null) {
      if (sm[1] === 'chapter' || sm[1] === 'section') secNum++
      const lbl = text.slice(sm.index, sm.index + 160).match(/\\label\{([^}]+)\}/)
      if (lbl) labelMap.set(lbl[1].trim(), String(secNum))
    }
    const tblEnvRe = /\\begin\{table\*?\}([\s\S]*?)\\end\{table\*?\}/g
    let tm: RegExpExecArray | null
    while ((tm = tblEnvRe.exec(text)) !== null) {
      const lbl = tm[1].match(/\\label\{([^}]+)\}/)
      if (lbl) {
        tblNum++
        labelMap.set(lbl[1].trim(), String(tblNum))
      }
    }
    const figEnvRe = /\\begin\{figure\*?\}([\s\S]*?)\\end\{figure\*?\}/g
    let fm: RegExpExecArray | null
    while ((fm = figEnvRe.exec(text)) !== null) {
      const lbl = fm[1].match(/\\label\{([^}]+)\}/)
      if (lbl) {
        figNum++
        labelMap.set(lbl[1].trim(), String(figNum))
      }
    }
  }

  text = stripCommandWithArgs(text, 'title|author|date', 1, 1)
  text = stripCommandWithArgs(text, 'setlength|addtolength|setcounter|textcolor', 0, 2)
  text = stripCommandWithArgs(text, 'vspace\\*?|hspace\\*?|label|refstepcounter|stepcounter|pagestyle|thispagestyle|geometry|hypersetup|bibliographystyle|addbibresource|graphicspath|linespread|fontsize|markboth|markright|pagenumbering|setstretch|color', 0, 1)
  text = text.replace(/\\(?:maketitle|tableofcontents|listoffigures|listoftables|noindent|indent|centering|raggedright|raggedleft|allowdisplaybreaks|sloppy|fussy|clearpage|cleardoublepage|newpage|pagebreak|linebreak|nolinebreak|bigskip|medskip|smallskip|tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge|bfseries|itshape|ttfamily|rmfamily|sffamily|scshape|upshape|normalfont|selectfont|par|relax|hfill|hline|frontmatter|mainmatter|backmatter|appendix|today)\b/g, (m) => {
    if (/^\\(?:clearpage|cleardoublepage|newpage|pagebreak)$/.test(m)) return '\n\n<!-- pagebreak -->\n\n'
    if (m === '\\par') return '\n\n'
    if (m === '\\today') return formatDate('\\today', isZhDoc)
    return ''
  })

  // 5. 单遍安全收集脚注 \footnote{...}
  const footnotes: string[] = []
  {
    let out = ''
    let i = 0
    let fnIdx = 0
    while (i < text.length) {
      if (text.startsWith('\\footnote', i) && !/[A-Za-z]/.test(text[i + 9] ?? '')) {
        let cur = skipSpaces(text, i + 9)
        const opt = readOptionalBracket(text, cur)
        if (opt) cur = skipSpaces(text, opt.end)
        const br = readBalancedBrace(text, cur)
        if (br) {
          fnIdx++
          stats.footnotes++
          footnotes.push(br.content.trim())
          out += `<sup>[${fnIdx}]</sup>`
          i = br.end
          continue
        }
      }
      out += text[i]
      i++
    }
    text = out
  }

  // 6. 提取参考文献环境 \begin{thebibliography} ... \end{thebibliography}
  const bibMap = new Map<string, number>()
  const bibEntries: Array<{ num: number; text: string }> = []
  text = text.replace(/\\begin\{thebibliography\}\{[^}]*\}([\s\S]*?)\\end\{thebibliography\}/g, (_m, body: string) => {
    const parts = body.split(/\\bibitem(?:\[[^\]]*\])?\s*\{([^}]+)\}/)
    // parts: [prefix, key1, content1, key2, content2, ...]
    for (let p = 1; p + 1 < parts.length; p += 2) {
      const key = parts[p].trim()
      const content = parts[p + 1].trim()
      if (key) {
        const num = bibEntries.length + 1
        bibMap.set(key, num)
        bibEntries.push({ num, text: content })
      }
    }
    return '\n\n@@LATEX_BIB_PLACEHOLDER@@\n\n'
  })

  // 7. 内联命令转换函数（递归处理嵌套花括号内联命令）
  const convertInline = (input: string): string => {
    let s = input
    // 递归展开常见行内格式命令（最多 6 层，足以覆盖嵌套 \textbf{A \textit{B}}）
    for (let pass = 0; pass < 6; pass++) {
      let changed = false
      let out = ''
      let i = 0
      while (i < s.length) {
        if (s[i] === '\\') {
          const cmd = readCommandName(s, i)
          if (cmd) {
            let cur = skipSpaces(s, cmd.end)
            // 跳过命令后单个可选参数（如 \href 无 opt，但 \cite[see]{k} / \texorpdfstring{a}{b}）
            if (cmd.name === 'textbf' || cmd.name === 'mathbf' || cmd.name === 'bf') {
              const br = readBalancedBrace(s, cur)
              if (br) {
                out += `**${convertInline(br.content)}**`
                i = br.end
                changed = true
                continue
              }
            } else if (cmd.name === 'textit' || cmd.name === 'emph' || cmd.name === 'textsl' || cmd.name === 'it') {
              const br = readBalancedBrace(s, cur)
              if (br) {
                out += `*${convertInline(br.content)}*`
                i = br.end
                changed = true
                continue
              }
            } else if (cmd.name === 'texttt' || cmd.name === 'code' || cmd.name === 'path') {
              const br = readBalancedBrace(s, cur)
              if (br) {
                const rawCode = br.content.replace(/\\([_{}%&#$])/g, '$1')
                out += `\`${rawCode}\``
                i = br.end
                changed = true
                continue
              }
            } else if (cmd.name === 'underline') {
              const br = readBalancedBrace(s, cur)
              if (br) {
                out += `<u>${convertInline(br.content)}</u>`
                i = br.end
                changed = true
                continue
              }
            } else if (cmd.name === 'textsc' || cmd.name === 'textrm' || cmd.name === 'textsf' || cmd.name === 'textnormal' || cmd.name === 'mbox' || cmd.name === 'hbox' || cmd.name === 'text') {
              const br = readBalancedBrace(s, cur)
              if (br) {
                out += convertInline(br.content)
                i = br.end
                changed = true
                continue
              }
            } else if (cmd.name === 'texorpdfstring') {
              const args = readNArgs(s, cur, 2)
              if (args) {
                out += convertInline(args.args[0])
                i = args.end
                changed = true
                continue
              }
            } else if (cmd.name === 'href') {
              const args = readNArgs(s, cur, 2)
              if (args) {
                out += `[${convertInline(args.args[1])}](${args.args[0].trim()})`
                i = args.end
                changed = true
                continue
              }
            } else if (cmd.name === 'url') {
              const br = readBalancedBrace(s, cur)
              if (br) {
                out += `<${br.content.trim()}>`
                i = br.end
                changed = true
                continue
              }
            } else if (cmd.name === 'cite' || cmd.name === 'citep' || cmd.name === 'citet' || cmd.name === 'citealp' || cmd.name === 'parencite' || cmd.name === 'textcite' || cmd.name === 'autocite') {
              const opt1 = readOptionalBracket(s, cur)
              if (opt1) cur = skipSpaces(s, opt1.end)
              const opt2 = readOptionalBracket(s, cur)
              if (opt2) cur = skipSpaces(s, opt2.end)
              const br = readBalancedBrace(s, cur)
              if (br) {
                stats.citations++
                const keys = br.content.split(',').map((k) => k.trim()).filter(Boolean)
                const nums = keys.map((k) => (bibMap.has(k) ? String(bibMap.get(k)) : k))
                const joined = nums.join(', ')
                out += cmd.name === 'citet' || cmd.name === 'textcite' ? `[${joined}]` : `[${joined}]`
                i = br.end
                changed = true
                continue
              }
            } else if (cmd.name === 'ref' || cmd.name === 'eqref' || cmd.name === 'autoref' || cmd.name === 'cref') {
              const br = readBalancedBrace(s, cur)
              if (br) {
                const lbl = br.content.trim()
                const resolved = labelMap.get(lbl)
                out += resolved ?? lbl
                i = br.end
                changed = true
                continue
              }
            } else if (cmd.name === 'keywords' || cmd.name === 'keyword') {
              const br = readBalancedBrace(s, cur)
              if (br) {
                out += `\n\n**${isZhDoc ? '关键词' : 'Keywords'}：** ${convertInline(br.content)}\n\n`
                i = br.end
                changed = true
                continue
              }
            } else if (cmd.name === '\\') {
              // 文本中的强制换行 \\ → Markdown 硬换行
              const opt = readOptionalBracket(s, cur)
              if (opt) cur = opt.end
              out += '  \n'
              i = cur
              changed = true
              continue
            } else if (cmd.name === ',' || cmd.name === ';' || cmd.name === ':' || cmd.name === ' ') {
              out += ' '
              i = cmd.end
              changed = true
              continue
            } else if (cmd.name === '%' || cmd.name === '_' || cmd.name === '&' || cmd.name === '#' || cmd.name === '{' || cmd.name === '}' || cmd.name === '$') {
              // 保护 Markdown 敏感转义字符
              if (cmd.name === '$') {
                out += '\\$'
              } else if (cmd.name === '_') {
                out += '\\_'
              } else {
                out += cmd.name
              }
              i = cmd.end
              changed = true
              continue
            } else if (cmd.name === 'LaTeX') {
              out += 'LaTeX'
              i = cmd.end
              changed = true
              continue
            } else if (cmd.name === 'TeX') {
              out += 'TeX'
              i = cmd.end
              changed = true
              continue
            } else if (cmd.name === 'ldots' || cmd.name === 'dots') {
              out += '…'
              i = cmd.end
              changed = true
              continue
            } else if (cmd.name === 'S') {
              out += '§'
              i = cmd.end
              changed = true
              continue
            } else if (cmd.name === 'P') {
              out += '¶'
              i = cmd.end
              changed = true
              continue
            } else if (cmd.name === 'quad' || cmd.name === 'qquad' || cmd.name === 'enspace') {
              out += ' '
              i = cmd.end
              changed = true
              continue
            }
          }
        }
        out += s[i]
        i++
      }
      s = out
      if (!changed) break
    }

    // LaTeX 排版惯例：~ 不间断空格、``...'' 引号、--- 破折号、-- 短破折号
    s = s
      .replace(/``/g, '“')
      .replace(/''/g, '”')
      .replace(/(?<!-)---(?!-)/g, '—')
      .replace(/(?<!-)--(?!-)/g, '–')
      .replace(/~/g, ' ')

    // 清理零散无用分组花括号（保留命令参数之外的纯 {text}）
    s = s.replace(/(?<!\\)\{([^{}]*)\}/g, '$1')
    return s
  }

  // 8. 处理所有结构化环境（从最内层开始循环解析，完美支持任意嵌套！）
  let hasAbstract = false

  for (let pass = 0; pass < 32; pass++) {
    // 找到最内层的 \begin{env} ... \end{env}（内部不再包含任何 \begin{...}，或 verbatim/math 已被占位）
    const envRe = /\\begin\{([A-Za-z*]+)\}(?:\[([^\]]*)\])?(?:\{([^}]*)\})?([\s\S]*?)\\end\{\1\}/g
    let foundAny = false

    text = text.replace(envRe, (full, env: string, opt: string | undefined, arg: string | undefined, body: string) => {
      // 如果内部还嵌套了其他 \begin{...}（除了 table 里包 tabular / figure 里包 subfigure），让内层先跑
      const hasInnerBegin = /\\begin\{[A-Za-z*]+\}/.test(body)
      if (hasInnerBegin && env !== 'table' && env !== 'table*' && env !== 'figure' && env !== 'figure*') {
        return full
      }
      foundAny = true

      // ── abstract ──
      if (env === 'abstract') {
        hasAbstract = true
        const cleaned = convertInline(body).replace(/\s+/g, ' ').trim()
        const kwMatch = cleaned.match(/\\keywords\{([^}]*)\}/)
        const mainText = cleaned.replace(/\\keywords\{[^}]*\}/g, '').trim()
        const label = isZhDoc ? '摘要' : 'Abstract'
        const kwLabel = isZhDoc ? '关键词' : 'Keywords'
        let block = `**${label}：** ${mainText}`
        if (kwMatch) {
          block += `\n\n**${kwLabel}：** ${kwMatch[1].trim()}`
        }
        return `\n\n${block}\n\n`
      }

      // ── keyword (IEEE / elsarticle) ──
      if (env === 'keyword' || env === 'keywords' || env === 'IEEEkeywords') {
        const sep = /IEEE/i.test(env) ? ',' : /[;；,，]/.test(body) ? '；' : '；'
        const kws = body
          .split(/\\sep\b|[,;，；\n]+/)
          .map((k) => convertInline(k).trim())
          .filter(Boolean)
        return `\n\n**${isZhDoc ? '关键词' : 'Keywords'}：** ${kws.join(sep)}\n\n`
      }

      // ── 列表：itemize / enumerate / description ──
      if (env === 'itemize' || env === 'enumerate' || env === 'description') {
        stats.lists++
        const items = splitListItems(body)
        if (items.length === 0) return ''
        const lines = items.map((it, idx) => {
          const prefix = env === 'enumerate' ? `${idx + 1}. ` : '- '
          const contentLines = it.content.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
          const first = contentLines[0] ?? ''
          const rest = contentLines.slice(1).map((l) => `  ${l}`)
          if (it.label) {
            return `${prefix}**${convertInline(it.label)}**：${[first, ...rest].join('\n')}`
          }
          return `${prefix}${[first, ...rest].join('\n')}`
        })
        return `\n\n${lines.join('\n')}\n\n`
      }

      // ── 表格环境：table / tabular / tabularx / longtable ──
      if (env === 'tabular' || env === 'tabular*' || env === 'tabularx' || env === 'longtable') {
        stats.tables++
        let colspec = arg ?? ''
        let tabBody = body
        if (!colspec) {
          const posSpec = readOptionalBracket(tabBody, skipSpaces(tabBody, 0))
          if (posSpec) tabBody = tabBody.slice(posSpec.end)
          const csBr = readBalancedBrace(tabBody, skipSpaces(tabBody, 0))
          if (csBr) {
            colspec = csBr.content
            tabBody = tabBody.slice(csBr.end)
          }
        }
        return convertTabular(tabBody, colspec, convertInline, vault)
      }

      if (env === 'table' || env === 'table*') {
        let caption = ''
        let label = ''
        // 提取 \caption{...}
        const capMatch = body.match(/\\caption(?:\[[^\]]*\])?\s*\{/)
        let inner = body
        if (capMatch && capMatch.index !== undefined) {
          const br = readBalancedBrace(body, capMatch.index + capMatch[0].length - 1)
          if (br) {
            caption = convertInline(br.content).replace(/\s+/g, ' ').trim()
            inner = body.slice(0, capMatch.index) + body.slice(br.end)
          }
        }
        const lblMatch = inner.match(/\\label\{([^}]*)\}/)
        if (lblMatch) {
          label = lblMatch[1].trim()
          inner = inner.replace(lblMatch[0], '')
        }
        // 如果内部还有未转换的 tabular（因为上面跳过嵌套了），现在转换它
        inner = inner.replace(
          /\\begin\{(tabular\*?|tabularx|longtable)\}(?:\[([^\]]*)\])?(?:\{([^}]*)\})?([\s\S]*?)\\end\{\1\}/g,
          (_tm, _te: string, _topt: string | undefined, targ: string | undefined, tbody: string) => {
            stats.tables++
            let colspec = targ ?? ''
            let tabBody = tbody
            if (!colspec) {
              const posSpec = readOptionalBracket(tabBody, skipSpaces(tabBody, 0))
              if (posSpec) tabBody = tabBody.slice(posSpec.end)
              const csBr = readBalancedBrace(tabBody, skipSpaces(tabBody, 0))
              if (csBr) {
                colspec = csBr.content
                tabBody = tabBody.slice(csBr.end)
              }
            }
            return convertTabular(tabBody, colspec, convertInline, vault)
          },
        )
        inner = inner.replace(/\\(?:centering|small|footnotesize|normalsize|raggedright)\b/g, '').trim()
        const captionMd = caption ? `*表：${caption}*\n\n` : ''
        void label
        return `\n\n${captionMd}${inner.trim()}\n\n`
      }

      // ── 图片环境：figure ──
      if (env === 'figure' || env === 'figure*') {
        stats.figures++
        let caption = ''
        let imgSrc = ''
        let inner = body
        const capMatch = inner.match(/\\caption(?:\[[^\]]*\])?\s*\{/)
        if (capMatch && capMatch.index !== undefined) {
          const br = readBalancedBrace(inner, capMatch.index + capMatch[0].length - 1)
          if (br) {
            caption = convertInline(br.content).replace(/\s+/g, ' ').trim()
            inner = inner.slice(0, capMatch.index) + inner.slice(br.end)
          }
        }
        const imgMatch = inner.match(/\\includegraphics(?:\[[^\]]*\])?\s*\{([^}]*)\}/)
        if (imgMatch) imgSrc = imgMatch[1].trim()
        const lines: string[] = []
        if (imgSrc && /^(https?:|data:image|\.{0,2}\/.*\.(png|jpe?g|gif|webp|svg))/i.test(imgSrc)) {
          lines.push(`![${caption || 'figure'}](${imgSrc})`)
        }
        if (caption) {
          lines.push(`*图：${caption}*`)
        } else if (lines.length === 0) {
          lines.push('*图：插图*')
        }
        return `\n\n${lines.join('\n\n')}\n\n`
      }

      // ── 引用与居中 ──
      if (env === 'quote' || env === 'quotation') {
        const quoted = convertInline(body)
          .trim()
          .split(/\r?\n\s*\r?\n/)
          .map((p) => `> ${p.trim().replace(/\r?\n/g, ' ')}`)
          .join('\n>\n')
        return `\n\n${quoted}\n\n`
      }

      if (env === 'center' || env === 'flushleft' || env === 'flushright') {
        const cleaned = convertInline(body).trim()
        return `\n\n${cleaned}\n\n`
      }

      // ── 定理 / 引理 / 证明 / 定义 / 例 ──
      if (env in THEOREM_LABELS) {
        const zhLabel = THEOREM_LABELS[env]
        const cleaned = convertInline(body).trim().replace(/\r?\n+/g, '\n> ')
        const title = opt ? `${zhLabel}（${convertInline(opt)}）` : zhLabel
        const punctuation = env === 'proof' && !opt ? '' : '：'
        return `\n\n> **${title}${punctuation}** ${cleaned}\n\n`
      }

      // ── 文献列表（filecontents 等）或其它未知环境：安全保留正文 ──
      const fallback = convertInline(body).trim()
      return fallback ? `\n\n${fallback}\n\n` : ''
    })

    if (!foundAny) break
  }

  // 9. 章节标题转换（\chapter / \section / \subsection / \subsubsection / \paragraph / \subparagraph）
  // 学术论文惯例：若存在 \title/\maketitle，首个 # 留给论文总标题，\section 从 ## 起步（完美触发 tpl-academic 样式）
  const sectionShift = hasTitleBlock ? 1 : 0
  const headingLevels: Record<string, number> = {
    chapter: Math.min(6, 1 + sectionShift),
    section: Math.min(6, 1 + sectionShift),
    'section*': Math.min(6, 1 + sectionShift),
    subsection: Math.min(6, 2 + sectionShift),
    'subsection*': Math.min(6, 2 + sectionShift),
    subsubsection: Math.min(6, 3 + sectionShift),
    'subsubsection*': Math.min(6, 3 + sectionShift),
  }

  {
    let out = ''
    let i = 0
    const secRe = /\\(chapter|section|subsection|subsubsection|paragraph|subparagraph)(\*?)(?![A-Za-z])/g
    let m: RegExpExecArray | null
    while ((m = secRe.exec(text)) !== null) {
      const baseName = m[1]
      const starred = m[2] === '*'
      const key = `${baseName}${starred ? '*' : ''}`
      let cur = skipSpaces(text, m.index + m[0].length)
      const opt = readOptionalBracket(text, cur)
      if (opt) cur = skipSpaces(text, opt.end)
      const br = readBalancedBrace(text, cur)
      if (!br) continue

      out += text.slice(i, m.index)
      const headingText = convertInline(br.content).replace(/\s+/g, ' ').trim()
      if (baseName in headingLevels) {
        stats.sections++
        const lvl = headingLevels[key]
        out += `\n\n${'#'.repeat(lvl)} ${headingText}\n\n`
      } else {
        // \paragraph / \subparagraph → 粗体小节标题
        out += `\n\n**${headingText}**\n\n`
      }
      i = br.end
      secRe.lastIndex = i
    }
    out += text.slice(i)
    text = out
  }

  // 10. 对剩余非占位文本执行行内命令转换
  text = convertInline(text)

  // 11. 填回论文标题块、参考文献块与脚注块
  const finalParts: string[] = []

  if (hasTitleBlock) {
    const cleanTitle = convertInline(rawTitle).replace(/\s+/g, ' ').trim()
    finalParts.push(`# ${cleanTitle}`)
    const metaLines: string[] = []
    if (rawAuthor) {
      const cleanAuthor = convertInline(rawAuthor)
        .replace(/\\and\b/g, ' · ')
        .replace(/\\thanks\{[^}]*\}/g, '')
        .replace(/\s+/g, ' ')
        .trim()
      if (cleanAuthor) metaLines.push(cleanAuthor)
    }
    if (rawDate) {
      const cleanDate = formatDate(convertInline(rawDate), isZhDoc)
      if (cleanDate) metaLines.push(cleanDate)
    }
    if (metaLines.length > 0) {
      finalParts.push(`*${metaLines.join(' · ')}*`)
    }
  }

  let bodyOut = text
  if (bibEntries.length > 0) {
    const bibLines = [
      `## ${isZhDoc ? '参考文献' : 'References'}`,
      '',
      ...bibEntries.map((e) => `[${e.num}] ${convertInline(e.text).replace(/\s+/g, ' ').trim()}`),
    ]
    bodyOut = bodyOut.replace('@@LATEX_BIB_PLACEHOLDER@@', bibLines.join('\n'))
  } else {
    bodyOut = bodyOut.replace('@@LATEX_BIB_PLACEHOLDER@@', '')
  }
  finalParts.push(bodyOut.trim())

  if (footnotes.length > 0) {
    const fnLines = [
      '---',
      '',
      `**${isZhDoc ? '注释' : 'Footnotes'}**`,
      '',
      ...footnotes.map((fn, idx) => `${idx + 1}. ${convertInline(fn).replace(/\s+/g, ' ').trim()}`),
    ]
    finalParts.push(fnLines.join('\n'))
  }

  // 12. 还原所有受保护的数学与代码占位符，并折叠过多空行
  let markdown = vault.restore(finalParts.filter(Boolean).join('\n\n'))
  markdown = markdown
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  return {
    markdown,
    isDocument: detection.isFullDoc,
    hasTitleBlock,
    hasAbstract,
    hasBibliography: bibEntries.length > 0,
    suggestedAcademic: detection.isFullDoc || hasAbstract || bibEntries.length > 0,
    stats,
  }
}
