/** 失败时抛出带错误代码的 Error */
export async function api<T>(path: string, method = 'GET'): Promise<T> {
  let response: Response
  try {
    response = await fetch(`/api${path}`, { method })
  } catch {
    throw new Error('offline')
  }
  const body = (await response.json().catch(() => ({ error: 'offline' }))) as T & { error?: string }
  if (!response.ok) throw new Error(body.error ?? 'offline')
  return body
}

export const errorCode = (error: unknown) => (error instanceof Error ? error.message : 'offline')
