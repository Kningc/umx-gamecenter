import { expect, it } from 'vitest'
import { testGameContract } from '../../engine/testkit.ts'
import { unoRules as rules } from './rules.ts'
import { hiddenVariants, houseRules, invariant, randomCombos, randomPlayer } from './testkit.ts'

// 任何组合都要能玩、能结束、不泄露信息。比较慢，分成三个文件同时跑
// 每一步随机挑一个座位，大多数时候没轮到他；血战到底很长，所以步数上限要放宽
// 10 人局特别慢，每个文件只用一个组合跑

const combos = randomCombos(18)

it('随机组合覆盖了每一项的每个值', () => {
  const missing = houseRules.flatMap((o) =>
    o.choices.filter((c) => !combos.some((combo) => combo[o.key] === c.value)).map((c) => `${o.key}=${c.value}`),
  )
  expect(missing).toEqual([])
})

for (const [i, options] of combos.slice(0, 6).entries()) {
  const seats = i === 0 ? [2, 10] : [2, 6]
  testGameContract(rules, {
    pick: randomPlayer,
    hiddenVariants,
    invariant,
    games: 3,
    maxSteps: 300_000,
    seats,
    options,
  })
}
