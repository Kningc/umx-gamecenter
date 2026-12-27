import { testGameContract } from '../../engine/testkit.ts'
import { unoRules as rules } from './rules.ts'
import { hiddenVariants, invariant, randomCombos, randomPlayer } from './testkit.ts'

// 接着 combos-1.test.ts 的后一半，再加一个计分赛制

for (const [i, combo] of randomCombos(16).slice(8).entries())
  testGameContract(rules, {
    pick: randomPlayer,
    hiddenVariants,
    invariant,
    games: 3,
    options: i === 0 ? { ...combo, target: 200 } : combo,
  })
