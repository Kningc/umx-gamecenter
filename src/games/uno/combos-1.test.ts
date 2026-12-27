import { expect, it } from 'vitest'
import { testGameContract } from '../../engine/testkit.ts'
import { unoRules as rules } from './rules.ts'
import { hiddenVariants, houseRules, invariant, randomCombos, randomPlayer } from './testkit.ts'

// 任何组合都要能玩、能结束、不泄露信息。比较慢，分成两个文件同时跑

const combos = randomCombos(16)

it('随机组合覆盖了每一项的每个值', () => {
  const missing = houseRules.flatMap((o) =>
    o.choices.filter((c) => !combos.some((combo) => combo[o.key] === c.value)).map((c) => `${o.key}=${c.value}`),
  )
  expect(missing).toEqual([])
})

for (const options of combos.slice(0, 8))
  testGameContract(rules, { pick: randomPlayer, hiddenVariants, invariant, games: 3, options })
