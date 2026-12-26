import { randomId, seal, unseal } from './sign.ts'

export interface Session {
  /** gh:<GitHub 数字 ID> 或 guest:<随机串> */
  playerId: string
  name: string
}

const DAY = 86_400
const TTL = { user: 30 * DAY, guest: 30 * DAY }

export function readCookie(request: Request, name: string): string | undefined {
  for (const part of request.headers.get('Cookie')?.split(';') ?? []) {
    const eq = part.indexOf('=')
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim()
  }
  return undefined
}

// 本地是 http，不能用 __Host- 前缀
const isHttps = (request: Request) => new URL(request.url).protocol === 'https:'
const cookieName = (request: Request, name: string) => (isHttps(request) ? `__Host-${name}` : name)

export function makeCookie(request: Request, name: string, value: string, maxAge: number): string {
  const secure = isHttps(request) ? '; Secure' : ''
  return `${cookieName(request, name)}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`
}

export function getCookie(request: Request, name: string): string | undefined {
  return readCookie(request, cookieName(request, name))
}

export function readSession(request: Request, env: Env): Promise<Session | null> {
  return unseal<Session>(env.SESSION_SECRET, 'session', getCookie(request, 'session'))
}

export async function sessionCookie(request: Request, env: Env, session: Session): Promise<string> {
  const ttl = isSignedIn(session) ? TTL.user : TTL.guest
  return makeCookie(request, 'session', await seal(env.SESSION_SECRET, 'session', session, ttl), ttl)
}

export const clearSessionCookie = (request: Request) => makeCookie(request, 'session', '', 0)

export const newGuest = (): Session => ({ playerId: `guest:${randomId(16)}`, name: '' })

export const isSignedIn = (session: Session) => session.playerId.startsWith('gh:')
