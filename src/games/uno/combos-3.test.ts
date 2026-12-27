import { testGameContract } from '../../engine/testkit.ts'
import { unoRules as rules } from './rules.ts'
import { hiddenVariants, invariant, randomCombos, randomPlayer } from './testkit.ts'

// 接着 combos-1.test.ts，再加上计分赛制

const scoring = { target: 200, scoring: 'knockout' }
for (const [i, combo] of randomCombos(18).slice(12, 18).entries()) {
  const seats = i === 1 ? [2, 10] : [2, 6]
  const options = i === 0 ? { ...combo, ...scoring } : combo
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
