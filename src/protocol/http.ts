import type { Phase } from './messages.ts'

/** GET /api/me */
export interface Me {
  signedIn: boolean
  name: string
  canHost: boolean
}

/** 大厅里的一行 */
export interface RoomSummary {
  roomId: string
  ownerName: string
  gameId: string
  phase: Phase
  players: number
  listed: boolean
  mine: boolean
}

export interface ApiError {
  error: string
}
