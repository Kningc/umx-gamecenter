import type { Outcome, Seat, SeatInfo } from '../engine/types.ts'

/** 消息结构有不兼容的改动就加 1，旧页面会被提示刷新。 */
export const PROTOCOL_VERSION = 1
export const MAX_MESSAGE_BYTES = 8 * 1024
export const MAX_NICKNAME = 16

// ---- 客户端 → 服务器 ----

export type RoomCommand =
  | { t: 'room.sit' }
  | { t: 'room.stand' }
  | { t: 'room.ready'; ready: boolean }
  | { t: 'room.leave' }
  // 以下仅房主
  | { t: 'room.configure'; gameId?: string; options?: Record<string, unknown>; listed?: boolean }
  | { t: 'room.lock'; locked: boolean }
  | { t: 'room.kick'; memberId: number }
  | { t: 'room.start' }
  | { t: 'room.again' }

export type GameCommand = { t: 'game.act'; matchId: string; action: unknown }

/** id 由客户端生成，服务器用同一个 id 回复；重发时保持不变。 */
export type ClientMessage = { id: string } & (
  | { t: 'hello'; v: number; nickname: string }
  | RoomCommand
  | GameCommand
)

// ---- 服务器 → 客户端 ----

export type Phase = 'waiting' | 'playing' | 'finished'

export interface MemberView {
  /** 房间内的编号，不暴露真实身份 */
  id: number
  nickname: string
  seat: Seat | null
  ready: boolean
  online: boolean
}

export interface RoomView {
  phase: Phase
  gameId: string
  options: Record<string, unknown>
  locked: boolean
  listed: boolean
  hostId: number | null
  members: MemberView[]
  match: { id: string; seats: SeatInfo[]; result: Outcome | null } | null
  notice: 'match_voided' | null
  you: { memberId: number; matchSeat: Seat | null }
}

/** 运行器产生的内容，房间外壳再补上 matchId 和 serverNow。 */
export type GamePayload = { t: 'game.state'; rev: number; view: unknown; events: unknown[] }

export type ServerMessage =
  | { t: 'room.state'; room: RoomView; serverNow: number }
  | (GamePayload & { matchId: string; serverNow: number })
  | { t: 'ack'; id: string }
  | { t: 'error'; id: string | null; code: string }

// ---- 关闭连接的原因；浏览器只看得到关闭码 ----

export const CLOSE = {
  forbidden: 4403,
  gone: 4404,
  outdated: 4409,
  tooMuch: 4429,
} as const
