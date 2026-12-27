import type { Card } from './cards.ts'
import { unoMeta } from './meta.ts'

/** 每一项的含义见 meta.ts 里的说明 */
export interface UnoOptions {
  /** 0 表示一局定胜负，否则是获胜所需的分数 */
  target: number
  turnSeconds: number
  stack: 'none' | 'same' | 'up' | 'color' | 'any'
  deflect: 'none' | 'reverse' | 'both'
  wild4: 'challenge' | 'free' | 'strict'
  playAfterPenalty: boolean
  draw: 'one' | 'five' | 'until'
  mustPlayDrawn: boolean
  mustPlay: boolean
  /** 0 表示不用喊 */
  unoPenalty: number
  lastCard: 'any' | 'colored' | 'numberOrDraw' | 'number'
  firstCard: 'effect' | 'plain' | 'number'
  reverseTwo: 'skip' | 'none'
}

/** 只接受 meta 里列出的值，其余一律用默认值 */
export function parseOptions(raw: unknown): UnoOptions {
  const given = (raw ?? {}) as Record<string, unknown>
  const entries = unoMeta.options.map((field) => {
    const value = given[field.key]
    return [field.key, field.choices.some((choice) => choice.value === value) ? value : field.default]
  })
  return Object.fromEntries(entries) as UnoOptions
}

export const DRAW_LIMIT: Record<UnoOptions['draw'], number> = { one: 1, five: 5, until: Number.POSITIVE_INFINITY }

/** 只剩这一张时，能不能用它结束 */
export function canFinishWith(card: Card, rule: UnoOptions['lastCard']): boolean {
  const { kind } = card.face
  switch (rule) {
    case 'any':
      return true
    case 'colored':
      return card.color !== null
    case 'numberOrDraw':
      return kind === 'number' || kind === 'draw2' || kind === 'wild4'
    case 'number':
      return kind === 'number'
  }
}

/** 被罚的人能不能出牌应对。只看规则，不看手牌：有没有选择的余地本身不能暴露他有什么牌。 */
export const canAnswerPenalty = (options: UnoOptions) => options.stack !== 'none' || options.deflect !== 'none'
