import type { Outcome, Seat } from '../../engine/types.ts'
import type { Phase } from '../../protocol/messages.ts'

export interface RoomRecord {
  roomId: string
  creatorId: string
  creatorName: string
  hostId: number | null
  locked: boolean
  listed: boolean
  phase: Phase
  gameId: string
  options: Record<string, unknown>
  notice: 'match_voided' | null
  /** 所有人都离线的时刻 */
  emptyAt: number | null
  /** 房主离线的时刻 */
  hostAwayAt: number | null
}

export interface Member {
  id: number
  playerId: string
  nickname: string
  seat: Seat | null
  ready: boolean
  kicked: boolean
}

export interface MatchRecord {
  id: string
  gameId: string
  options: unknown
  /** 下标就是对局座位 */
  players: { memberId: number; nickname: string; left: boolean }[]
  result: Outcome | null
  /** 每个座位最近处理过的消息 id，用来识别重发 */
  acks: string[][]
  /** 运行器自己的存档，外壳不解析 */
  data: unknown
}

// 只能在末尾追加，不能改已经发布的语句
const MIGRATIONS = [
  `CREATE TABLE room (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL);
   CREATE TABLE member (id INTEGER PRIMARY KEY, player_id TEXT NOT NULL, nickname TEXT NOT NULL,
                        seat INTEGER, ready INTEGER NOT NULL, kicked INTEGER NOT NULL);
   CREATE TABLE match (id INTEGER PRIMARY KEY CHECK (id = 1), head TEXT NOT NULL, data TEXT NOT NULL);
   CREATE TABLE match_log (seq INTEGER PRIMARY KEY, match_id TEXT NOT NULL, at INTEGER NOT NULL, entry TEXT NOT NULL);`,
]

type MemberRow = { id: number; player_id: string; nickname: string; seat: number | null; ready: number; kicked: number }

/** RoomDO 的 SQLite 读写。建表推迟到真正建房时，不存在的房间不写任何东西。 */
export class RoomStore {
  private readonly sql: SqlStorage

  constructor(sql: SqlStorage) {
    this.sql = sql
  }

  /** 房间存在时顺便把表结构升到最新 */
  exists(): boolean {
    const found = this.sql
      .exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_version'")
      .toArray()
    if (found.length === 0) return false
    this.migrate()
    return true
  }

  create(): void {
    this.sql.exec('CREATE TABLE schema_version (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL)')
    this.sql.exec('INSERT INTO schema_version VALUES (1, 0)')
    this.migrate()
  }

  private migrate(): void {
    const { version } = this.sql.exec<{ version: number }>('SELECT version FROM schema_version').one()
    if (version >= MIGRATIONS.length) return
    for (const statement of MIGRATIONS.slice(version)) this.sql.exec(statement)
    this.sql.exec('UPDATE schema_version SET version = ?', MIGRATIONS.length)
  }

  loadRoom(): RoomRecord | null {
    const row = this.sql.exec<{ data: string }>('SELECT data FROM room').toArray()[0]
    return row ? (JSON.parse(row.data) as RoomRecord) : null
  }

  saveRoom(room: RoomRecord): void {
    this.sql.exec('INSERT OR REPLACE INTO room VALUES (1, ?)', JSON.stringify(room))
  }

  loadMembers(): Member[] {
    return this.sql
      .exec<MemberRow>('SELECT * FROM member ORDER BY id')
      .toArray()
      .map((r) => ({
        id: r.id,
        playerId: r.player_id,
        nickname: r.nickname,
        seat: r.seat,
        ready: !!r.ready,
        kicked: !!r.kicked,
      }))
  }

  saveMember(m: Member): void {
    this.sql.exec(
      'INSERT OR REPLACE INTO member VALUES (?, ?, ?, ?, ?, ?)',
      m.id,
      m.playerId,
      m.nickname,
      m.seat,
      m.ready ? 1 : 0,
      m.kicked ? 1 : 0,
    )
  }

  deleteMember(id: number): void {
    this.sql.exec('DELETE FROM member WHERE id = ?', id)
  }

  loadMatch(): MatchRecord | null {
    const row = this.sql.exec<{ head: string; data: string }>('SELECT head, data FROM match').toArray()[0]
    return row ? { ...(JSON.parse(row.head) as Omit<MatchRecord, 'data'>), data: JSON.parse(row.data) } : null
  }

  saveMatch({ data, ...head }: MatchRecord): void {
    this.sql.exec('INSERT OR REPLACE INTO match VALUES (1, ?, ?)', JSON.stringify(head), JSON.stringify(data ?? null))
  }

  deleteMatch(): void {
    this.sql.exec('DELETE FROM match')
  }

  log(matchId: string, at: number, entry: unknown): void {
    this.sql.exec('INSERT INTO match_log (match_id, at, entry) VALUES (?, ?, ?)', matchId, at, JSON.stringify(entry))
  }
}
