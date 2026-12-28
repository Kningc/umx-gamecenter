import { describe, expect, it } from 'vitest'
import { unoMeta } from '../meta.ts'
import { fan, seatSpots } from './layout.ts'

/** 设计尺寸，见 board.css：最窄的画面，人多时头像 38、昵称最宽 80 */
const HEIGHT = 390
const RADIUS = 314

const OTHERS = Array.from({ length: unoMeta.seats.max - 1 }, (_, i) => i + 1)

describe('座位', () => {
  it.each(OTHERS)('%i 个对手都有位置，左右对称，从左到右坐开', (count) => {
    const spots = seatSpots(count)
    expect(spots).toHaveLength(count)
    spots.forEach(({ x, y }, i) => {
      const mirror = spots[count - 1 - i]!
      expect(x).toBeCloseTo(-mirror.x)
      expect(y).toBeCloseTo(mirror.y)
      if (i > 0) expect(x).toBeGreaterThan(spots[i - 1]!.x)
    })
  })

  it.each(OTHERS)('%i 个对手互相不重叠，也不压到下面的手牌和按钮', (count) => {
    const spots = seatSpots(count).map(({ x, y }) => ({ x: x * RADIUS, y: y * HEIGHT }))
    spots.forEach((spot, i) => {
      expect(spot.y).toBeGreaterThan(20)
      expect(spot.y).toBeLessThan(200)
      const next = spots[i + 1]
      // 头像加昵称高约 60；横向错开一个昵称的宽度也算不重叠
      if (next) expect(Math.abs(next.x - spot.x) >= 80 || Math.abs(next.y - spot.y) >= 60).toBe(true)
    })
  })

  it('没有对手时不出错', () => {
    expect(seatSpots(0)).toEqual([])
  })
})

describe('扇形手牌', () => {
  it('只有一张时是正的', () => {
    expect(fan(1)).toEqual([{ offset: 0, angle: 0, drop: 0 }])
  })

  it('左右对称，中间最高，往两边越来越低', () => {
    const slots = fan(7)
    expect(slots.map((slot) => slot.offset)).toEqual([-3, -2, -1, 0, 1, 2, 3])
    expect(slots[3]).toEqual({ offset: 0, angle: 0, drop: 0 })
    expect(slots[0]!.angle).toBe(-slots[6]!.angle)
    expect(slots[0]!.drop).toBeGreaterThan(slots[1]!.drop)
    expect(slots[0]!.drop).toBe(slots[6]!.drop)
  })

  it('牌再多，扇形也不会越来越弯', () => {
    for (const count of [8, 20, 60]) {
      const edge = fan(count).at(-1)!
      expect(edge.angle).toBeLessThanOrEqual(12)
      expect(edge.drop).toBeLessThanOrEqual(26)
    }
  })
})
