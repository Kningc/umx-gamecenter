import { fromBase64Url, hmac, randomId, sameBytes, toBase64Url } from './sign.ts'

// 房间号 = 9 字节随机数 + 9 字节签名，各编码成 12 个字符
const BYTES = 9
const CHARS = 12

async function signature(secret: string, random: string): Promise<Uint8Array> {
  return (await hmac(secret, 'room', random)).slice(0, BYTES)
}

export async function createRoomId(secret: string): Promise<string> {
  const random = randomId(BYTES)
  return random + toBase64Url(await signature(secret, random))
}

/** 只靠密钥判断是不是自己签发的，不碰存储。 */
export async function isRoomId(secret: string, roomId: string): Promise<boolean> {
  if (roomId.length !== CHARS * 2) return false
  const given = fromBase64Url(roomId.slice(CHARS))
  return given !== null && sameBytes(given, await signature(secret, roomId.slice(0, CHARS)))
}
