import { expect, it } from 'vitest'
import { cleanNickname, parseClientMessage } from './parse.ts'

it('只接受格式正确的消息', () => {
  expect(parseClientMessage('{"id":"1","t":"room.ready","ready":true}')).toEqual({
    id: '1',
    t: 'room.ready',
    ready: true,
  })
  for (const bad of [
    '',
    'null',
    '[]',
    '{"t":"room.sit"}',
    '{"id":"1","t":"nope"}',
    '{"id":"1","t":"room.ready","ready":1}',
    `{"id":"${'x'.repeat(41)}","t":"room.sit"}`,
  ])
    expect(parseClientMessage(bad)).toBeNull()
})

it('整理昵称', () => {
  expect(cleanNickname('  小\u0000明\u202e  哥 ')).toBe('小明 哥')
  expect(cleanNickname('   ')).toBe('玩家')
  expect([...cleanNickname('😀'.repeat(30))]).toHaveLength(16)
})
