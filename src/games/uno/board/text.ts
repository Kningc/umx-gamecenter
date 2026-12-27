import type { Card, Color, UnoView, UnoVisibleEvent } from '../rules.ts'

export const COLOR_NAMES: Record<Color, string> = { red: '红', yellow: '黄', green: '绿', blue: '蓝' }
export const COLOR_ORDER: Color[] = ['red', 'yellow', 'green', 'blue']

const KIND_NAMES = { skip: '跳过', reverse: '反转', draw2: '+2', wild: '万能牌', wild4: '万能 +4' }

export function cardName(card: Card): string {
  const face = card.face.kind === 'number' ? String(card.face.value) : KIND_NAMES[card.face.kind]
  return card.color ? `${COLOR_NAMES[card.color]} ${face}` : face
}

/** 按颜色、数字、功能牌、万能牌的顺序排，换手牌时位置才不会乱跳 */
export function sortHand(hand: readonly Card[]): Card[] {
  const kinds = ['number', 'skip', 'reverse', 'draw2', 'wild', 'wild4']
  const rank = (card: Card) => {
    const color = card.color ? COLOR_ORDER.indexOf(card.color) : COLOR_ORDER.length
    const value = card.face.kind === 'number' ? card.face.value : 0
    return (color * 10 + kinds.indexOf(card.face.kind)) * 1_000_000 + value * 1_000 + card.id
  }
  return [...hand].sort((a, b) => rank(a) - rank(b))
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
    case 'reshuffled':
      return '弃牌洗回了牌堆'
    case 'uno':
      return `${nameOf(event.seat)}喊了 UNO！`
    case 'caught':
      return `${nameOf(event.by)}抓到${nameOf(event.seat)}没喊 UNO`
    case 'challenged':
      return `${nameOf(event.seat)}质疑${event.guilty ? '成功' : '失败'}`
    case 'penaltyPassed':
      return `罚牌共 ${event.count} 张，轮到${nameOf(event.seat)}`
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

/** 轮到自己面对罚牌时，说清楚有哪些选择。不能超过两行，否则会挤动下面的手牌 */
export function penaltyStatus(phase: UnoView['phase'] & { kind: 'penalty' }, canAnswer: boolean, from: string): string {
  const answer = canAnswer ? '，亮着的牌能挡' : ''
  const challenge = phase.canChallenge ? '。觉得对方违规就质疑' : ''
  return `${from}罚你 ${phase.count} 张${answer}${challenge}`
}
