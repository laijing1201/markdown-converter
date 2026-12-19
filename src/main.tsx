import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './index.css'

// 线上发版后，旧标签页若懒加载到已被替换的旧分包哈希（Failed to fetch dynamically imported module），
// 自动安全刷新一次拉取最新版本，避免向用户暴露英文报错。
window.addEventListener('vite:preloadError', (event) => {
  const key = 'markdoc.preloadReloadAt'
  try {
    const last = Number(sessionStorage.getItem(key) || '0')
    if (Date.now() - last > 15_000) {
      sessionStorage.setItem(key, String(Date.now()))
      event.preventDefault()
      window.location.reload()
    }
  } catch { /* ignore */ }
})

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)

// PWA：仅生产环境 Web 端注册 Service Worker。
// Electron（file://）与 Capacitor 安卓壳内跳过：壳自带全部资源，SW 反而会干扰更新。
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor
  const isNativeApp = typeof cap?.isNativePlatform === 'function' && cap.isNativePlatform()
  if (!isNativeApp && window.location.protocol === 'https:') {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch((err) => {
        console.warn('[MarkDoc] Service Worker 注册失败（不影响正常使用）', err)
      })
    })
  }
}
