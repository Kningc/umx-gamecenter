import * as z from 'zod/mini'
import { type ClientMessage, MAX_NICKNAME } from './messages.ts'

const id = z.string().check(z.minLength(1), z.maxLength(40))

const schema = z.discriminatedUnion('t', [
  z.object({ id, t: z.literal('hello'), v: z.number(), nickname: z.string() }),
  z.object({ id, t: z.literal('room.sit') }),
  z.object({ id, t: z.literal('room.stand') }),
  z.object({ id, t: z.literal('room.ready'), ready: z.boolean() }),
  z.object({ id, t: z.literal('room.leave') }),
  z.object({
    id,
    t: z.literal('room.configure'),
    gameId: z.optional(z.string()),
    options: z.optional(z.record(z.string(), z.unknown())),
    listed: z.optional(z.boolean()),
  }),
  z.object({ id, t: z.literal('room.lock'), locked: z.boolean() }),
  z.object({ id, t: z.literal('room.kick'), memberId: z.int() }),
  z.object({ id, t: z.literal('room.start') }),
  z.object({ id, t: z.literal('room.again') }),
  z.object({ id, t: z.literal('game.act'), matchId: z.string(), action: z.unknown() }),
])

/** 只在服务器使用；格式不对返回 null。 */
export function parseClientMessage(raw: string): ClientMessage | null {
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    return null
  }
  const result = schema.safeParse(json)
  return result.success ? (result.data as ClientMessage) : null
}

/** 去掉控制字符和首尾空白，按字符（不是 UTF-16 单元）截断。 */
export function cleanNickname(raw: string): string {
  const text = raw
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
  return [...text].slice(0, MAX_NICKNAME).join('').trim() || '玩家'
}
