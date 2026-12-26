import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { exports } from 'cloudflare:workers'
import { afterEach, expect, it, vi } from 'vitest'
import { createRng, type RngState } from '../../src/engine/rng.ts'
import type { RpsState, RpsView } from '../../src/games/rps/rules.ts'
import { turnRules } from '../../src/games/rules.ts'
import { TestClient } from './client.ts'

// 真实的 RoomDO + 回合制运行器 + 猜拳
async function playing(target = 1) {
  const roomId = crypto.randomUUID()
  const stub = exports.RoomDO.getByName(roomId)
  await stub.init({ roomId, creatorId: 'gh:1', creatorName: '房主' })
  const a = await TestClient.join(stub, 'gh:1', '甲')
  const b = await TestClient.join(stub, 'guest:b', '乙')
  await a.ok({ t: 'room.configure', options: { target } })
  await b.ok({ t: 'room.ready', ready: true })
  await a.ok({ t: 'room.start' })
  return { stub, a, b }
}
const pick = (p: string) => ({ type: 'pick', pick: p })
const view = (c: TestClient) => c.game.view as RpsView

afterEach(() => {
  vi.restoreAllMocks()
})

it('从开局玩到结束，再来一局', async () => {
  const { a, b } = await playing()
  expect(await a.act(pick('rock'))).toBeNull()
  expect(await a.act(pick('paper'))).toBe('already_picked')
  expect(await a.act({ type: 'cheat' })).toBe('bad_action')
  await b.until((m) => m.t === 'game.state' && (m.view as RpsView).picked[0] === true)
  expect(JSON.stringify(b.messages)).not.toContain('rock')
  await b.act(pick('scissors'))
  await b.untilRoom((r) => r.phase === 'finished')
  expect(b.room.match!.result!.winners).toEqual([0])
  await a.ok({ t: 'room.again' })
  await b.ok({ t: 'room.ready', ready: true })
  await a.ok({ t: 'room.start' })
  expect(view(a).scores).toEqual([0, 0])
})

it('刷新页面回到原座位和原局面，休眠后也一样', async () => {
  const { stub, a, b } = await playing(3)
  await a.act(pick('rock'))
  a.ws.close()
  await b.untilRoom((r) => !r.match!.seats[0]!.online)
  await evictDurableObject(stub, { webSockets: 'close' })
  const a2 = await TestClient.join(stub, 'gh:1', '甲')
  const b2 = await TestClient.join(stub, 'guest:b', '乙')
  expect(a2.room.you.matchSeat).toBe(0)
  expect(view(a2).myPick).toBe('rock')
  expect(view(b2)).toMatchObject({ myPick: null, picked: [true, false] })
  await b2.act(pick('scissors'))
  expect(view(b2).scores).toEqual([1, 0])
})

it('到点自动结算；唤醒晚到时，先结算再处理新操作', async () => {
  const { stub, a } = await playing(3)
  await a.act(pick('rock'))
  let now = Date.now() + 16_000
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  await runDurableObjectAlarm(stub)
  await a.until((m) => m.t === 'game.state' && (m.view as RpsView).round === 2)
  expect(view(a).scores).toEqual([1, 0])

  now += 16_000
  await a.act(pick('rock'))
  expect(view(a)).toMatchObject({ round: 3, myPick: 'rock' })
})

it('发布后状态版本不符，对局作废', async () => {
  const { stub, a, b } = await playing()
  await runInDurableObject(
    stub,
    (_i, s) => void s.storage.sql.exec(`UPDATE match SET data = json_set(data, '$.version', 0)`),
  )
  await evictDurableObject(stub)
  expect(await a.act(pick('rock'))).toBe('match_gone')
  await b.untilRoom((r) => r.notice === 'match_voided')
})

it('用日志能重放出同样的局面；每次操作写入不超过 3 行', async () => {
  const { stub, a, b } = await playing(3)
  const written = () =>
    runInDurableObject(stub, (_i, s) => s.storage.sql.exec<{ n: number }>('SELECT count(*) n FROM match_log').one().n)
  const before = await written()
  await a.act(pick('rock'))
  await b.act(pick('paper'))
  await a.act(pick('paper'))
  expect((await written()) - before).toBe(3)

  await runInDurableObject(stub, (_i, s) => {
    const rows = s.storage.sql
      .exec<{ at: number; entry: string }>('SELECT at, entry FROM match_log ORDER BY seq')
      .toArray()
    const [start, ...rest] = rows.map((r) => ({ at: r.at, ...(JSON.parse(r.entry) as Record<string, never>) }))
    const rules = turnRules.rps!
    const { seed, seatCount, options } = start as unknown as { seed: RngState; seatCount: number; options: unknown }
    const rng = createRng(seed)
    let state = rules.setup({ seatCount, options }, { now: start!.at, rng }).state as RpsState
    for (const e of rest as unknown as { at: number; seat: number; action: unknown }[]) {
      const r = rules.act(state, e.seat, e.action, { now: e.at, rng })
      if (!r.ok) throw new Error(r.code)
      state = r.step.state as RpsState
    }
    const saved = JSON.parse(s.storage.sql.exec<{ data: string }>('SELECT data FROM match').one().data) as {
      state: RpsState
    }
    // 截止时间取决于调用时刻，日志时间和它可能差几毫秒
    expect({ ...state, deadline: 0 }).toEqual({ ...saved.state, deadline: 0 })

    // 存档覆盖写和追加日志各算一行，加上最多一次 alarm
    const match = s.storage.sql.exec<{ head: string; data: string }>('SELECT head, data FROM match').one()
    expect(
      s.storage.sql.exec('INSERT OR REPLACE INTO match VALUES (1, ?, ?)', match.head, match.data).rowsWritten,
    ).toBe(1)
    expect(s.storage.sql.exec("INSERT INTO match_log (match_id, at, entry) VALUES ('x', 0, '{}')").rowsWritten).toBe(1)
  })
})
