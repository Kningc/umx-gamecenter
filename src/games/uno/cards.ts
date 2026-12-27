export const COLORS = ['red', 'yellow', 'green', 'blue'] as const
/** 翻转牌组反面的颜色 */
export const DARK_COLORS = ['pink', 'orange', 'teal', 'violet'] as const
export type Color = (typeof COLORS)[number] | (typeof DARK_COLORS)[number]
export type Side = 'light' | 'dark'

export type Face =
  | { kind: 'number'; value: number }
  | { kind: 'skip' }
  | { kind: 'reverse' }
  | { kind: 'draw2' }
  | { kind: 'wild' }
  | { kind: 'wild4' }
  // 以下只在翻转牌组里有。正面是 +1 和万能 +2，反面是 +5、全员跳过和万能抽色
  | { kind: 'draw1' }
  | { kind: 'wild2' }
  | { kind: 'draw5' }
  | { kind: 'skipAll' }
  | { kind: 'wildColor' }
  | { kind: 'flip' }
export type Kind = Face['kind']

/** 罚牌的种类和张数。万能抽色不按张数，而是摸到指定颜色为止，这里的 1 表示摸一轮 */
export const PENALTY = { draw1: 1, draw2: 2, draw5: 5, wild2: 2, wild4: 4, wildColor: 1 } as const
export type PenaltyKind = keyof typeof PENALTY
export const isPenalty = (kind: Kind): kind is PenaltyKind => Object.hasOwn(PENALTY, kind)
/** 手里有当前颜色时不该出的万能牌，可以质疑 */
export const isPenaltyWild = (kind: Kind) => kind === 'wild4' || kind === 'wild2' || kind === 'wildColor'

/** 编号固定对应牌面，所以对手和牌堆里的编号绝不能发给客户端。 */
export interface Card {
  id: number
  /** 万能牌没有颜色 */
  color: Color | null
  face: Face
}

interface Recipe {
  colors: readonly Color[]
  /** 每色只有一张 */
  zero: boolean
  /** 每色两张 */
  actions: Kind[]
  /** 各四张 */
  wilds: Kind[]
}

function buildDeck({ colors, zero, actions, wilds }: Recipe, firstId: number): Card[] {
  const cards: Omit<Card, 'id'>[] = []
  const face = (kind: Kind) => ({ kind }) as Face
  for (const color of colors) {
    if (zero) cards.push({ color, face: { kind: 'number', value: 0 } })
    for (let copy = 0; copy < 2; copy++) {
      for (let value = 1; value <= 9; value++) cards.push({ color, face: { kind: 'number', value } })
      for (const kind of actions) cards.push({ color, face: face(kind) })
    }
  }
  for (let copy = 0; copy < 4; copy++) for (const kind of wilds) cards.push({ color: null, face: face(kind) })
  return cards.map((card, index) => ({ id: firstId + index, ...card }))
}

/** 经典 108 张。下标就是编号，状态里只存编号。 */
export const DECK: readonly Card[] = buildDeck(
  { colors: COLORS, zero: true, actions: ['skip', 'reverse', 'draw2'], wilds: ['wild', 'wild4'] },
  0,
)

/**
 * 翻转牌组两面各 112 张，编号分开。状态里存的是当前朝上那一面的编号，翻面时整个换成另一面的，
 * 所以规则不用关心现在是哪一面。
 */
export const FLIP_START: Record<Side, number> = { light: 1000, dark: 2000 }
export const FLIP_DECK: Record<Side, readonly Card[]> = {
  light: buildDeck(
    { colors: COLORS, zero: false, actions: ['skip', 'reverse', 'draw1', 'flip'], wilds: ['wild', 'wild2'] },
    FLIP_START.light,
  ),
  dark: buildDeck(
    {
      colors: DARK_COLORS,
      zero: false,
      actions: ['skipAll', 'reverse', 'draw5', 'flip'],
      wilds: ['wild', 'wildColor'],
    },
    FLIP_START.dark,
  ),
}

/** 两副牌时，第二副的编号接在后面 */
const cardIds = (deck: readonly Card[], decks: number): number[] =>
  Array.from({ length: deck.length * decks }, (_, index) => deck[0]!.id + index)
export const classicIds = (decks: number) => cardIds(DECK, decks)
export const flipIds = (side: Side, decks: number) => cardIds(FLIP_DECK[side], decks)

const ALL = new Map<number, Card>(
  [DECK, FLIP_DECK.light, FLIP_DECK.dark].flatMap((deck) =>
    [...deck, ...deck.map((card) => ({ ...card, id: card.id + deck.length }))].map((card) => [card.id, card] as const),
  ),
)

export function cardOf(id: number): Card {
  const card = ALL.get(id)
  if (!card) throw new RangeError(`没有编号为 ${id} 的牌`)
  return card
}

/** 牌面的排列次序，同样的牌面相同。用来排序时不会区分是哪一张 */
const FACE_RANK = new Map<number, number>()
for (const card of ALL.values()) {
  const { color, face } = card
  const same = [...ALL.values()].find((c) => c.color === color && JSON.stringify(c.face) === JSON.stringify(face))!
  FACE_RANK.set(card.id, same.id)
}
export const faceRank = (id: number) => FACE_RANK.get(id)!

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

const ACTION_POINTS: Record<Exclude<Kind, 'number' | 'wild'>, number> = {
  skip: 20,
  reverse: 20,
  draw2: 20,
  wild4: 50,
  draw1: 10,
  flip: 20,
  draw5: 20,
  skipAll: 30,
  wild2: 50,
  wildColor: 60,
}

/** 留在手里时，算给赢家的分数 */
export function pointsOf(card: Card): number {
  const { face } = card
  if (face.kind === 'number') return face.value
  // 说明书里，翻转牌组的变色比经典的少 10 分
  if (face.kind === 'wild') return card.id >= FLIP_START.light ? 40 : 50
  return ACTION_POINTS[face.kind]
}
