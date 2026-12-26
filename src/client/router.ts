import { useSyncExternalStore } from 'react'

const CHANGE = 'app:navigate'

export function navigate(path: string): void {
  history.pushState(null, '', path)
  window.dispatchEvent(new Event(CHANGE))
  window.scrollTo(0, 0)
}

export function usePath(): string {
  return useSyncExternalStore(
    (listener) => {
      window.addEventListener('popstate', listener)
      window.addEventListener(CHANGE, listener)
      return () => {
        window.removeEventListener('popstate', listener)
        window.removeEventListener(CHANGE, listener)
      }
    },
    () => location.pathname,
  )
}
