import { isDeepStrictEqual } from 'node:util'
import { describe, expect, it } from 'vitest'
import { createRng, type RngState } from './rng.ts'
import type { AnyGameRules, Rng } from './turn.ts'
import type { Seat, Viewer } from './types.ts'

export interface ContractOptions {
  /**
   * 防偷看：返回若干个“只有 viewer 不该知道的信息不同”的状态，例如对手换一手牌、牌堆换个顺序。
   * 测试会确认 viewer 看到的画面和原来完全一样。当前没有隐藏信息时返回空数组。
   */
  // biome-ignore lint/suspicious/noExplicitAny: 状态类型由各游戏决定
  hiddenVariants: (state: any, viewer: Viewer) => unknown[]
  /** 随机选一个操作；返回 null 表示这个座位暂时不动。默认用规则自带的 bot。 */
  pick?: (view: unknown, seat: Seat, rng: Rng) => unknown
  /** 用哪些房间选项，默认全部用默认值 */
  options?: Record<string, unknown>
  /** 每一步之后的额外检查，例如牌的总数不变 */
  invariant?: (state: unknown, seatCount: number) => void
  games?: number
  /** 用几个人玩，默认测最少和最多的人数 */
  seats?: number[]
  maxSteps?: number
}

type Input =
  | { kind: 'act'; seat: Seat; action: unknown; at: number }
  | { kind: 'leave'; seat: Seat; at: number }
  | { kind: 'timeout'; at: number }

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    Object.values(value).forEach(deepFreeze)
  }
  return value
}

/** 每个回合制游戏都要通过的通用测试。 */
export function testGameContract(rules: AnyGameRules, opts: ContractOptions): void {
  const { games = 60, maxSteps = 50_000 } = opts
  const pick = opts.pick ?? ((view, _seat, rng) => rules.bot?.(view, rng) ?? null)

  let variants = 0

  /** 传入 script 就重放，否则随机玩一局并记录 */
  const play = (seatCount: number, seed: number, script?: Input[]) => {
    const rng = createRng([seed, seatCount, 7, 1])
    const driver = createRng([seed, seatCount, 11, 1])
    const log: Input[] = []
    let now = 1_000
    const ctx = () => ({ now, rng })
    const options = rules.parseOptions(opts.options ?? {})

    const checkHidden = (state: unknown) => {
      const viewers: Viewer[] = ['spectator', ...Array.from({ length: seatCount }, (_, seat) => seat)]
      for (const viewer of viewers) {
        for (const variant of opts.hiddenVariants(state, viewer)) {
          variants++
          const original = rules.view(state, viewer)
          const changed = rules.view(variant, viewer)
          // 每一步都要比较，expect 太慢，只在不同时用它显示差异
          if (!isDeepStrictEqual(changed, original))
            expect(changed, `view 向 ${viewer} 泄露了隐藏信息`).toStrictEqual(original)
        }
      }
    }

    const check = (state: unknown) => {
      // 重放时只看最后的结果，不用再检查一遍
      if (!script) {
        const saved: unknown = JSON.parse(JSON.stringify(state))
        if (!isDeepStrictEqual(saved, state)) expect(saved, '状态必须能存成 JSON').toStrictEqual(state)
        opts.invariant?.(state, seatCount)
        checkHidden(state)
      }
      return deepFreeze(state)
    }

    let state = check(rules.setup({ seatCount, options }, ctx()).state)

    const apply = (input: Input): boolean => {
      now = input.at
      if (input.kind === 'act') {
        const before: RngState = rng.state()
        const result = rules.act(state, input.seat, input.action, ctx())
        if (!result.ok) {
          expect(rng.state(), '拒绝操作时不能消耗随机数').toEqual(before)
          return false
        }
        state = check(result.step.state)
      } else if (input.kind === 'timeout') {
        state = check(rules.timeout(state, ctx()).state)
        const next = rules.deadline(state)
        expect(rules.outcome(state) !== null || (next !== null && next > now), '超时后必须有进展').toBe(true)
      } else {
        state = check(rules.leave(state, input.seat, ctx()).state)
      }
      log.push(input)
      return true
    }

    if (script) {
      for (const input of script) expect(apply(input)).toBe(true)
      return { state, log }
    }

    const gone = new Set<Seat>()
    for (let step = 0; rules.outcome(state) === null; step++) {
      if (step > maxSteps) throw new Error(`${rules.id}：${seatCount} 人局走了 ${maxSteps} 步还没结束`)
      const roll = driver.int(100)
      const deadline = rules.deadline(state)
      expect(deadline, '进行中的对局必须有截止时间').not.toBeNull()
      if (roll < 4) {
        apply({ kind: 'timeout', at: Math.max(now, deadline!) })
        continue
      }
      const seat = driver.int(seatCount)
      if (gone.has(seat)) continue
      if (roll === 50 && gone.size === 0 && seed % 3 === 0) {
        gone.add(seat)
        apply({ kind: 'leave', seat, at: now })
        continue
      }
      const action = pick(rules.view(state, seat), seat, driver)
      if (action !== null) apply({ kind: 'act', seat, action, at: Math.min(now + 1, deadline!) })
    }
    expect(rules.deadline(state), '结束后不应再有截止时间').toBeNull()
    return { state, log }
  }

  describe(`${rules.id} 通用约定${opts.options ? ` ${JSON.stringify(opts.options)}` : ''}`, () => {
    const counts = opts.seats ?? [...new Set([rules.seats.min, rules.seats.max])]
    it.each(counts)('%i 人随机对局能结束，重放结果一致', { timeout: 30_000 }, (seatCount) => {
      for (let seed = 1; seed <= games; seed++) {
        const first = play(seatCount, seed)
        expect(play(seatCount, seed, first.log).state).toEqual(first.state)
      }
    })

    it('防偷看检查真的比较过隐藏信息', () => {
      expect(variants, 'hiddenVariants 从头到尾没有返回过任何状态').toBeGreaterThan(0)
    })

    it('选项和操作不信任输入', () => {
      for (const junk of [undefined, null, 1, 'x', [], {}, { type: 1 }, { type: '__proto__' }]) {
        expect(() => rules.parseOptions(junk)).not.toThrow()
        expect(rules.parseAction(junk)).toBeNull()
      }
    })
  })
}
