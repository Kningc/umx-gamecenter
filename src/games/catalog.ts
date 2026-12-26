import type { GameMeta } from '../engine/types.ts'
import { rpsMeta } from './rps/meta.ts'

const all: GameMeta[] = [rpsMeta]

export const catalog: Readonly<Record<string, GameMeta>> = Object.fromEntries(all.map((g) => [g.id, g]))
export const defaultGameId = all[0]!.id
