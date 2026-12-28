import { expect, it } from 'vitest'
import { unoMeta } from '../meta.ts'
import { AVATARS } from './avatars.ts'

it('坐满时每个人的头像都不一样', () => {
  expect(new Set(AVATARS).size).toBeGreaterThanOrEqual(unoMeta.seats.max)
})
