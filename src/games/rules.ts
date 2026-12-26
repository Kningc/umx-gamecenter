import type { AnyGameRules } from '../engine/turn.ts'
import { rpsRules } from './rps/rules.ts'
import { unoRules } from './uno/rules.ts'

/** 只给服务器用，不要在浏览器代码里引用。 */
export const turnRules: Readonly<Record<string, AnyGameRules>> = {
  uno: unoRules,
  rps: rpsRules,
}
