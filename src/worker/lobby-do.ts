import { DurableObject, exports } from 'cloudflare:workers'
import type { RoomSummary } from '../protocol/http.ts'
import type { Phase } from '../protocol/messages.ts'

export const MAX_ROOMS_PER_OWNER = 2
export const MAX_ROOMS_PER_DAY = 100

export interface RoomUpdate {
  gameId: string
  phase: Phase
  players: number
  listed: boolean
}

type Row = {
  room_id: string
  owner_id: string
  owner_name: string
  game_id: string
  phase: string
  players: number
  listed: number
}

/** 房间登记处：建房把关和大厅列表。准确信息以房间自己为准。 */
export class LobbyDO extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS room (
        room_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, owner_name TEXT NOT NULL,
        game_id TEXT NOT NULL, phase TEXT NOT NULL, players INTEGER NOT NULL, listed INTEGER NOT NULL
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS daily (id INTEGER PRIMARY KEY CHECK (id = 1), day TEXT NOT NULL, created INTEGER NOT NULL);
    `)
  }

  /** 先登记再建房；返回 ok 才能继续。 */
  async reserve(
    roomId: string,
    owner: { id: string; name: string },
    gameId: string,
  ): Promise<'ok' | 'too_many_rooms' | 'daily_limit'> {
    if (this.ownedBy(owner.id).length >= MAX_ROOMS_PER_OWNER) {
      // 名额可能被已经消失的房间占着，核实一次
      await Promise.all(
        this.ownedBy(owner.id).map(async (id) => {
          if (!(await exports.RoomDO.getByName(id).exists())) this.remove(id)
        }),
      )
      if (this.ownedBy(owner.id).length >= MAX_ROOMS_PER_OWNER) return 'too_many_rooms'
    }
    const { sql } = this.ctx.storage
    const day = new Date().toISOString().slice(0, 10)
    const today =
      sql.exec<{ created: number }>('SELECT created FROM daily WHERE day = ?', day).toArray()[0]?.created ?? 0
    if (today >= MAX_ROOMS_PER_DAY) return 'daily_limit'
    sql.exec('INSERT OR REPLACE INTO daily VALUES (1, ?, ?)', day, today + 1)
    sql.exec("INSERT INTO room VALUES (?, ?, ?, ?, 'waiting', 0, 0)", roomId, owner.id, owner.name, gameId)
    return 'ok'
  }

  update(roomId: string, next: RoomUpdate): void {
    // 条件里带上变化判断，没变就不写
    this.ctx.storage.sql.exec(
      `UPDATE room SET game_id = ?1, phase = ?2, players = ?3, listed = ?4
       WHERE room_id = ?5 AND (game_id, phase, players, listed) IS NOT (?1, ?2, ?3, ?4)`,
      next.gameId,
      next.phase,
      next.players,
      next.listed ? 1 : 0,
      roomId,
    )
  }

  remove(roomId: string): void {
    this.ctx.storage.sql.exec('DELETE FROM room WHERE room_id = ?', roomId)
  }

  /** 选择在大厅显示的房间，加上自己开的房间 */
  list(playerId: string): RoomSummary[] {
    return this.ctx.storage.sql
      .exec<Row>('SELECT * FROM room WHERE listed = 1 OR owner_id = ?', playerId)
      .toArray()
      .map((r) => ({
        roomId: r.room_id,
        ownerName: r.owner_name,
        gameId: r.game_id,
        phase: r.phase as Phase,
        players: r.players,
        listed: !!r.listed,
        mine: r.owner_id === playerId,
      }))
  }

  private ownedBy(ownerId: string): string[] {
    return this.ctx.storage.sql
      .exec<{ room_id: string }>('SELECT room_id FROM room WHERE owner_id = ?', ownerId)
      .toArray()
      .map((r) => r.room_id)
  }
}
