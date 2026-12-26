const encoder = new TextEncoder()

export function toBase64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')
}

export function fromBase64Url(text: string): Uint8Array | null {
  if (!/^[\w-]*$/.test(text)) return null
  try {
    return Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0))
  } catch {
    return null
  }
}

export function randomId(bytes: number): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(bytes)))
}

/** purpose 把不同用途的签名隔开，避免拿一种凭证冒充另一种。 */
export async function hmac(secret: string, purpose: string, text: string): Promise<Uint8Array> {
  if (secret.length < 32) throw new Error('SESSION_SECRET 至少需要 32 个字符')
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ])
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(`${purpose}\n${text}`)))
}

export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!
  return diff === 0
}

/** 带过期时间的签名数据，用于 Cookie。 */
export async function seal(secret: string, purpose: string, data: unknown, ttlSeconds: number): Promise<string> {
  const body = toBase64Url(encoder.encode(JSON.stringify({ data, exp: Date.now() + ttlSeconds * 1000 })))
  return `${body}.${toBase64Url(await hmac(secret, purpose, body))}`
}

export async function unseal<T>(secret: string, purpose: string, token: string | undefined): Promise<T | null> {
  const [body, sig, extra] = token?.split('.') ?? []
  if (!body || !sig || extra !== undefined) return null
  const given = fromBase64Url(sig)
  if (!given || !sameBytes(given, await hmac(secret, purpose, body))) return null
  const { data, exp } = JSON.parse(new TextDecoder().decode(fromBase64Url(body)!)) as { data: T; exp: number }
  return Date.now() < exp ? data : null
}
