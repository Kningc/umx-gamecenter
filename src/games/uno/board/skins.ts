import { useState } from 'react'

export const SKINS = [
  { id: 'night', name: '夜场' },
  { id: 'hall', name: '牌馆' },
  { id: 'day', name: '白天' },
] as const
export type Skin = (typeof SKINS)[number]['id']

/** 存着的皮肤可能已经不在了，那就用第一个 */
export const parseSkin = (raw: string | null): Skin => SKINS.find((skin) => skin.id === raw)?.id ?? SKINS[0].id

const KEY = 'uno-skin'

/** 每个人自己选，只影响自己看到的样子 */
export function useSkin(): [Skin, (skin: Skin) => void] {
  const [skin, setSkin] = useState(() => parseSkin(localStorage.getItem(KEY)))
  const choose = (next: Skin) => {
    localStorage.setItem(KEY, next)
    setSkin(next)
  }
  return [skin, choose]
}
