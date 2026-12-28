import { expect, it } from 'vitest'
import { parseSkin, SKINS } from './skins.ts'

it('记住选过的皮肤', () => {
  for (const { id } of SKINS) expect(parseSkin(id)).toBe(id)
})

it('没选过，或者选的皮肤已经没有了，就用夜场', () => {
  expect(parseSkin(null)).toBe('night')
  expect(parseSkin('space')).toBe('night')
})
