import type { Rng } from './turn.ts'

/** sfc32 的 128 位状态，可以直接存成 JSON。 */
export type RngState = [number, number, number, number]

export function randomSeed(): RngState {
  const [a, b, c, d] = crypto.getRandomValues(new Uint32Array(4))
  return [a!, b!, c!, d!]
}

export interface StatefulRng extends Rng {
  state(): RngState
}

export function createRng(initial: RngState): StatefulRng {
  let [a, b, c, d] = initial

  const next = (): number => {
    const t = (((a + b) | 0) + d) | 0
    d = (d + 1) | 0
    a = b ^ (b >>> 9)
    b = (c + (c << 3)) | 0
    c = (c << 21) | (c >>> 11)
    c = (c + t) | 0
    return t >>> 0
  }

  const int = (max: number): number => {
    if (!Number.isInteger(max) || max < 1 || max > 2 ** 32) throw new RangeError(`rng.int(${max})`)
    // 丢掉尾部不完整的一段，避免小数字概率偏高
    const limit = 2 ** 32 - (2 ** 32 % max)
    let x = next()
    while (x >= limit) x = next()
    return x % max
  }

  return {
    int,
    shuffle(items) {
      const out = [...items]
      for (let i = out.length - 1; i > 0; i--) {
        const j = int(i + 1)
        ;[out[i], out[j]] = [out[j]!, out[i]!]
      }
      return out
    },
    state: () => [a, b, c, d],
  }
}
