import type { Session } from './session.ts'

/**
 * HOST_ALLOWLIST 形如 [{"id":123,"note":"小明"}]，id 是 GitHub 数字 ID。
 * 配置写错时谁都不能建房，而不是谁都能建。
 */
export function canHost(env: Env, session: Session | null): boolean {
  if (!session?.playerId.startsWith('gh:')) return false
  let list: unknown
  try {
    list = JSON.parse(env.HOST_ALLOWLIST)
  } catch {
    list = null
  }
  if (!Array.isArray(list)) {
    console.error('HOST_ALLOWLIST 不是合法的 JSON 数组')
    return false
  }
  return list.some(
    (entry: { id?: unknown } | null) => Number.isInteger(entry?.id) && `gh:${entry!.id}` === session.playerId,
  )
}
