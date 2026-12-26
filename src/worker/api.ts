import { exports } from 'cloudflare:workers'
import type { Me } from '../protocol/http.ts'
import { canHost } from './auth/allowlist.ts'
import { finishGithubLogin, startGithubLogin } from './auth/github.ts'
import { createRoomId, isRoomId } from './auth/room-id.ts'
import { clearSessionCookie, isSignedIn, newGuest, readSession, sessionCookie } from './auth/session.ts'

function json(data: unknown, status = 200, headers: HeadersInit = {}): Response {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store', ...headers } })
}
const error = (status: number, code: string) => json({ error: code }, status)

/**
 * 不合格的请求只靠签名和配置拒绝：走到 RoomDO / LobbyDO 之前，
 * 必须已经确认过权限或房间号签名。
 */
export async function handleApi(request: Request, env: Env, defaultGameId: string): Promise<Response> {
  const url = new URL(request.url)
  // 线上只用 HTTPS，否则身份 Cookie 会明文传输；本地开发除外
  if (url.protocol === 'http:' && url.hostname !== 'localhost' && !url.hostname.endsWith('.localhost'))
    return error(403, 'https_only')
  const path = url.pathname.slice('/api'.length)
  const route = `${request.method} ${path}`

  // 写操作和 WebSocket 必须来自自己的页面
  const upgrade = request.headers.get('Upgrade')?.toLowerCase() === 'websocket'
  if ((request.method !== 'GET' || upgrade) && request.headers.get('Origin') !== url.origin)
    return error(403, 'bad_origin')

  const session = await readSession(request, env)

  switch (route) {
    case 'GET /me':
      return json({
        signedIn: session !== null && isSignedIn(session),
        name: session?.name ?? '',
        canHost: canHost(env, session),
      } satisfies Me)
    case 'GET /auth/github':
      return startGithubLogin(request, env)
    case 'GET /auth/github/callback':
      return finishGithubLogin(request, env)
    case 'POST /auth/logout':
      return json({ ok: true }, 200, { 'Set-Cookie': clearSessionCookie(request) })
    case 'GET /auth/dev':
      // 生产构建里这个条件恒为 false，整段连同模块都会被去掉
      if (import.meta.env.DEV) return (await import('./auth/dev-login.ts')).devLogin(request, env)
      return error(404, 'not_found')
  }

  const maintenance = env.MAINTENANCE === '1'

  if (path === '/rooms') {
    if (!canHost(env, session)) return error(403, 'not_allowed')
    const owner = session!
    const lobby = exports.LobbyDO.getByName('main')
    if (request.method === 'GET') return json({ rooms: await lobby.list(owner.playerId) })
    if (request.method !== 'POST') return error(405, 'bad_method')
    if (maintenance) return error(503, 'maintenance')

    const roomId = await createRoomId(env.SESSION_SECRET)
    const reserved = await lobby.reserve(roomId, { id: owner.playerId, name: owner.name }, defaultGameId)
    if (reserved !== 'ok') return error(429, reserved)
    try {
      await exports.RoomDO.getByName(roomId).init({ roomId, creatorId: owner.playerId, creatorName: owner.name })
    } catch (cause) {
      await lobby.remove(roomId)
      throw cause
    }
    return json({ roomId }, 201)
  }

  const [, roomId, action] = /^\/rooms\/([\w-]{1,64})(\/join|\/ws)?$/.exec(path) ?? []
  if (!roomId || !(await isRoomId(env.SESSION_SECRET, roomId))) return error(404, 'not_found')
  const room = exports.RoomDO.getByName(roomId)

  if (request.method === 'DELETE' && !action) {
    if (!session || !isSignedIn(session)) return error(403, 'not_allowed')
    const result = await room.closeRoom(session.playerId)
    if (result === 'gone') await exports.LobbyDO.getByName('main').remove(roomId)
    return result === 'forbidden' ? error(403, 'not_allowed') : json({ ok: true })
  }
  if (maintenance) return error(503, 'maintenance')

  if (request.method === 'POST' && action === '/join') {
    // 没有身份就发一个游客身份；房间是否还在，由连接时判断
    const cookie = session ? undefined : await sessionCookie(request, env, newGuest())
    return json({ ok: true }, 200, cookie ? { 'Set-Cookie': cookie } : {})
  }
  if (request.method === 'GET' && action === '/ws' && upgrade) {
    if (!session) return error(401, 'join_first')
    const headers = new Headers(request.headers)
    headers.delete('Cookie')
    headers.set('X-Player-Id', session.playerId)
    headers.set('X-Room-Id', roomId)
    return room.fetch(new Request(request.url, { headers }))
  }
  return error(404, 'not_found')
}
