import { lazy, type ComponentType, type LazyExoticComponent } from 'react'
import type { BoardProps } from '../engine/turn.ts'

/** 牌桌按需加载：进了哪个游戏才下载哪个的代码。 */
export type AnyBoard = LazyExoticComponent<ComponentType<BoardProps<any, any, any>>>

export const boards: Readonly<Record<string, AnyBoard>> = {
  rps: lazy(() => import('./rps/board/board.tsx')),
}
