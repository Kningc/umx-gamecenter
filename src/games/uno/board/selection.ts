import type { Color, UnoView } from '../rules.ts'
import { COLOR_NAMES, colorsOf, penaltyAmount } from './text.ts'

/** 点了牌但还没打出：正在挑一起出的牌、选颜色，或者选和谁换手牌 */
export interface Selection {
  /** 第一张是点的那张，它必须接得上 */
  cards: number[]
  /** 一起出的是同样的牌，还是顺子 */
  mode: 'same' | 'run'
  /** 选好了要一起出哪几张 */
  confirmed?: boolean
  color?: Color
}

export type Step = { kind: 'confirm' } | { kind: 'color'; colors: Color[] } | { kind: 'target'; optional: boolean }

/** 手里有当前颜色时出了会被质疑的牌，以及每张要摸几张；null 表示摸到指定颜色为止 */
const WILD_PENALTY = { wild4: 4, wild2: 2, wildColor: null }

type Options = Pick<UnoView, 'partners' | 'runs'>

const partnersOf = (view: Options, lead: number) => view.partners[lead] ?? []
const runOf = (view: Options, lead: number) => view.runs[lead] ?? []

/** 点一张牌：能一起出的默认全选，同样的牌优先于顺子 */
export function select(view: Options, lead: number, mode?: Selection['mode']): Selection {
  const partners = partnersOf(view, lead)
  const run = runOf(view, lead)
  const chosen = mode ?? (partners.length === 0 && run.length > 0 ? 'run' : 'same')
  const others = chosen === 'run' ? run.filter((id) => id !== lead) : partners
  return { cards: [lead, ...others], mode: chosen }
}

/** 同样的牌和顺子都能出时，可以换着选 */
export function otherMode(view: Options, { cards, mode, confirmed }: Selection): Selection['mode'] | null {
  const lead = cards[0]!
  if (confirmed || partnersOf(view, lead).length === 0 || runOf(view, lead).length === 0) return null
  return mode === 'run' ? 'same' : 'run'
}

/** 这张牌现在点了能加进来或去掉 */
export function canToggle(view: Options, { cards, mode, confirmed }: Selection, id: number): boolean {
  const lead = cards[0]!
  return !confirmed && id !== lead && (mode === 'run' ? runOf(view, lead) : partnersOf(view, lead)).includes(id)
}

/** 加进来或去掉一张。顺子要保持连着，所以会带上中间的，或去掉它外侧的；不够 3 张就只出点的那张 */
export function toggle(view: Options, selection: Selection, id: number): Selection {
  const { cards, mode } = selection
  const lead = cards[0]!
  const picked = cards.includes(id)
  if (mode === 'same') return { mode, cards: picked ? cards.filter((card) => card !== id) : [...cards, id] }

  const run = runOf(view, lead)
  const at = run.indexOf(id)
  const leadAt = run.indexOf(lead)
  const indexes = cards.map((card) => run.indexOf(card))
  let from = Math.min(...indexes)
  let to = Math.max(...indexes)
  if (at < leadAt) from = picked ? at + 1 : at
  else to = picked ? at - 1 : at
  if (to - from + 1 < 3) {
    if (picked) return { mode, cards: [lead] }
    // 刚从一张加起来，补足三张
    if (to + 1 < run.length) to++
    else from--
  }
  return { mode, cards: [lead, ...run.slice(from, to + 1).filter((card) => card !== lead)] }
}

/** 打出之前还差哪一步；都选好了返回 null */
export function nextStep(
  view: Options & Pick<UnoView, 'hand' | 'swaps' | 'side'>,
  { cards, mode, confirmed, color }: Selection,
): Step | null {
  const lead = cards[0]!
  if (!color) {
    const colors = new Set(cards.map((id) => view.hand.find((card) => card.id === id)?.color ?? null))
    const palette = colorsOf(view.side)
    if (colors.has(null)) return { kind: 'color', colors: palette }
    if (colors.size > 1) return { kind: 'color', colors: palette.filter((c) => colors.has(c)) }
  }
  if (!confirmed && (partnersOf(view, lead).length > 0 || runOf(view, lead).length > 0)) return { kind: 'confirm' }
  // 一次出完就赢了；顺子里的 7 和 0 也不换
  const inRun = mode === 'run' && cards.length > 1
  const swap = !inRun && cards.length < view.hand.length ? view.swaps[lead] : undefined
  return swap ? { kind: 'target', optional: swap === 'may' } : null
}

/** 不能超过两行，否则会挤动下面的手牌 */
export function stepStatus(view: UnoView, selection: Selection, step: Step): string {
  const { cards, mode, confirmed } = selection
  const lead = view.hand.find((card) => card.id === cards[0])
  const optional = !confirmed && (partnersOf(view, cards[0]!).length > 0 || runOf(view, cards[0]!).length > 0)
  const several = optional ? `出 ${cards.length} 张${mode === 'run' ? '顺子' : ''}，不想出的再点一下。` : ''
  switch (step.kind) {
    case 'confirm':
      return several
    case 'color':
      if (lead && lead.face.kind in WILD_PENALTY && view.wild4Risky && view.color) {
        const each = WILD_PENALTY[lead.face.kind as keyof typeof WILD_PENALTY]
        const amount = each === null ? '摸到你选的颜色为止' : penaltyAmount({ count: each * cards.length, until: null })
        return `你还有${COLOR_NAMES[view.color]}色牌，被质疑要${amount}。选颜色就打出`
      }
      return `${several}选颜色就打出`
    case 'target':
      return '点上面的人，和对方交换全部手牌'
  }
}
