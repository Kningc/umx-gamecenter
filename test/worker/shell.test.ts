import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CLOSE, PROTOCOL_VERSION } from '../../src/protocol/messages.ts'
import { EMPTY_ROOM_TTL, HOST_AWAY_TTL, MAX_CONNECTIONS } from '../../src/worker/room/room-shell.ts'
import { TestClient } from './client.ts'

async function newRoom() {
  const roomId = crypto.randomUUID()
  const stub = env.FAKE_ROOM.getByName(roomId)
  await stub.init({ roomId, creatorId: 'gh:1', creatorName: '房主' })
  return stub
}

/** 两人入座、准备并开局 */
async function playing() {
  const stub = await newRoom()
  const a = await TestClient.join(stub, 'gh:1', '甲')
  const b = await TestClient.join(stub, 'guest:b', '乙')
  await b.ok({ t: 'room.ready', ready: true })
  await a.ok({ t: 'room.start' })
  return { stub, a, b }
}

const later = (ms: number) => {
  const now = Date.now()
  vi.spyOn(Date, 'now').mockImplementation(() => now + ms)
}
afterEach(() => {
  vi.restoreAllMocks()
})

describe('进房', () => {
  it('第一个进来的人是房主，等待中自动入座', async () => {
    const stub = await newRoom()
    const a = await TestClient.join(stub, 'gh:1', '甲')
    const b = await TestClient.join(stub, 'guest:b', '乙')
    expect(b.room.hostId).toBe(a.room.you.memberId)
    expect(b.room.members.map((m) => [m.nickname, m.seat])).toEqual([
      ['甲', 0],
      ['乙', 1],
    ])
  })

  it('不泄露 playerId', async () => {
    const { a, b } = await playing()
    await a.ok({ t: 'room.lock', locked: true })
    expect(JSON.stringify([a.messages, b.messages])).not.toMatch(/gh:1|guest:b/)
  })

  it('同一玩家多开标签页只算一个人，全部断开才算离线', async () => {
    const stub = await newRoom()
    const a = await TestClient.join(stub, 'gh:1')
    const b1 = await TestClient.join(stub, 'guest:b')
    const b2 = await TestClient.join(stub, 'guest:b')
    expect(a.room.members).toHaveLength(2)
    b1.ws.close()
    await a.ok({ t: 'room.lock', locked: false })
    expect(a.room.members[1]!.online).toBe(true)
    b2.ws.close()
    await a.untilRoom((r) => !r.members[1]!.online)
  })

  it('没有 hello 不能操作；协议版本不符会被断开', async () => {
    const stub = await newRoom()
    const c = await TestClient.open(stub, 'guest:c')
    expect(await c.send({ t: 'room.sit' })).toBe('hello_first')
    expect(await c.send({ t: 'hello', v: PROTOCOL_VERSION + 1, nickname: 'x' })).toBe('client_outdated')
    expect((await c.untilClosed()).code).toBe(CLOSE.outdated)
  })

  it('不存在的房间说明原因后关闭，不写任何存储', async () => {
    const stub = env.FAKE_ROOM.getByName('nobody')
    const c = await TestClient.open(stub, 'guest:c')
    expect(await c.untilClosed()).toMatchObject({ code: CLOSE.gone, reason: 'room_gone' })
    await runInDurableObject(stub, async (_i, state) => {
      expect(
        state.storage.sql.exec("SELECT name FROM sqlite_master WHERE name NOT LIKE '\\_cf%' ESCAPE '\\'").toArray(),
      ).toEqual([])
      expect(await state.storage.getAlarm()).toBeNull()
    })
  })

  it('连接数有上限', async () => {
    const stub = await newRoom()
    for (let i = 0; i < MAX_CONNECTIONS; i++) await TestClient.open(stub, `guest:${i}`)
    const extra = await TestClient.open(stub, 'guest:extra')
    expect(await extra.untilClosed()).toMatchObject({ reason: 'room_full' })
  })

  it('锁定后新人进不来，原来的人能重连；被移出的人不能再进', async () => {
    const stub = await newRoom()
    const a = await TestClient.join(stub, 'gh:1')
    const b = await TestClient.join(stub, 'guest:b')
    await a.ok({ t: 'room.lock', locked: true })
    const c = await TestClient.open(stub, 'guest:c')
    expect(await c.send({ t: 'hello', v: PROTOCOL_VERSION, nickname: 'c' })).toBe('room_locked')
    b.ws.close()
    const b2 = await TestClient.join(stub, 'guest:b')

    await a.ok({ t: 'room.kick', memberId: b2.room.you.memberId })
    expect(await b2.untilClosed()).toMatchObject({ reason: 'kicked' })
    expect(a.room.members).toHaveLength(1)
    await a.ok({ t: 'room.lock', locked: false })
    const b3 = await TestClient.open(stub, 'guest:b')
    expect(await b3.send({ t: 'hello', v: PROTOCOL_VERSION, nickname: 'b' })).toBe('kicked')
  })
})

describe('房主', () => {
  it('只有房主能管理房间', async () => {
    const stub = await newRoom()
    const a = await TestClient.join(stub, 'gh:1')
    const b = await TestClient.join(stub, 'guest:b')
    for (const msg of [
      { t: 'room.lock', locked: true },
      { t: 'room.kick', memberId: a.room.you.memberId },
      { t: 'room.configure', gameId: 'small' },
      { t: 'room.start' },
      { t: 'room.again' },
    ])
      expect(await b.send(msg)).toBe('host_only')
  })

  it('房主离开后移交给最早进来的在线玩家', async () => {
    const stub = await newRoom()
    const a = await TestClient.join(stub, 'gh:1')
    const b = await TestClient.join(stub, 'guest:b')
    const c = await TestClient.join(stub, 'guest:c')
    b.ws.close()
    await c.untilRoom((r) => !r.members[1]!.online)
    await a.ok({ t: 'room.leave' })
    await c.untilRoom((r) => r.hostId === c.room.you.memberId)
  })

  it('房主刷新页面不丢房主；离线超过一分钟才移交', async () => {
    const stub = await newRoom()
    let a = await TestClient.join(stub, 'gh:1')
    const b = await TestClient.join(stub, 'guest:b')
    a.ws.close()
    await b.untilRoom((r) => !r.members[0]!.online)
    a = await TestClient.join(stub, 'gh:1')
    expect(a.room.hostId).toBe(a.room.you.memberId)
    a.ws.close()
    await b.untilRoom((r) => !r.members[0]!.online)
    later(HOST_AWAY_TTL + 1)
    await runDurableObjectAlarm(stub)
    await b.untilRoom((r) => r.hostId === b.room.you.memberId)
  })
})

describe('座位与换游戏', () => {
  it('换到座位更少的游戏时，多出来的人站起来，准备状态清空', async () => {
    const stub = await newRoom()
    const a = await TestClient.join(stub, 'gh:1')
    const b = await TestClient.join(stub, 'guest:b')
    const c = await TestClient.join(stub, 'guest:c')
    await b.ok({ t: 'room.ready', ready: true })
    await a.ok({ t: 'room.configure', gameId: 'small', options: { size: 2, junk: 1 } })
    expect(a.room).toMatchObject({ gameId: 'small', options: { size: 2 } })
    expect(a.room.members.map((m) => [m.seat, m.ready])).toEqual([
      [0, false],
      [1, false],
      [null, false],
    ])
    expect(await c.send({ t: 'room.sit' })).toBe('no_seat')
    expect(await a.send({ t: 'room.configure', gameId: 'constructor' })).toBe('no_game')
  })

  it('坐满时可以坐到离线玩家的位置', async () => {
    const stub = await newRoom()
    const a = await TestClient.join(stub, 'gh:1')
    await a.ok({ t: 'room.configure', gameId: 'small' })
    const b = await TestClient.join(stub, 'guest:b')
    b.ws.close()
    await a.untilRoom((r) => !r.members[1]!.online)
    const c = await TestClient.join(stub, 'guest:c')
    expect(c.room.members.map((m) => m.seat)).toEqual([0, null, 1])
  })

  it('人数不够或没准备好不能开局', async () => {
    const stub = await newRoom()
    const a = await TestClient.join(stub, 'gh:1')
    expect(await a.send({ t: 'room.start' })).toBe('need_players')
    await TestClient.join(stub, 'guest:b')
    expect(await a.send({ t: 'room.start' })).toBe('not_ready')
  })
})

describe('对局', () => {
  it('每个人收到自己的视角；中途进来的人观战，不能操作', async () => {
    const { stub, a, b } = await playing()
    const c = await TestClient.join(stub, 'guest:c')
    expect(c.room.you.matchSeat).toBeNull()
    await a.act({ do: 'x' })
    await vi.waitFor(() =>
      expect([a, b, c].map((p) => (p.game.view as { viewer: unknown }).viewer)).toEqual([0, 1, 'spectator']),
    )
    expect(await c.act({ do: 'x' })).toBe('not_playing')
  })

  it('重发同一条消息只处理一次', async () => {
    const { stub, a, b } = await playing()
    await a.act({ do: 'x' }, 'same')
    await evictDurableObject(stub)
    expect(await a.act({ do: 'x' }, 'same')).toBeNull()
    await b.act({ do: 'x' })
    expect(b.game.rev).toBe(2)
  })

  it('运行器出错时回滚到上一步，之后还能继续', async () => {
    const { a } = await playing()
    await a.act({ do: 'x' })
    expect(await a.act({ do: 'crash' })).toBe('internal_error')
    await a.act({ do: 'x' })
    expect(a.game.rev).toBe(2)
  })

  it('休眠后连接还在，对局继续', async () => {
    const { stub, a, b } = await playing()
    await a.act({ do: 'x' })
    await evictDurableObject(stub)
    expect(await b.act({ do: 'x' })).toBeNull()
    await a.until((m) => m.t === 'game.state' && m.rev === 2)
  })

  it('恢复失败时作废这一局，成员和连接都保留', async () => {
    const { stub, a, b } = await playing()
    await runInDurableObject(
      stub,
      (_i, state) => void state.storage.sql.exec(`UPDATE match SET data = '{"broken":true}'`),
    )
    await evictDurableObject(stub)
    expect(await a.act({ do: 'x' })).toBe('match_gone')
    await b.untilRoom((r) => r.phase === 'waiting' && r.notice === 'match_voided' && r.members.length === 2)
    await b.ok({ t: 'room.ready', ready: true })
    await a.ok({ t: 'room.start' })
    expect(a.room.notice).toBeNull()
  })

  it('到点会叫醒运行器；唤醒出错就作废，不会反复重试', async () => {
    const { stub, a } = await playing()
    await a.act({ do: 'wake', at: Date.now() + 5_000 })
    later(6_000)
    expect(await runDurableObjectAlarm(stub)).toBe(true)
    await a.act({ do: 'x' })
    expect(a.game.rev).toBe(12)

    await runInDurableObject(
      stub,
      (_i, state) =>
        void state.storage.sql.exec(`UPDATE match SET data = json_set(data, '$.count', 100, '$.wakeAt', 1)`),
    )
    await evictDurableObject(stub)
    await runInDurableObject(stub, (_i, state) => state.storage.setAlarm(Date.now() + 60_000))
    await runDurableObjectAlarm(stub)
    await a.untilRoom((r) => r.notice === 'match_voided')
  })

  it('离开的人通知运行器；断线不算离开', async () => {
    const { stub, a, b } = await playing()
    b.ws.close()
    await a.untilRoom((r) => !r.match!.seats[1]!.online)
    expect(a.room.match!.seats[1]!.left).toBe(false)
    const b2 = await TestClient.join(stub, 'guest:b')
    expect(b2.room.you.matchSeat).toBe(1)
    await b2.ok({ t: 'room.leave' })
    const c = await TestClient.join(stub, 'guest:c')
    expect(c.game.view).toEqual({ viewer: 'spectator', left: [1] })
    expect(c.room.match!.seats[1]!.left).toBe(true)
  })

  it('结束后可以再来一局，也可以换游戏', async () => {
    const { a, b } = await playing()
    expect(await a.send({ t: 'room.again' })).toBe('not_finished')
    await b.act({ do: 'finish' })
    await a.untilRoom((r) => r.phase === 'finished' && r.match?.result?.winners[0] === 1)
    expect(await a.act({ do: 'x' })).toBe('game_over')
    await a.ok({ t: 'room.again' })
    expect(a.room).toMatchObject({ phase: 'waiting', match: null })
    await a.ok({ t: 'room.configure', gameId: 'small' })
    await b.ok({ t: 'room.ready', ready: true })
    await a.ok({ t: 'room.start' })
    expect(a.room.phase).toBe('playing')
  })
})

describe('保护', () => {
  it('格式错误、过大和过快的消息', async () => {
    const stub = await newRoom()
    const a = await TestClient.join(stub, 'gh:1')
    a.ws.send('not json')
    await a.until((m) => m.t === 'error' && m.code === 'bad_message')
    for (let i = 0; i < 200; i++) a.ws.send('{}')
    expect((await a.untilClosed()).code).toBe(CLOSE.tooMuch)
    const b = await TestClient.join(stub, 'guest:b')
    b.ws.send('x'.repeat(9000))
    expect((await b.untilClosed()).code).toBe(1009)
  })

  it('全员离线半小时后清空；中途有人回来就不清', async () => {
    const stub = await newRoom()
    const a = await TestClient.join(stub, 'gh:1')
    later(EMPTY_ROOM_TTL + 1)
    await runDurableObjectAlarm(stub)
    expect(await stub.exists()).toBe(true)
    a.ws.close()
    await vi.waitFor(async () =>
      runInDurableObject(stub, (_i, s) =>
        expect(
          JSON.parse(s.storage.sql.exec<{ data: string }>('SELECT data FROM room').one().data).emptyAt,
        ).not.toBeNull(),
      ),
    )
    later(EMPTY_ROOM_TTL * 2 + 2)
    await runDurableObjectAlarm(stub)
    expect(await stub.exists()).toBe(false)
    await runInDurableObject(stub, async (_i, s) => expect(await s.storage.getAlarm()).toBeNull())
  })

  it('只有建房的人能从大厅关闭', async () => {
    const stub = await newRoom()
    const a = await TestClient.join(stub, 'gh:1')
    expect(await stub.closeRoom('gh:2')).toBe('forbidden')
    expect(await stub.closeRoom('gh:1')).toBe('ok')
    expect(await a.untilClosed()).toMatchObject({ code: CLOSE.gone })
    expect(await stub.closeRoom('gh:1')).toBe('gone')
  })
})
