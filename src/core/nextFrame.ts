/**
 * 等待一帧：优先 requestAnimationFrame（可见时让浏览器有机会绘制进度条等 UI），
 * 并与 setTimeout 竞速兜底。
 *
 * 为什么不能只等 rAF：窗口被遮挡 / 最小化 / 切走标签页时，浏览器暂停 rAF
 * （此时 document.hidden 可能为 false），只等 rAF 的 Promise 永不 resolve，
 * 导出与分页流程会永久挂起，且取消检查无法再执行。setTimeout 在后台仍会
 * 触发（限流后也至少每秒一次），保证流程总能推进。
 */
export function nextFrame(): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      resolve()
    }
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(finish)
    setTimeout(finish, 16)
  })
}
