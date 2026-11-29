/**
 * 「文档健康检查」单元测试（validator.ts）：
 *   围栏代码块用 CommonMark 语义判定（fence.ts 状态机）——
 *   fence 内部带 info string 的 ``` 行不算闭合标记，杜绝误报/漏报；
 *   真正未闭合的 fence / $$ / 行内代码仍要报出来。
 *
 * 运行：npx tsx scripts/test-validator.ts
 */
import { validateMarkdown } from '../src/core/validator'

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

function errors(warnings: Array<{ type: string; message: string }>): Array<{ type: string; message: string }> {
  return warnings.filter((w) => w.type === 'error')
}

// ── 围栏代码块：CommonMark 语义 ──────────────────────────────────────────────
console.log('围栏代码块判定')
{
  // 此前误报场景：```python 未闭合、内部又出现 ```mermaid ——
  // 朴素奇偶计数恰好"平衡"不报；修复补上闭合 fence 后总数变奇数反而误报。
  // 正确语义：```mermaid 在 fence 内部只是内容，整段 = 1 开 + 1 闭 = 已闭合。
  const repaired = [
    '训练代码如下：',
    '```python',
    'def f():',
    '    return 1',
    '图表渲染：',
    '```mermaid',
    'graph LR; X-->Y;',
    '```',
  ].join('\n')
  const r1 = validateMarkdown(repaired)
  check('修复后的文档不再误报"代码块未闭合"', errors(r1).length === 0, JSON.stringify(r1))

  // 真未闭合：只有 ```python 开头 → 必须报 error，行号指向开头 fence
  const unclosed = validateMarkdown(['前文。', '```python', 'def f():', '    return 1'].join('\n'))
  const fenceErr = errors(unclosed).find((w) => w.message.includes('代码块未闭合'))
  check('真未闭合 fence 报 error', !!fenceErr, JSON.stringify(unclosed))
  check('行号指向未闭合的 fence 开头', fenceErr?.line === 2, JSON.stringify(unclosed))

  // 合法围栏零误报
  const valid = validateMarkdown(['```text', '```python 也是内容', '~~~ 也是内容', '```', '', '正文。'].join('\n'))
  check('fence 内的 ```/~~~ 行不触发任何警告', valid.length === 0, JSON.stringify(valid))

  // ~~~ 开头的围栏用 ``` 行不能闭合 → 报未闭合；用 ~~~ 能闭合 → 不报
  const tildeOpen = validateMarkdown(['~~~python', '```', 'x = 1'].join('\n'))
  check('~~~ 围栏内的 ``` 不能闭合', errors(tildeOpen).some((w) => w.message.includes('代码块未闭合')), JSON.stringify(tildeOpen))
  const tildeClosed = validateMarkdown(['~~~python', '```', 'x = 1', '~~~'].join('\n'))
  check('~~~ 围栏用 ~~~ 正常闭合', tildeClosed.length === 0, JSON.stringify(tildeClosed))
}

// ── $$ 公式块：围栏内的 $$ 不计数 ────────────────────────────────────────────
console.log('$$ 公式块判定')
{
  const ok = validateMarkdown(['$$', 'x = 1', '$$', '', '正文。'].join('\n'))
  check('闭合的 $$ 块不报', errors(ok).length === 0, JSON.stringify(ok))

  const unclosed = validateMarkdown(['$$', 'x = 1'].join('\n'))
  check('未闭合 $$ 报 error', errors(unclosed).some((w) => w.message.includes('公式块未闭合')), JSON.stringify(unclosed))

  const inFence = validateMarkdown(['```python', 'doc = "$$" 中的说明', '```'].join('\n'))
  check('fence 内的 $$ 不计数', errors(inFence).length === 0, JSON.stringify(inFence))
}

// ── 行内代码与空标题：原有行为保持 ────────────────────────────────────────────
console.log('行内代码与空标题')
{
  const inline = validateMarkdown('这是`未闭合的行内代码')
  check('奇数个反引号报 warn', inline.some((w) => w.type === 'warn' && w.message.includes('行内代码')), JSON.stringify(inline))

  const inFence = validateMarkdown(['```text', '也有 ` 反引号', '```'].join('\n'))
  check('fence 内的奇数反引号不报', inFence.length === 0, JSON.stringify(inFence))

  const emptyHeader = validateMarkdown('##')
  check('空标题报 warn', emptyHeader.some((w) => w.type === 'warn' && w.message.includes('空的标题')), JSON.stringify(emptyHeader))

  // 此前 bug：fence 内 "```python" 行会让后续正文被误判在围栏内 → 漏报行内代码
  const skipped = validateMarkdown(['~~~md', '```python', 'x = 1', '~~~', '', '正文有`孤引号'].join('\n'))
  check('fence 后的正文仍参与行内代码检查', skipped.some((w) => w.type === 'warn' && w.message.includes('行内代码')), JSON.stringify(skipped))
}

console.log(`\nRESULT: ${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
