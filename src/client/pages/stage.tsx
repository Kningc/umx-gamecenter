import { type ReactNode, useEffect, useRef, useState } from 'react'
import '../ui/stage.css'

/**
 * 全屏横屏的舞台，给 meta.layout 是 landscape 的游戏用。
 * 牌桌占满整个画面；左上角 64 像素见方留给菜单按钮。
 */
export function Stage(props: { children: ReactNode; menu: ReactNode; toasts: ReactNode; dialog: ReactNode }) {
  const { children, menu, toasts, dialog } = props
  const [open, setOpen] = useState(false)
  const opener = useRef<HTMLButtonElement>(null)
  const closer = useRef<HTMLButtonElement>(null)
  useLandscape()

  useEffect(() => {
    if (!open) return
    closer.current?.focus()
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    addEventListener('keydown', onKey)
    return () => {
      removeEventListener('keydown', onKey)
      opener.current?.focus()
    }
  }, [open])

  return (
    <main className="stage">
      <div className="stage-view">{children}</div>
      <button
        type="button"
        ref={opener}
        className="stage-menu"
        aria-label="菜单"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 7h16M4 12h16M4 17h16" />
        </svg>
      </button>
      {dialog && <div className="stage-dialog">{dialog}</div>}
      {open && (
        <>
          <button type="button" className="stage-shade" aria-label="关闭菜单" onClick={() => setOpen(false)} />
          <div className="stage-panel" role="dialog" aria-label="菜单">
            <button type="button" ref={closer} onClick={() => setOpen(false)}>
              回到牌桌
            </button>
            {menu}
          </div>
        </>
      )}
      {toasts}
    </main>
  )
}

type Lockable = ScreenOrientation & { lock?: (orientation: 'landscape') => Promise<void> }

/**
 * 能锁定方向的手机（主要是安卓），第一次点屏幕时进全屏并锁成横屏，浏览器只允许在点击时这么做。
 * iPhone 不支持锁定，靠 stage.css 把画面转过来。
 */
function useLandscape() {
  useEffect(() => {
    const orientation = screen.orientation as Lockable | undefined
    if (!orientation?.lock || !document.fullscreenEnabled || !matchMedia('(pointer: coarse)').matches) return
    const enter = async () => {
      try {
        await document.documentElement.requestFullscreen({ navigationUI: 'hide' })
        await orientation.lock?.('landscape')
      } catch {
        // 被浏览器拒绝也能玩，画面会用 stage.css 转过来
      }
    }
    // 只自动进一次，玩家自己退出全屏后不再打扰
    document.addEventListener('click', enter, { once: true })
    return () => {
      document.removeEventListener('click', enter)
      // 退出全屏会同时解除锁定
      if (document.fullscreenElement) void document.exitFullscreen()
    }
  }, [])
}
