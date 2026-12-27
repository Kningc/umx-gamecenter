export const COLORS = ['red', 'yellow', 'green', 'blue'] as const
export type Color = (typeof COLORS)[number]

export type Face =
  | { kind: 'number'; value: number }
  | { kind: 'skip' }
  | { kind: 'reverse' }
  | { kind: 'draw2' }
  | { kind: 'wild' }
  | { kind: 'wild4' }

/** 编号固定对应牌面，所以对手和牌堆里的编号绝不能发给客户端。 */
export interface Card {
  id: number
  /** 万能牌没有颜色 */
  color: Color | null
  face: Face
}

function buildDeck(): Card[] {
  const cards: Omit<Card, 'id'>[] = []
  for (const color of COLORS) {
    cards.push({ color, face: { kind: 'number', value: 0 } })
    for (let copy = 0; copy < 2; copy++) {
      for (let value = 1; value <= 9; value++) cards.push({ color, face: { kind: 'number', value } })
      for (const kind of ['skip', 'reverse', 'draw2'] as const) cards.push({ color, face: { kind } })
    }
  }
  for (let copy = 0; copy < 4; copy++) {
    cards.push({ color: null, face: { kind: 'wild' } }, { color: null, face: { kind: 'wild4' } })
  }
  return cards.map((card, id) => ({ id, ...card }))
}

/** 经典 108 张。下标就是编号，状态里只存编号。 */
export const DECK: readonly Card[] = buildDeck()
/** 两副牌时，第二副的编号接在后面 */
const ALL: readonly Card[] = [...DECK, ...DECK.map((card) => ({ ...card, id: card.id + DECK.length }))]

export const cardIds = (decks: number): number[] => ALL.slice(0, DECK.length * decks).map((card) => card.id)

export function cardOf(id: number): Card {
  const card = ALL[id]
  if (!card) throw new RangeError(`没有编号为 ${id} 的牌`)
  return card
}

export const isWild = (card: Card) => card.color === null

/** 能不能接在这张牌上。万能牌总是可以，+4 是否合规由质疑来裁定。 */
export function matches(card: Card, top: Card, color: Color | null): boolean {
  if (isWild(card) || card.color === color) return true
  if (card.face.kind === 'number' && top.face.kind === 'number') return card.face.value === top.face.value
  return card.face.kind === top.face.kind && card.face.kind !== 'number'
}

const sameFace = (a: Card, b: Card) =>
  a.face.kind === b.face.kind && (a.face.kind !== 'number' || b.face.kind !== 'number' || a.face.value === b.face.value)

/** 一模一样：颜色和数字（或符号）都相同 */
export const identical = (a: Card, b: Card) => a.color === b.color && sameFace(a, b)

/** 能不能和 lead 一次打出 */
export function goesWith(lead: Card, other: Card, rule: 'one' | 'pair' | 'number' | 'symbol'): boolean {
  switch (rule) {
    case 'one':
      return false
    case 'pair':
      return identical(lead, other)
    case 'number':
      return lead.face.kind === 'number' && sameFace(lead, other)
    case 'symbol':
      return sameFace(lead, other)
  }
}

/** 留在手里时，算给赢家的分数 */
export function pointsOf(card: Card): number {
  if (card.face.kind === 'number') return card.face.value
  return isWild(card) ? 50 : 20
}
