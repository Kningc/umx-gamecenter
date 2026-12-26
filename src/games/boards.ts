import { type ComponentType, type LazyExoticComponent, lazy } from 'react'
import type { BoardProps } from '../engine/turn.ts'

/** 牌桌按需加载：进了哪个游戏才下载哪个的代码。 */
// biome-ignore lint/suspicious/noExplicitAny: 注册表里各牌桌的类型不同，只能在这里擦除
export type AnyBoard = LazyExoticComponent<ComponentType<BoardProps<any, any, any>>>

export const boards: Readonly<Record<string, AnyBoard>> = {
  uno: lazy(() => import('./uno/board/board.tsx')),
  rps: lazy(() => import('./rps/board/board.tsx')),
}
