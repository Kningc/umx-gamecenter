import { sessionCookie } from './session.ts'

/** DEV_LOGIN_MARKER：只给本地开发用，构建检查会确认它不在生产代码里。 */
export async function devLogin(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url)
  if (!['localhost', '127.0.0.1'].includes(url.hostname)) return new Response(null, { status: 404 })
  const id = Number(url.searchParams.get('id') ?? 1)
  const session = { playerId: `gh:${id}`, name: `DEV_LOGIN_${id}` }
  return new Response(null, {
    status: 302,
    headers: { Location: '/', 'Set-Cookie': await sessionCookie(request, env, session) },
  })
}
