import type { Card, CardBack, Color, Side, UnoView, UnoVisibleEvent } from '../rules.ts'

export const COLOR_NAMES: Record<Color, string> = {
  red: '红',
  yellow: '黄',
  green: '绿',
  blue: '蓝',
  pink: '粉',
  orange: '橙',
  teal: '青',
  violet: '紫',
}
const LIGHT_COLORS: Color[] = ['red', 'yellow', 'green', 'blue']
const DARK_COLORS: Color[] = ['pink', 'orange', 'teal', 'violet']
/** 现在能选的颜色，按固定的顺序 */
export const colorsOf = (side: Side | null): Color[] => (side === 'dark' ? DARK_COLORS : LIGHT_COLORS)
export const SIDE_NAMES: Record<Side, string> = { light: '正面', dark: '反面' }

const KIND_NAMES = {
  skip: '跳过',
  reverse: '反转',
  draw2: '+2',
  wild: '万能牌',
  wild4: '万能 +4',
  draw1: '+1',
  wild2: '万能 +2',
  draw5: '+5',
  skipAll: '全员跳过',
  wildColor: '万能抽色',
  flip: '翻转',
}
const KIND_ORDER = [
  'number',
  ...Object.keys(KIND_NAMES).filter((kind) => !kind.startsWith('wild')),
  'wild',
  'wild2',
  'wild4',
  'wildColor',
]

export function cardName(card: CardBack): string {
  const face = card.face.kind === 'number' ? String(card.face.value) : KIND_NAMES[card.face.kind]
  return card.color ? `${COLOR_NAMES[card.color]} ${face}` : face
}

const COLOR_LIST = [...LIGHT_COLORS, ...DARK_COLORS]

/** 按颜色、数字、功能牌、万能牌的顺序排，换手牌时位置才不会乱跳 */
export function sortHand(hand: readonly Card[]): Card[] {
  const rank = (card: Card) => {
    const color = card.color ? COLOR_LIST.indexOf(card.color) : COLOR_LIST.length
    const value = card.face.kind === 'number' ? card.face.value : 0
    return (color * 20 + KIND_ORDER.indexOf(card.face.kind)) * 1_000_000 + value * 100_000 + card.id
  }
  return [...hand].sort((a, b) => rank(a) - rank(b))
}

const SHORT_NAME = 6

/** 写进句子里的昵称不能太长，否则后面更重要的内容就看不到了 */
export function shortName(nickname: string): string {
  // 按字拆，不会把表情切成两半
  const letters = Array.from(nickname)
  return letters.length > SHORT_NAME ? `${letters.slice(0, SHORT_NAME - 1).join('')}…` : nickname
}

/** 从自己的下一家开始，按座位顺序排。观战时从 0 号开始。 */
export function othersInOrder(seatCount: number, mySeat: number | null): number[] {
  if (mySeat === null) return Array.from({ length: seatCount }, (_, seat) => seat)
  return Array.from({ length: seatCount - 1 }, (_, i) => (mySeat + 1 + i) % seatCount)
}

/** 把事件写成一句话；不值得单独说的返回 null */
export function describe(event: UnoVisibleEvent, nameOf: (seat: number) => string): string | null {
  switch (event.type) {
    case 'roundStarted':
      return `第 ${event.round} 局开始，翻出${cardName(event.top)}`
    case 'played': {
      const { cards, color, jumped } = event
      const chose = cards.some((card) => card.color !== color) ? `，选了${COLOR_NAMES[color]}色` : ''
      const verb = jumped ? '抢出' : cards.length > 1 ? '一起出了' : '出了'
      return `${nameOf(event.seat)}${verb}${cards.map(cardName).join('、')}${chose}`
    }
    case 'swapped':
      return `${nameOf(event.seat)}和${nameOf(event.target)}换了手牌`
    case 'handsPassed':
      return '所有人把手牌传给了下家'
    case 'colorChosen':
      return `${nameOf(event.seat)}选了${COLOR_NAMES[event.color]}色`
    case 'drew': {
      const who = nameOf(event.seat)
      if (event.count === 0) return `没有牌可以摸了`
      const cards = event.cards?.length === 1 ? `：${cardName(event.cards[0]!)}` : ''
      return `${who}摸了 ${event.count} 张${cards}`
    }
    case 'skipped':
      return `${nameOf(event.seat)}被跳过`
    case 'reversed':
      return '方向反转'
    case 'skippedAll':
      return `其他人都被跳过，${nameOf(event.seat)}再出一张`
    case 'flipped':
      return `翻到${SIDE_NAMES[event.side]}，桌面是${cardName(event.top)}`
    case 'reshuffled':
      return '弃牌洗回了牌堆'
    case 'uno':
      return `${nameOf(event.seat)}喊了 UNO！`
    case 'caught':
      return `${nameOf(event.by)}抓到${nameOf(event.seat)}没喊 UNO`
    case 'challenged':
      return `${nameOf(event.seat)}质疑${event.guilty ? '成功' : '失败'}`
    case 'penaltyPassed':
      return `罚牌轮到${nameOf(event.seat)}${event.count > 1 ? `，共 ${event.count} 张` : ''}`
    case 'timedOut':
      return `${nameOf(event.seat)}超时了`
    case 'left':
      return `${nameOf(event.seat)}离开了`
    case 'finished':
      return `${nameOf(event.seat)}出完了，第 ${event.place} 名`
    case 'out':
      return `${nameOf(event.seat)}手牌太多，出局`
    case 'knockedOut':
      return `${nameOf(event.seat)}扣分到了，淘汰`
    case 'roundOver': {
      if (event.winner === null) return '谁都动不了，这一局结束'
      const points = event.points === null ? '' : `，得 ${event.points} 分`
      return `${nameOf(event.winner)}赢了这一局${points}`
    }
  }
}

type Penalty = Pick<UnoView['phase'] & { kind: 'penalty' }, 'count' | 'until' | 'canChallenge'>

/** 要摸多少：“摸 4 张”，或“摸到蓝色为止” */
export function penaltyAmount({ count, until }: Pick<Penalty, 'count' | 'until'>): string {
  if (!until) return `摸 ${count} 张`
  return count > 1 ? `摸到 ${count} 张${COLOR_NAMES[until]}色为止` : `摸到${COLOR_NAMES[until]}色为止`
}

/** 轮到自己面对罚牌时，说清楚有哪些选择。不能超过两行，否则会挡住桌子 */
export function penaltyStatus(phase: Penalty, canAnswer: boolean, from: string): string {
  const answer = canAnswer ? '，亮着的牌能挡' : ''
  const challenge = phase.canChallenge ? '。觉得对方违规就质疑' : ''
  return `${from}罚你${penaltyAmount(phase)}${answer}${challenge}`
}
