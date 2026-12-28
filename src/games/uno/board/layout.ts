/** 牌桌上的位置。x 从 -1（最左）到 1（最右），y 是占画面高度的比例 */
export interface Spot {
  x: number
  y: number
}

/** 除自己以外不超过这么多人时，头像大一些，还画出每个人的手牌 */
export const ROOMY_SEATS = 4

const SIDE_Y = 0.44
const TOP_Y = 0.085
const ROOMY: Record<number, Spot[]> = {
  1: [{ x: 0, y: TOP_Y }],
  2: [
    { x: -1, y: SIDE_Y },
    { x: 1, y: SIDE_Y },
  ],
  3: [
    { x: -1, y: SIDE_Y },
    { x: 0, y: TOP_Y },
    { x: 1, y: SIDE_Y },
  ],
  4: [
    { x: -1, y: SIDE_Y },
    { x: -0.4, y: TOP_Y },
    { x: 0.4, y: TOP_Y },
    { x: 1, y: SIDE_Y },
  ],
}

/** 人多时沿桌边坐：椭圆的中心高度、半高，以及宽和高的大致比例 */
const ARC = { centerY: 0.485, radiusY: 0.385, aspect: 2.2 }
const ARC_STEPS = 2000

/** 其他人坐在哪里。从自己的左手边开始，沿桌边顺时针坐到右手边 */
export function seatSpots(count: number): Spot[] {
  const roomy = ROOMY[count]
  if (roomy || count === 0) return roomy ?? []
  const at = (step: number): Spot => {
    const angle = Math.PI * (1 - step / ARC_STEPS)
    return { x: Math.cos(angle), y: ARC.centerY - ARC.radiusY * Math.sin(angle) }
  }
  // 按弧长平分。按角度平分的话，两头的人会挤在一起
  const lengths = [0]
  for (let step = 1; step <= ARC_STEPS; step++) {
    const a = at(step - 1)
    const b = at(step)
    lengths.push(lengths[step - 1]! + Math.hypot((b.x - a.x) * ARC.aspect * ARC.radiusY, b.y - a.y))
  }
  const total = lengths[ARC_STEPS]!
  return Array.from({ length: count }, (_, i) =>
    at(lengths.findIndex((length) => length >= (total * i) / (count - 1) - 1e-9)),
  )
}

export interface FanSlot {
  /** 离正中间几张牌，左边为负 */
  offset: number
  /** 角度 */
  angle: number
  /** 比中间低多少，单位和 board.css 的 --u 相同 */
  drop: number
}

const FAN = { stepAngle: 3.4, maxAngle: 12, maxDrop: 26 }

/** 手牌像拿在手里一样排成扇形。牌越多，每张之间的角度越小，整个扇形不会越来越弯 */
export function fan(count: number): FanSlot[] {
  const middle = (count - 1) / 2
  const widest = Math.min(FAN.maxAngle, FAN.stepAngle * middle)
  return Array.from({ length: count }, (_, i) => {
    const side = middle === 0 ? 0 : (i - middle) / middle
    return {
      offset: i - middle,
      angle: side * widest,
      drop: side ** 2 * FAN.maxDrop * (widest / FAN.maxAngle) ** 2,
    }
  })
}
