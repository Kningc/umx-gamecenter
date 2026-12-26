import { getCookie, makeCookie, type Session, sessionCookie } from './session.ts'
import { randomId, seal, toBase64Url, unseal } from './sign.ts'

interface Pending {
  state: string
  verifier: string
}

const TEN_MINUTES = 600
const callbackUrl = (request: Request) => new URL('/api/auth/github/callback', request.url).href

function redirect(location: string, cookies: string[] = []): Response {
  const headers = new Headers({ Location: location, 'Cache-Control': 'no-store' })
  for (const cookie of cookies) headers.append('Set-Cookie', cookie)
  return new Response(null, { status: 302, headers })
}

export async function startGithubLogin(request: Request, env: Env): Promise<Response> {
  if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) return redirect('/?login=not_configured')
  const pending: Pending = { state: randomId(24), verifier: randomId(32) }
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pending.verifier))
  const url = new URL('https://github.com/login/oauth/authorize')
  url.search = new URLSearchParams({
    client_id: env.GITHUB_CLIENT_ID,
    redirect_uri: callbackUrl(request),
    state: pending.state,
    code_challenge: toBase64Url(new Uint8Array(digest)),
    code_challenge_method: 'S256',
  }).toString()
  const token = await seal(env.SESSION_SECRET, 'oauth', pending, TEN_MINUTES)
  return redirect(url.href, [makeCookie(request, 'oauth', token, TEN_MINUTES)])
}

export async function finishGithubLogin(request: Request, env: Env): Promise<Response> {
  const clear = makeCookie(request, 'oauth', '', 0)
  const query = new URL(request.url).searchParams
  const code = query.get('code')
  const pending = await unseal<Pending>(env.SESSION_SECRET, 'oauth', getCookie(request, 'oauth'))
  if (!code || !pending || query.get('state') !== pending.state) return redirect('/?login=failed', [clear])

  try {
    const session = await fetchIdentity(request, env, code, pending.verifier)
    return redirect('/', [clear, await sessionCookie(request, env, session)])
  } catch (error) {
    console.error('GitHub 登录失败', error)
    return redirect('/?login=failed', [clear])
  }
}

/** 访问令牌只在这个函数里用一次，不保存。 */
async function fetchIdentity(request: Request, env: Env, code: string, verifier: string): Promise<Session> {
  const tokenResponse = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code,
      code_verifier: verifier,
      redirect_uri: callbackUrl(request),
    }),
  })
  const token = (await tokenResponse.json()) as { access_token?: string; error?: string }
  if (!token.access_token) throw new Error(`换取令牌失败：${token.error ?? tokenResponse.status}`)

  const userResponse = await fetch('https://api.github.com/user', {
    headers: {
      Authorization: `Bearer ${token.access_token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'game-center',
    },
  })
  if (!userResponse.ok) throw new Error(`读取用户失败：${userResponse.status}`)
  const user = (await userResponse.json()) as { id?: number; login?: string; name?: string | null }
  if (!Number.isInteger(user.id)) throw new Error('GitHub 没有返回用户 ID')
  return { playerId: `gh:${user.id}`, name: user.name || user.login || '' }
}
