import type { GameMeta } from '../engine/types.ts'
import { rpsMeta } from './rps/meta.ts'
import { unoMeta } from './uno/meta.ts'

// 第一个是新房间默认的游戏
const all: GameMeta[] = [unoMeta, rpsMeta]

export const catalog: Readonly<Record<string, GameMeta>> = Object.fromEntries(all.map((g) => [g.id, g]))
export const defaultGameId = all[0]!.id
