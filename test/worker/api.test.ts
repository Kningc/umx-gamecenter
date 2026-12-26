import { listDurableObjectIds, reset } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Me, RoomSummary } from '../../src/protocol/http.ts'
import { handleApi } from '../../src/worker/api.ts'
import { canHost } from '../../src/worker/auth/allowlist.ts'
import { createRoomId, isRoomId } from '../../src/worker/auth/room-id.ts'
import { sessionCookie } from '../../src/worker/auth/session.ts'
import { seal, unseal } from '../../src/worker/auth/sign.ts'
import { MAX_ROOMS_PER_DAY } from '../../src/worker/lobby-do.ts'
import { TestClient } from './client.ts'

const ORIGIN = 'https://game.test'
const SECRET = env.SESSION_SECRET

type Init = { method?: string; cookie?: string; origin?: string | null; upgrade?: boolean; env?: Partial<Env> }
async function call(path: string, init: Init = {}): Promise<Response> {
  const headers = new Headers()
  if (init.cookie) headers.set('Cookie', init.cookie)
  if (init.origin !== null) headers.set('Origin', init.origin ?? ORIGIN)
  if (init.upgrade) headers.set('Upgrade', 'websocket')
  const request = new Request(ORIGIN + path, { method: init.method ?? 'GET', headers, redirect: 'manual' })
  return handleApi(request, { ...env, ...init.env } as Env, 'rps')
}
const cookieOf = (r: Response) =>
  r.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ')
async function login(id: number): Promise<string> {
  return (await sessionCookie(new Request(ORIGIN), env, { playerId: `gh:${id}`, name: `用户${id}` })).split(';')[0]!
}
async function createRoom(cookie: string): Promise<string> {
  const r = await call('/api/rooms', { method: 'POST', cookie })
  expect(r.status).toBe(201)
  return ((await r.json()) as { roomId: string }).roomId
}
const awake = async () => [
  (await listDurableObjectIds(env.LOBBY_IDS)).length,
  (await listDurableObjectIds(env.ROOM_IDS)).length,
]

afterEach(async () => {
  vi.restoreAllMocks()
  await reset()
})

describe('签名', () => {
  it('篡改、换用途、换密钥、过期都无效', async () => {
    const token = await seal(SECRET, 'session', { a: 1 }, 60)
    expect(await unseal(SECRET, 'session', token)).toEqual({ a: 1 })
    expect(await unseal(SECRET, 'oauth', token)).toBeNull()
    expect(await unseal('x'.repeat(40), 'session', token)).toBeNull()
    for (const bad of [undefined, '', '.', 'a.b', `x${token}`, `${token}.x`, token.slice(0, -3)])
      expect(await unseal(SECRET, 'session', bad)).toBeNull()
    expect(await unseal(SECRET, 'session', await seal(SECRET, 'session', {}, -1))).toBeNull()
    await expect(seal('short', 'session', {}, 1)).rejects.toThrow('32')
  })

  it('房间号只认自己签发的', async () => {
    const id = await createRoomId(SECRET)
    expect(id).toHaveLength(24)
    expect(await isRoomId(SECRET, id)).toBe(true)
    const flipped = (id[0] === 'A' ? 'B' : 'A') + id.slice(1)
    for (const bad of [flipped, id.slice(0, 23), `${id}A`, 'A'.repeat(24), '中'.repeat(24)])
      expect(await isRoomId(SECRET, bad)).toBe(false)
  })
})

describe('谁能建房', () => {
  it('没登录、游客、不在白名单的人都不行，而且不唤醒任何 DO', async () => {
    const before = await awake()
    const roomId = await createRoomId(SECRET)
    const guest = cookieOf(await call(`/api/rooms/${roomId}/join`, { method: 'POST' }))
    for (const cookie of [undefined, guest, await login(99), 'session=forged', '__Host-session=eyJ9.AAAA']) {
      expect((await call('/api/rooms', { method: 'POST', cookie })).status).toBe(403)
      expect((await call('/api/rooms', { cookie })).status).toBe(403)
    }
    expect(await awake()).toEqual(before)
    // 对照：正常建房后确实能看到
    await createRoom(await login(1))
    expect((await awake())[1]).toBe(before[1]! + 1)
  })

  it('移出白名单立即生效；配置写错时谁都不能建', async () => {
    const cookie = await login(1)
    await createRoom(cookie)
    for (const HOST_ALLOWLIST of ['[]', '[{"id":2}]', '', 'oops', '{"id":1}', '[null,{"id":"1"}]'])
      expect((await call('/api/rooms', { method: 'POST', cookie, env: { HOST_ALLOWLIST } })).status).toBe(403)
    expect(canHost(env, { playerId: 'guest:1', name: '' })).toBe(false)
  })

  it('/me 如实反映权限', async () => {
    const me = async (cookie?: string) => (await call('/api/me', { cookie })).json() as Promise<Me>
    expect(await me()).toEqual({ signedIn: false, name: '', canHost: false })
    expect(await me(await login(1))).toEqual({ signedIn: true, name: '用户1', canHost: true })
    expect(await me(await login(99))).toMatchObject({ signedIn: true, canHost: false })
  })
})

describe('建房上限', () => {
  it('每人最多两个；关闭后释放名额，已消失的房间不占名额', async () => {
    const cookie = await login(1)
    const first = await createRoom(cookie)
    const second = await createRoom(cookie)
    expect((await call('/api/rooms', { method: 'POST', cookie })).status).toBe(429)
    await createRoom(await login(2))

    expect((await call(`/api/rooms/${first}`, { method: 'DELETE', cookie: await login(2) })).status).toBe(403)
    expect((await call(`/api/rooms/${first}`, { method: 'DELETE', cookie })).status).toBe(200)
    await createRoom(cookie)

    // 房间没了，但大厅没收到通知
    await exports.RoomDO.getByName(second).closeRoom('gh:1')
    await exports.LobbyDO.getByName('main').reserve(await createRoomId(SECRET), { id: 'gh:3', name: '' }, 'rps')
    await createRoom(cookie)
  })

  it('全站每天有上限', async () => {
    const lobby = exports.LobbyDO.getByName('main')
    const results = []
    for (let i = 0; i <= MAX_ROOMS_PER_DAY; i++)
      results.push(await lobby.reserve(`r${i}`, { id: `gh:${i + 1000}`, name: '' }, 'rps'))
    expect(results.at(-2)).toBe('ok')
    expect(results.at(-1)).toBe('daily_limit')
  })
})

describe('凭链接进房', () => {
  it('不登录就能进，并拿到游客身份；大厅能看到公开的房间', async () => {
    const host = await login(1)
    const roomId = await createRoom(host)
    const joined = await call(`/api/rooms/${roomId}/join`, { method: 'POST' })
    expect(joined.headers.get('Set-Cookie')).toMatch(
      /^__Host-session=.+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/,
    )
    const open = async (cookie: string) => {
      const response = await call(`/api/rooms/${roomId}/ws`, { cookie, upgrade: true })
      return TestClient.join({ fetch: async () => response }, '', '名字')
    }
    const a = await open(host)
    const b = await open(cookieOf(joined))
    expect(b.room.members).toHaveLength(2)
    expect(a.room.hostId).toBe(a.room.you.memberId)

    const list = async (id: number) =>
      ((await (await call('/api/rooms', { cookie: await login(id) })).json()) as { rooms: RoomSummary[] }).rooms
    await vi.waitFor(async () =>
      expect(await list(1)).toMatchObject([{ roomId, mine: true, players: 2, listed: false }]),
    )
    expect(await list(2)).toEqual([])
    await a.ok({ t: 'room.configure', listed: true })
    await vi.waitFor(async () => expect(await list(2)).toMatchObject([{ roomId, mine: false, ownerName: '用户1' }]))
  })

  it('伪造的链接被拒绝，不唤醒任何 DO', async () => {
    const cookie = await login(1)
    const before = await awake()
    for (const id of ['A'.repeat(24), 'abc', '../me', '%00'])
      for (const init of [{ method: 'POST' }, { upgrade: true }, { method: 'DELETE' }] as Init[]) {
        const suffix = init.upgrade ? '/ws' : init.method === 'POST' ? '/join' : ''
        expect((await call(`/api/rooms/${id}${suffix}`, { ...init, cookie })).status).toBe(404)
      }
    expect(await awake()).toEqual(before)
  })

  it('没有身份不能直接连接；身份请求头不能由客户端指定', async () => {
    const roomId = await createRoom(await login(1))
    expect((await call(`/api/rooms/${roomId}/ws`, { upgrade: true })).status).toBe(401)
    const request = new Request(`${ORIGIN}/api/rooms/${roomId}/ws`, {
      headers: { Origin: ORIGIN, Upgrade: 'websocket', Cookie: await login(2), 'X-Player-Id': 'gh:1' },
    })
    const c = await TestClient.join({ fetch: () => handleApi(request, env, 'rps') }, '', '冒充')
    const host = await TestClient.join(exports.RoomDO.getByName(roomId), 'gh:1')
    expect(host.room.you.memberId).not.toBe(c.room.you.memberId)
  })

  it('其他网站不能借用身份', async () => {
    const cookie = await login(1)
    const roomId = await createRoom(cookie)
    for (const origin of ['https://evil.test', null]) {
      expect((await call('/api/rooms', { method: 'POST', cookie, origin })).status).toBe(403)
      expect((await call(`/api/rooms/${roomId}/ws`, { cookie, origin, upgrade: true })).status).toBe(403)
    }
  })

  it('线上不接受 HTTP，本地开发可以', async () => {
    const status = async (url: string) => (await handleApi(new Request(url), env, 'rps')).status
    expect(await status('http://game.test/api/me')).toBe(403)
    expect(await status('http://game.test/api/auth/github')).toBe(403)
    expect(await status('http://localhost:5173/api/me')).toBe(200)
    expect(await status('http://friend.localhost:5173/api/me')).toBe(200)
  })

  it('维护开关拒绝建房和进房', async () => {
    const cookie = await login(1)
    const roomId = await createRoom(cookie)
    const off = { cookie, env: { MAINTENANCE: '1' } }
    expect((await call('/api/rooms', { ...off, method: 'POST' })).status).toBe(503)
    expect((await call(`/api/rooms/${roomId}/join`, { ...off, method: 'POST' })).status).toBe(503)
    expect((await call(`/api/rooms/${roomId}/ws`, { ...off, upgrade: true })).status).toBe(503)
  })
})

describe('GitHub 登录', () => {
  async function begin() {
    const r = await call('/api/auth/github')
    return { url: new URL(r.headers.get('Location')!), cookie: cookieOf(r) }
  }

  it('走完流程，只保留数字 ID 和名字', async () => {
    const { url, cookie } = await begin()
    expect(url.origin + url.pathname).toBe('https://github.com/login/oauth/authorize')
    expect(url.searchParams.get('scope')).toBeNull()
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (input) =>
        String(input).includes('access_token')
          ? Response.json({ access_token: 'gho_secret' })
          : Response.json({ id: 1, login: 'host', name: null }),
      )
    const done = await call(`/api/auth/github/callback?code=c&state=${url.searchParams.get('state')}`, { cookie })
    expect(done.headers.get('Location')).toBe('/')
    const sent = JSON.parse(fetchMock.mock.calls[0]![1]!.body as string) as { code_verifier: string }
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sent.code_verifier))
    expect(
      btoa(String.fromCharCode(...new Uint8Array(digest)))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=/g, ''),
    ).toBe(url.searchParams.get('code_challenge'))
    expect(await (await call('/api/me', { cookie: cookieOf(done) })).json()).toEqual({
      signedIn: true,
      name: 'host',
      canHost: true,
    })
    expect(atob(cookieOf(done).split('session=')[1]!.split('.')[0]!)).not.toContain('gho_')
  })

  it('state 不符、没有 Cookie 或 GitHub 出错都登录失败', async () => {
    const { url, cookie } = await begin()
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => Response.json({ error: 'bad_verification_code' }))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const state = url.searchParams.get('state')
    for (const [query, c] of [
      [`code=c&state=wrong`, cookie],
      [`code=c&state=${state}`, undefined],
      [`state=${state}`, cookie],
    ] as const)
      expect((await call(`/api/auth/github/callback?${query}`, { cookie: c })).headers.get('Location')).toBe(
        '/?login=failed',
      )
    expect(fetchMock).not.toHaveBeenCalled()
    const failed = await call(`/api/auth/github/callback?code=c&state=${state}`, { cookie })
    expect(failed.headers.get('Location')).toBe('/?login=failed')
    expect(cookieOf(failed)).not.toContain('session=')
  })

  it('假登录只在本机地址可用', async () => {
    expect((await call('/api/auth/dev?id=1')).status).toBe(404)
  })
})
