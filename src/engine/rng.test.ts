import { expect, it } from 'vitest'
import { createRng, randomSeed } from './rng.ts'

it('从保存的状态继续，结果一致', () => {
  const rng = createRng(randomSeed())
  rng.shuffle([1, 2, 3, 4, 5])
  const copy = createRng(JSON.parse(JSON.stringify(rng.state())))
  expect(Array.from({ length: 50 }, () => copy.int(108))).toEqual(Array.from({ length: 50 }, () => rng.int(108)))
})

it('分布大致均匀，洗牌不丢牌', () => {
  const rng = createRng([1, 2, 3, 4])
  const counts = Array<number>(6).fill(0)
  for (let i = 0; i < 60_000; i++) counts[rng.int(6)]!++
  for (const n of counts) expect(Math.abs(n - 10_000)).toBeLessThan(500)
  expect(rng.shuffle([1, 2, 3, 4, 5]).sort()).toEqual([1, 2, 3, 4, 5])
  expect(() => rng.int(0)).toThrow(RangeError)
})
