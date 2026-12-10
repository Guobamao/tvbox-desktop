import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useApp } from '@/store/useApp'

const ICON: Record<string, string> = {
  info: 'ℹ',
  success: '✓',
  warn: '!',
  danger: '×'
}

export function Toasts(): JSX.Element {
  const toasts = useApp((s) => s.toasts)
  const dismiss = useApp((s) => s.dismiss)
  const [fullscreen, setFullscreen] = useState(() => document.fullscreenElement)

  useEffect(() => {
    const onFullscreenChange = (): void => setFullscreen(document.fullscreenElement)
    document.addEventListener('fullscreenchange', onFullscreenChange)
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange)
  }, [])

  const content = (
    <div className="toast-wrap" role="status">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind}`} onClick={() => dismiss(t.id)}>
          <span className="toast-icon">{ICON[t.kind]}</span>
          <span className="toast-text">{t.text}</span>
        </div>
      ))}
    </div>
  )
  // 原生全屏只显示全屏元素内的内容。
  return fullscreen ? createPortal(content, fullscreen) : content
}
