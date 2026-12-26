import { describe, expect, it } from 'vitest'
import { createRng } from '../../engine/rng.ts'
import { testGameContract } from '../../engine/testkit.ts'
import { PICKS, type Pick, type RpsState, rpsRules as rules } from './rules.ts'

testGameContract(rules, {
  // 对手已经出手但还没揭晓时，换成别的手势，自己看到的应当不变
  hiddenVariants: (state: RpsState, viewer) =>
    PICKS.map((other) => ({ ...state, picks: state.picks.map((p, seat) => (p && seat !== viewer ? other : p)) })),
})

const ctx = (now = 0) => ({ now, rng: createRng([1, 2, 3, 4]) })
const start = (target = 3) => rules.setup({ seatCount: 2, options: { target } }, ctx()).state
const pick = (state: RpsState, seat: number, p: Pick) => {
  const result = rules.act(state, seat, { type: 'pick', pick: p }, ctx())
  if (!result.ok) throw new Error(result.code)
  return result.step
}

describe('猜拳规则', () => {
  it.each<[Pick, Pick, number[]]>([
    ['rock', 'scissors', [1, 0]],
    ['scissors', 'paper', [1, 0]],
    ['paper', 'rock', [1, 0]],
    ['rock', 'paper', [0, 1]],
    ['rock', 'rock', [0, 0]],
  ])('%s 对 %s', (a, b, scores) => {
    expect(pick(pick(start(), 0, a).state, 1, b).state.scores).toEqual(scores)
  })

  it('对手和观战者只知道出了手，看不到出的是什么', () => {
    const { state, events } = pick(start(), 0, 'rock')
    for (const viewer of [1, 'spectator'] as const) {
      const seen = JSON.stringify([rules.view(state, viewer), events.map((e) => rules.redact(e, viewer))])
      expect(seen).not.toContain('rock')
    }
    expect(rules.view(state, 0).myPick).toBe('rock')
    expect(rules.view(state, 1).picked).toEqual([true, false])
  })

  it('同一轮不能出两次', () => {
    const state = pick(start(), 0, 'rock').state
    expect(rules.act(state, 0, { type: 'pick', pick: 'paper' }, ctx())).toEqual({ ok: false, code: 'already_picked' })
  })

  it('超时没出手的人输掉这一轮', () => {
    expect(rules.timeout(pick(start(), 1, 'rock').state, ctx(15_000)).state.scores).toEqual([0, 1])
  })

  it('连续三轮没人出手就结束，没有赢家', () => {
    let state = start()
    for (let i = 0; i < 3; i++) state = rules.timeout(state, ctx(i * 15_000)).state
    expect(rules.outcome(state)?.winners).toEqual([])
  })

  it('离开的人判负，赢够轮数的人获胜', () => {
    expect(rules.outcome(rules.leave(start(), 0, ctx()).state)?.winners).toEqual([1])
    expect(rules.outcome(pick(pick(start(1), 0, 'rock').state, 1, 'scissors').state)?.winners).toEqual([0])
  })
})
