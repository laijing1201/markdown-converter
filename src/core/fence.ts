/**
 * CommonMark 围栏代码块状态机 —— repair / validator / aiWordFix 共用。
 *
 * 规则（CommonMark）：
 *   - 围栏由 ``` 或 ~~~ 行开启（可带 info string）；
 *   - 闭合 fence 不能带 info string，且须与开头使用相同字符；
 *   - 因此 fence 内部的 "```python" / "~~~" 行只是内容，不翻转状态。
 *
 * 这解决了朴素奇偶计数的两个 bug：
 *   1. 「```python 未闭合 + 后文又出现 ```mermaid」被奇偶翻转误判为平衡
 *      （repair 漏修、validator 漏报/误报）；
 *   2. 「~~~ 围栏内的 ``` 行」被误判为闭合（或反之），状态错乱。
 */
export type FenceMark = '```' | '~~~'

export interface FenceState {
  inFence: boolean
  mark: FenceMark | ''
}

export const FENCE_CLOSED: FenceState = { inFence: false, mark: '' }

/** 该行是否为围栏行（``` / ~~~ 开头，调用方传入 trimStart 后的行）；返回围栏标记或 null */
export function fenceMarkOf(trimmedStart: string): FenceMark | null {
  if (trimmedStart.startsWith('~~~')) return '~~~'
  if (trimmedStart.startsWith('```')) return '```'
  return null
}

/** 根据一行更新围栏状态；围栏行本身的内容扫描应由调用方跳过 */
export function nextFenceState(state: FenceState, trimmedStart: string): FenceState {
  const mark = fenceMarkOf(trimmedStart)
  if (!mark) return state
  if (!state.inFence) return { inFence: true, mark }
  // 闭合条件：同字符标记 + 不带 info string
  if (mark === state.mark && trimmedStart.slice(3).trim() === '') return { inFence: false, mark: '' }
  return state
}
