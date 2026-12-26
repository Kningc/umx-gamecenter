import { describe, expect, it } from 'vitest'
import { createRng } from '../../engine/rng.ts'
import { testGameContract } from '../../engine/testkit.ts'
import type { Rng } from '../../engine/turn.ts'
import type { Seat, Viewer } from '../../engine/types.ts'
import { COLORS, type Color, cardOf, DECK, type Face, matches, pointsOf } from './cards.ts'
import { unoRules as rules, type UnoAction, type UnoEvent, type UnoState, type UnoView } from './rules.ts'

// ---- 通用约定：随机玩很多局 ----

/** 会忘喊 UNO、会乱质疑的随机玩家 */
function randomPlayer(raw: unknown, seat: Seat, rng: Rng): UnoAction | null {
  const view = raw as UnoView
  const color = COLORS[rng.int(4)]!
  if (view.exposed === seat && rng.int(2) === 0) return { type: 'uno' }
  if (view.exposed !== null && rng.int(3) === 0) return { type: 'catch' }
  if (view.turn !== seat) return rng.int(20) === 0 ? { type: 'draw' } : null
  switch (view.phase.kind) {
    case 'color':
      return { type: 'color', color }
    case 'challenge':
      return { type: rng.int(2) === 0 ? 'challenge' : 'accept' }
    case 'roundOver':
      return null
    default: {
      const card = view.playable[rng.int(Math.max(1, view.playable.length))]
      if (card !== undefined && rng.int(8) > 0) return { type: 'play', card, color, uno: rng.int(2) === 0 }
      return { type: view.phase.kind === 'drawn' ? 'pass' : 'draw' }
    }
  }
}

/** 把 viewer 看不到的牌打乱重发，张数不变；顺便翻转只有服务器知道的 guilty */
function hiddenVariants(state: UnoState, viewer: Viewer): UnoState[] {
  const pool = [...state.hands.flatMap((hand, seat) => (seat === viewer ? [] : hand)), ...state.drawPile].reverse()
  const hands = state.hands.map((hand, seat) => (seat === viewer ? hand : pool.splice(0, hand.length)))
  let phase = state.phase
  if (phase.kind === 'challenge') phase = { ...phase, guilty: !phase.guilty }
  if (phase.kind === 'drawn' && state.turn !== viewer) phase = { ...phase, card: hands[state.turn]![0]! }
  return [{ ...state, hands, drawPile: pool, phase }]
}

function invariant(raw: unknown): void {
  const s = raw as UnoState
  const all = [...s.drawPile, ...s.discard, ...s.hands.flat()]
  // 每一步都要跑，合成一次比较，比逐条 expect 快得多
  const broken = [
    (all.length !== 108 || new Set(all).size !== 108) && '牌少了、多了或重复',
    !s.result && s.left[s.turn] && '轮到了已经离开的人',
    !s.result && (s.color === null) !== (s.phase.kind === 'color') && '颜色和阶段对不上',
    s.exposed !== null && s.hands[s.exposed]!.length !== 1 && '可抓的人不止剩一张',
    s.phase.kind !== 'roundOver' && s.hands.some((h, seat) => !s.left[seat] && h.length === 0) && '出完牌却没有结束',
  ].filter(Boolean)
  if (broken.length > 0) expect.fail(broken.join('；'))
}

testGameContract(rules, { pick: randomPlayer, hiddenVariants, invariant, games: 25 })
testGameContract(rules, { pick: randomPlayer, hiddenVariants, invariant, games: 6, options: { target: 200 } })

// ---- 具体规则：直接摆出局面 ----

const T0 = 1_000_000
const ctx = (now = T0) => ({ now, rng: createRng([1, 2, 3, 4]) })

/** 'r5' 红 5，'gS' 绿跳过，'bR' 蓝反转，'y+2'，'W' 万能，'W4' 万能 +4 */
function parseCard(code: string): { color: Color | null; face: Face } {
  if (code === 'W') return { color: null, face: { kind: 'wild' } }
  if (code === 'W4') return { color: null, face: { kind: 'wild4' } }
  const color = COLORS.find((c) => c[0] === code[0])!
  const rest = code.slice(1)
  if (rest === 'S') return { color, face: { kind: 'skip' } }
  if (rest === 'R') return { color, face: { kind: 'reverse' } }
  if (rest === '+2') return { color, face: { kind: 'draw2' } }
  return { color, face: { kind: 'number', value: Number(rest) } }
}

/** 从 108 张里取出指定的牌，剩下的作为牌堆 */
function table(setup: { hands: string[]; top: string; draw?: string } & Partial<Omit<UnoState, 'hands'>>): UnoState {
  const rest = DECK.map((card) => card.id)
  const take = (code: string): number => {
    const want = JSON.stringify(parseCard(code))
    const at = rest.findIndex((id) => JSON.stringify({ color: cardOf(id).color, face: cardOf(id).face }) === want)
    if (at < 0) throw new Error(`没有更多的 ${code}`)
    return rest.splice(at, 1)[0]!
  }
  const { hands: handCodes, top, draw, ...override } = setup
  const hands = handCodes.map((codes) => codes.split(' ').filter(Boolean).map(take))
  const discard = [take(top)]
  const next = (draw ?? '').split(' ').filter(Boolean).map(take)
  const seats = hands.length
  return {
    options: { target: 0, turnSeconds: 30 },
    round: 1,
    dealer: seats - 1,
    scores: Array(seats).fill(0),
    hands,
    left: Array(seats).fill(false),
    // draw 里写在前面的先摸到
    drawPile: [...rest, ...next.reverse()],
    discard,
    color: cardOf(discard[0]!).color,
    direction: 1,
    turn: 0,
    phase: { kind: 'turn' },
    exposed: null,
    stuckTurns: 0,
    idleTimeouts: 0,
    misses: Array(seats).fill(0),
    deadline: T0 + 30_000,
    result: null,
    ...override,
  }
}

/** 找出手里的某张牌 */
function held(state: UnoState, seat: Seat, code: string): number {
  const want = JSON.stringify(parseCard(code))
  const id = state.hands[seat]!.find((i) => JSON.stringify({ color: cardOf(i).color, face: cardOf(i).face }) === want)
  if (id === undefined) throw new Error(`座位 ${seat} 没有 ${code}`)
  return id
}

function act(state: UnoState, seat: Seat, action: UnoAction, now = T0) {
  const result = rules.act(state, seat, action, ctx(now))
  if (!result.ok) throw new Error(result.code)
  return result.step
}
function play(state: UnoState, seat: Seat, code: string, extra: { color?: Color; uno?: boolean } = {}): UnoState {
  return act(state, seat, { type: 'play', card: held(state, seat, code), ...extra }).state
}
function errorOf(state: UnoState, seat: Seat, action: UnoAction): string | null {
  const result = rules.act(state, seat, action, ctx())
  return result.ok ? null : result.code
}
const counts = (state: UnoState) => state.hands.map((hand) => hand.length)

describe('牌组', () => {
  it('108 张，每种的数量正确', () => {
    const count = (test: (face: Face, color: Color | null) => boolean) =>
      DECK.filter((c) => test(c.face, c.color)).length
    expect(DECK).toHaveLength(108)
    expect(DECK.every((card, index) => card.id === index)).toBe(true)
    for (const color of COLORS) {
      expect(count((f, c) => c === color && f.kind === 'number' && f.value === 0)).toBe(1)
      for (let value = 1; value <= 9; value++)
        expect(count((f, c) => c === color && f.kind === 'number' && f.value === value)).toBe(2)
      for (const kind of ['skip', 'reverse', 'draw2']) expect(count((f, c) => c === color && f.kind === kind)).toBe(2)
    }
    expect([count((f) => f.kind === 'wild'), count((f) => f.kind === 'wild4')]).toEqual([4, 4])
  })

  it.each([
    ['r5', 'r9', true],
    ['b5', 'r5', true],
    ['b5', 'r9', false],
    ['bS', 'rS', true],
    ['bS', 'rR', false],
    ['b+2', 'r+2', true],
    ['W', 'r1', true],
    ['W4', 'r1', true],
  ])('%s 接 %s：%s', (card, top, expected) => {
    const make = (code: string) => ({ id: 0, ...parseCard(code) })
    expect(matches(make(card), make(top), make(top).color)).toBe(expected)
  })

  it('万能牌之后只看选定的颜色', () => {
    const wild = { id: 0, ...parseCard('W') }
    expect(matches({ id: 1, ...parseCard('g3') }, wild, 'green')).toBe(true)
    expect(matches({ id: 1, ...parseCard('r3') }, wild, 'green')).toBe(false)
  })

  it('分值：数字按面值，功能牌 20，万能牌 50', () => {
    expect(['r0', 'r7', 'rS', 'rR', 'r+2', 'W', 'W4'].map((c) => pointsOf({ id: 0, ...parseCard(c) }))).toEqual([
      0, 7, 20, 20, 20, 50, 50,
    ])
  })
})

describe('开局', () => {
  /** 换着种子开局，直到首张是想要的牌 */
  function dealUntil(kind: Face['kind'], seatCount: number) {
    for (let seed = 1; seed < 2_000; seed++) {
      const step = rules.setup(
        { seatCount, options: rules.parseOptions({}) },
        { now: T0, rng: createRng([seed, 5, 6, 7]) },
      )
      if (cardOf(step.state.discard[0]!).face.kind === kind) return step.state
    }
    throw new Error(`没有翻出 ${kind}`)
  }
  const afterDealer = (s: UnoState, steps: number) => (s.dealer + steps + s.hands.length) % s.hands.length

  it('每人 7 张；翻出数字牌时，庄家的下一家先出', () => {
    const s = dealUntil('number', 4)
    expect(counts(s)).toEqual([7, 7, 7, 7])
    expect(s.drawPile).toHaveLength(108 - 28 - 1)
    expect([s.turn, s.direction, s.phase.kind]).toEqual([afterDealer(s, 1), 1, 'turn'])
  })

  it('跳过：第一家被跳过', () => {
    const s = dealUntil('skip', 4)
    expect(s.turn).toBe(afterDealer(s, 2))
  })

  it('+2：第一家摸两张并失去回合', () => {
    const s = dealUntil('draw2', 4)
    expect(s.hands[afterDealer(s, 1)]).toHaveLength(9)
    expect(s.turn).toBe(afterDealer(s, 2))
  })

  it.each([2, 4])('反转：庄家先出，方向相反（%i 人）', (seatCount) => {
    const s = dealUntil('reverse', seatCount)
    expect([s.turn, s.direction]).toEqual([s.dealer, -1])
  })

  it('万能牌：第一家先选颜色，再由他出牌', () => {
    const s = dealUntil('wild', 4)
    const first = afterDealer(s, 1)
    expect([s.turn, s.phase.kind, s.color]).toEqual([first, 'color', null])
    expect(errorOf(s, first, { type: 'draw' })).toBe('bad_phase')
    const chosen = act(s, first, { type: 'color', color: 'green' }).state
    expect([chosen.turn, chosen.phase.kind, chosen.color]).toEqual([first, 'turn', 'green'])
  })

  it('首张永远不是万能 +4', () => {
    for (let seed = 1; seed <= 500; seed++) {
      const rng = createRng([seed, 9, 9, 9])
      const { state } = rules.setup({ seatCount: 2, options: rules.parseOptions({}) }, { now: T0, rng })
      expect(cardOf(state.discard[0]!).face.kind).not.toBe('wild4')
    }
  })

  it('庄家是随机的', () => {
    const dealers = Array.from({ length: 60 }, (_, i) => {
      const rng = createRng([i + 1, 3, 3, 3])
      return rules.setup({ seatCount: 3, options: rules.parseOptions({}) }, { now: T0, rng }).state.dealer
    })
    expect(new Set(dealers)).toEqual(new Set([0, 1, 2]))
  })
})

describe('出牌', () => {
  it('出牌后轮到下一家，颜色跟着变', () => {
    const s = play(table({ hands: ['b5 g1 g2', 'r1', 'r2'], top: 'r5' }), 0, 'b5')
    expect([s.turn, s.color, counts(s)]).toEqual([1, 'blue', [2, 1, 1]])
    expect(s.deadline).toBe(T0 + 30_000)
  })

  it('拒绝不合法的操作', () => {
    const s = table({ hands: ['b7 r1 W g1', 'r2 r3'], top: 'r5' })
    const card = (seat: Seat, code: string) => ({ type: 'play' as const, card: held(s, seat, code) })
    expect(errorOf(s, 1, card(1, 'r2'))).toBe('not_your_turn')
    expect(errorOf(s, 0, card(0, 'b7'))).toBe('card_not_match')
    expect(errorOf(s, 0, card(1, 'r2'))).toBe('no_such_card')
    expect(errorOf(s, 0, card(0, 'W'))).toBe('color_required')
    expect(errorOf(s, 0, { type: 'pass' })).toBe('bad_phase')
    expect(errorOf(s, 0, { type: 'accept' })).toBe('bad_phase')
    expect(errorOf(s, 0, { type: 'challenge' })).toBe('bad_phase')
    expect(errorOf(s, 0, { type: 'color', color: 'red' })).toBe('bad_phase')
  })

  it('跳过', () => {
    expect(play(table({ hands: ['rS r1 r2', 'r3', 'r4'], top: 'r5' }), 0, 'rS').turn).toBe(2)
  })

  it('反转：三人时改变方向，两人时等于跳过', () => {
    const three = play(table({ hands: ['rR r1 r2', 'r3', 'r4'], top: 'r5' }), 0, 'rR')
    expect([three.turn, three.direction]).toEqual([2, -1])
    expect(play(table({ hands: ['rR r1 r2', 'r3'], top: 'r5' }), 0, 'rR').turn).toBe(0)
  })

  it('三人局走掉一个后，反转也等于跳过', () => {
    const s = rules.leave(table({ hands: ['rR r1 r2', 'r3', 'r4'], top: 'r5' }), 1, ctx()).state
    expect(play(s, 0, 'rR').turn).toBe(0)
  })

  it('+2：下家摸两张并失去回合；不能叠加', () => {
    const s = play(table({ hands: ['r+2 r1 r2', 'b+2 r3', 'r4'], top: 'r5' }), 0, 'r+2')
    expect([s.turn, counts(s)]).toEqual([2, [2, 4, 1]])
  })

  it('万能牌：选定颜色', () => {
    const s = play(table({ hands: ['W r1 r2', 'r3', 'r4'], top: 'r5' }), 0, 'W', { color: 'blue' })
    expect([s.turn, s.color]).toEqual([1, 'blue'])
  })

  it('普通牌带的颜色不起作用', () => {
    expect(play(table({ hands: ['r1 r2 r3', 'r4'], top: 'r5' }), 0, 'r1', { color: 'blue' }).color).toBe('red')
  })
})

describe('摸牌', () => {
  it('有能出的牌也可以选择摸；摸到不能出的，直接轮到下家', () => {
    const s = act(table({ hands: ['r1 r2', 'r3'], top: 'r5', draw: 'b7' }), 0, { type: 'draw' }).state
    expect([s.turn, s.phase.kind, counts(s)]).toEqual([1, 'turn', [3, 1]])
  })

  it('摸到能出的，可以打出那一张，也可以留下，但不能改出别的', () => {
    const s = act(table({ hands: ['r1 g2', 'r3'], top: 'r5', draw: 'r9' }), 0, { type: 'draw' }).state
    expect([s.turn, s.phase]).toEqual([0, { kind: 'drawn', card: held(s, 0, 'r9') }])
    expect(errorOf(s, 0, { type: 'play', card: held(s, 0, 'r1') })).toBe('only_drawn_card')
    expect(errorOf(s, 0, { type: 'draw' })).toBe('bad_phase')
    expect(play(s, 0, 'r9').turn).toBe(1)
    const kept = act(s, 0, { type: 'pass' }).state
    expect([kept.turn, counts(kept)]).toEqual([1, [3, 1]])
  })

  it('牌堆空了，把弃牌洗回去，最上面那张留着', () => {
    const base = table({ hands: ['b1 b2', 'r3'], top: 'r5' })
    const top = base.discard[0]!
    const s = act({ ...base, discard: [...base.drawPile, top], drawPile: [] }, 0, { type: 'draw' })
    expect(s.events[0]).toEqual({ type: 'reshuffled' })
    expect(s.state.discard).toEqual([top])
    expect(s.state.hands[0]).toHaveLength(3)
  })

  it('牌全在手里、转一圈都没人能动时，结束这一局，手里分数最少的人赢', () => {
    const base = table({ hands: ['b1 b2', 'g9 g8', 'y1'], top: 'r5' })
    // 把剩下的牌都塞给 1 号，牌堆和弃牌堆都没有可摸的
    let s: UnoState = {
      ...base,
      hands: base.hands.map((h, i) => (i === 1 ? [...h, ...base.drawPile] : h)),
      drawPile: [],
    }
    for (const seat of [0, 1, 2]) {
      expect(s.result).toBeNull()
      s = act(s, seat, { type: 'draw' }).state
    }
    expect(s.result).toEqual({ winners: [2] })
  })
})

describe('万能 +4 和质疑', () => {
  const setup = (hand: string) => table({ hands: [`W4 ${hand}`, 'r3 r4', 'r6 r7'], top: 'r5' })

  it('接受：摸四张并失去回合', () => {
    const s = play(setup('b1 b2'), 0, 'W4', { color: 'green' })
    expect([s.turn, s.phase]).toEqual([1, { kind: 'challenge', by: 0, guilty: false }])
    expect(errorOf(s, 1, { type: 'play', card: held(s, 1, 'r3') })).toBe('bad_phase')
    expect(errorOf(s, 2, { type: 'challenge' })).toBe('not_your_turn')
    const done = act(s, 1, { type: 'accept' }).state
    expect([done.turn, done.color, counts(done)]).toEqual([2, 'green', [2, 6, 2]])
  })

  it('质疑成功：出牌的人摸四张，质疑的人正常出牌', () => {
    const s = act(play(setup('r1 b2'), 0, 'W4', { color: 'green' }), 1, { type: 'challenge' })
    expect(s.events).toContainEqual({ type: 'challenged', seat: 1, target: 0, guilty: true })
    expect([s.state.turn, s.state.phase.kind, s.state.color, counts(s.state)]).toEqual([1, 'turn', 'green', [6, 2, 2]])
  })

  it('质疑失败：质疑的人摸六张并失去回合', () => {
    const s = act(play(setup('b1 b2'), 0, 'W4', { color: 'green' }), 1, { type: 'challenge' }).state
    expect([s.turn, counts(s)]).toEqual([2, [2, 8, 2]])
  })

  it('只有同颜色才算违规；同数字、其他万能牌都不算', () => {
    const s = play(setup('b5 W'), 0, 'W4', { color: 'green' })
    expect(s.phase).toMatchObject({ guilty: false })
  })

  it('按打出之前的颜色判断，不是新选的颜色', () => {
    expect(play(setup('g1 b2'), 0, 'W4', { color: 'green' }).phase).toMatchObject({ guilty: false })
    expect(play(setup('r1 b2'), 0, 'W4', { color: 'red' }).phase).toMatchObject({ guilty: true })
  })

  it('质疑之前，谁都看不到是否违规；出牌的人自己知道有风险', () => {
    const before = setup('r1 b2')
    expect(rules.view(before, 0).wild4Risky).toBe(true)
    expect(rules.view(setup('b1 b2'), 0).wild4Risky).toBe(false)
    const s = play(before, 0, 'W4', { color: 'green' })
    for (const viewer of [0, 1, 2, 'spectator'] as const)
      expect(rules.view(s, viewer).phase).toEqual({ kind: 'challenge', by: 0 })
  })
})

describe('喊 UNO', () => {
  const setup = () => table({ hands: ['r1 b2', 'r3 r4', 'r6 r7'], top: 'r5' })

  it('出牌时一起喊，不会被抓', () => {
    const s = play(setup(), 0, 'r1', { uno: true })
    expect(s.exposed).toBeNull()
    expect(errorOf(s, 2, { type: 'catch' })).toBe('nobody_to_catch')
  })

  it('忘了喊：任何人都能抓，罚摸两张，只能抓一次，回合不变', () => {
    const s = play(setup(), 0, 'r1')
    expect(s.exposed).toBe(0)
    expect(errorOf(s, 0, { type: 'catch' })).toBe('nobody_to_catch')
    const caught = act(s, 2, { type: 'catch' })
    expect(caught.events).toContainEqual({ type: 'caught', seat: 0, by: 2 })
    expect([caught.state.turn, caught.state.deadline, counts(caught.state)]).toEqual([1, s.deadline, [3, 2, 2]])
    expect(errorOf(caught.state, 1, { type: 'catch' })).toBe('nobody_to_catch')
  })

  it('抢在别人之前自己补喊，不罚', () => {
    const s = act(play(setup(), 0, 'r1'), 0, { type: 'uno' }).state
    expect(errorOf(s, 1, { type: 'catch' })).toBe('nobody_to_catch')
    expect(errorOf(s, 0, { type: 'uno' })).toBe('no_uno')
  })

  it.each<[string, (s: UnoState) => UnoState]>([
    ['出牌', (s) => play(s, 1, 'r3')],
    ['摸牌', (s) => act(s, 1, { type: 'draw' }).state],
    ['超时', (s) => rules.timeout(s, ctx(s.deadline)).state],
  ])('下家%s之后就不能再抓', (_name, next) => {
    // 下家手里要多于两张，否则他自己也会变成可以被抓的人
    const s = table({ hands: ['r1 b2', 'r3 r4 r8', 'r6 r7'], top: 'r5' })
    expect(next(play(s, 0, 'r1')).exposed).toBeNull()
  })

  it('下家被跳过不算开始回合，仍然能抓', () => {
    const s = play(table({ hands: ['rS b2', 'r3 r4', 'r6 r7'], top: 'r5' }), 0, 'rS')
    expect([s.turn, s.exposed]).toEqual([2, 0])
    expect(counts(act(s, 1, { type: 'catch' }).state)).toEqual([3, 2, 2])
  })

  it('手里不止一张时喊不了', () => {
    expect(errorOf(setup(), 0, { type: 'uno' })).toBe('no_uno')
    expect(play(table({ hands: ['r1 b2 b3', 'r3'], top: 'r5' }), 0, 'r1', { uno: true }).exposed).toBeNull()
  })
})

describe('结束和计分', () => {
  it('出完就赢，得到其他人手里的分数', () => {
    const s = play(table({ hands: ['r1', 'r3 rS', 'W b9'], top: 'r5' }), 0, 'r1')
    expect(rules.outcome(s)).toEqual({ winners: [0], scores: [82, 0, 0] })
    expect(rules.deadline(s)).toBeNull()
    expect(errorOf(s, 1, { type: 'draw' })).toBe('game_over')
  })

  it('最后一张是 +2 或 +4，下家照样要摸，并计入分数', () => {
    const draw2 = play(table({ hands: ['r+2', 'r3', 'r4'], top: 'r5', draw: 'b9 b8' }), 0, 'r+2')
    expect(rules.outcome(draw2)?.scores).toEqual([3 + 4 + 9 + 8, 0, 0])
    const wild4 = play(table({ hands: ['W4', 'r3', 'r4'], top: 'r5', draw: 'b9 b8 b7 b6' }), 0, 'W4', { color: 'red' })
    expect(rules.outcome(wild4)?.scores).toEqual([3 + 4 + 30, 0, 0])
  })

  it('计分赛制：没到分数就开下一局，庄家轮换，分数累计', () => {
    const base = table({ hands: ['r1', 'W', 'W'], top: 'r5', options: { target: 200, turnSeconds: 30 } })
    const over = play(base, 0, 'r1')
    expect([over.result, over.phase, over.scores]).toEqual([
      null,
      { kind: 'roundOver', winner: 0, points: 100 },
      [100, 0, 0],
    ])
    expect(errorOf(over, 1, { type: 'draw' })).toBe('round_over')
    const next = rules.timeout(over, ctx(over.deadline)).state
    expect([next.round, next.dealer, next.scores, next.result]).toEqual([2, (base.dealer + 1) % 3, [100, 0, 0], null])
    expect(next.hands.every((hand) => hand.length >= 7)).toBe(true)
  })

  it('计分赛制：达到分数就获胜', () => {
    const base = table({
      hands: ['r1', 'W', 'W'],
      top: 'r5',
      scores: [100, 150, 0],
      options: { target: 200, turnSeconds: 30 },
    })
    expect(rules.outcome(play(base, 0, 'r1'))).toEqual({ winners: [0], scores: [200, 150, 0] })
  })
})

describe('超时', () => {
  it('开局后有人超时，不会改动任何人的分数', () => {
    const first = rules.setup({ seatCount: 3, options: rules.parseOptions({}) }, ctx()).state
    const s = rules.timeout(first, ctx(first.deadline)).state
    expect(s.misses.reduce((a, b) => a + b)).toBe(1)
    expect(s.scores).toEqual([0, 0, 0])
  })

  it('自动摸一张并跳过，摸到能出的也不代打，不影响分数', () => {
    const s = rules.timeout(table({ hands: ['r1 r2', 'r3'], top: 'r5', draw: 'r9' }), ctx(T0 + 30_000)).state
    expect([s.turn, s.phase.kind, counts(s), s.scores]).toEqual([1, 'turn', [3, 1], [0, 0]])
  })

  it('被 +4 时超时算接受；摸牌后超时算留下；等待选色时随机选', () => {
    const wild4 = play(table({ hands: ['W4 b1 b2', 'r3', 'r4'], top: 'r5' }), 0, 'W4', { color: 'red' })
    expect(counts(rules.timeout(wild4, ctx(wild4.deadline)).state)).toEqual([2, 5, 1])
    const drawn = act(table({ hands: ['b1', 'r3'], top: 'r5', draw: 'r9' }), 0, { type: 'draw' }).state
    expect(rules.timeout(drawn, ctx(drawn.deadline)).state).toMatchObject({ turn: 1, phase: { kind: 'turn' } })
    const color = rules.timeout(
      table({ hands: ['b1', 'r3'], top: 'W', phase: { kind: 'color' } }),
      ctx(T0 + 30_000),
    ).state
    expect([color.turn, color.phase.kind, COLORS.includes(color.color!)]).toEqual([0, 'turn', true])
  })

  it('连续两次超时后只等 5 秒，一操作就恢复', () => {
    const away = table({ hands: ['r1 r2 r8', 'r3 r4 r6'], top: 'r5', misses: [0, 2] })
    const s = play(away, 0, 'r1')
    expect(s.deadline).toBe(T0 + 5_000)
    const back = play(play(s, 1, 'r3'), 0, 'r2')
    expect([back.misses, back.deadline]).toEqual([[0, 0], T0 + 30_000])
  })

  it('整整两圈没人操作就结束，没有赢家；有人操作就重新计', () => {
    let s = table({ hands: ['b1', 'b2', 'b3'], top: 'r5' })
    for (let i = 0; i < 5; i++) s = rules.timeout(s, ctx(s.deadline)).state
    expect(s.result).toBeNull()
    expect(rules.outcome(rules.timeout(s, ctx(s.deadline)).state)?.winners).toEqual([])
    expect(act(s, s.turn, { type: 'draw' }).state.idleTimeouts).toBe(0)
  })
})

describe('中途离开', () => {
  it('手牌洗回牌堆；轮到他时换下一家', () => {
    const base = table({ hands: ['r1 r2', 'r3', 'r4'], top: 'r5' })
    const s = rules.leave(base, 0, ctx()).state
    expect([s.turn, counts(s), s.drawPile.length]).toEqual([1, [0, 1, 1], base.drawPile.length + 2])
    expect(rules.view(s, 1).handCounts).toEqual([null, 1, 1])
    expect(errorOf(s, 0, { type: 'draw' })).toBe('not_playing')
    expect(
      play(table({ hands: ['r1 r2', 'r3 b1', 'r4'], top: 'r5', turn: 1, left: [false, false, true] }), 1, 'r3').turn,
    ).toBe(0)
  })

  it('只剩一人时他获胜', () => {
    expect(rules.outcome(rules.leave(table({ hands: ['r1', 'r3'], top: 'r5' }), 0, ctx()).state)?.winners).toEqual([1])
  })

  it('打出 +4 的人走了，按接受处理；被 +4 的人走了，下一家正常开始', () => {
    const s = play(table({ hands: ['W4 r1 b2', 'r3', 'r4'], top: 'r5' }), 0, 'W4', { color: 'red' })
    expect(rules.leave(s, 0, ctx()).state).toMatchObject({ turn: 2, phase: { kind: 'turn' } })
    expect(counts(rules.leave(s, 0, ctx()).state)).toEqual([0, 5, 1])
    expect(counts(rules.leave(s, 1, ctx()).state)).toEqual([2, 0, 1])
  })

  it('该选颜色的人走了，由下一家选', () => {
    const s = rules.leave(table({ hands: ['b1', 'r3', 'r4'], top: 'W', phase: { kind: 'color' } }), 0, ctx()).state
    expect([s.turn, s.phase.kind]).toEqual([1, 'color'])
  })

  it('漏喊 UNO 的人走了，就没人可抓', () => {
    const s = rules.leave(play(table({ hands: ['r1 b2', 'r3', 'r4'], top: 'r5' }), 0, 'r1'), 0, ctx()).state
    expect(errorOf(s, 1, { type: 'catch' })).toBe('nobody_to_catch')
  })
})

describe('隐藏信息', () => {
  it('只有本人看到摸了什么，其他人只看到张数', () => {
    const { events } = act(table({ hands: ['b1', 'r3'], top: 'r5', draw: 'r9' }), 0, { type: 'draw' })
    const drew = events.find((e) => e.type === 'drew')!
    expect(rules.redact(drew, 0)).toMatchObject({
      count: 1,
      cards: [{ color: 'red', face: { kind: 'number', value: 9 } }],
    })
    for (const viewer of [1, 'spectator'] as const)
      expect(rules.redact(drew, viewer)).toEqual({ type: 'drew', seat: 0, reason: 'turn', count: 1, cards: null })
  })

  it('随机对局中，发给每个人的事件里都没有别人的牌', () => {
    let checked = 0
    for (let seed = 1; seed <= 30; seed++) {
      const rng = createRng([seed, 1, 1, 1])
      const driver = createRng([seed, 2, 2, 2])
      const check = (state: UnoState, events: UnoEvent[]) => {
        for (const viewer of [0, 1, 2, 'spectator'] as const) {
          const mine = new Set(viewer === 'spectator' ? [] : state.hands[viewer])
          const hidden = new Set([...state.hands.flat(), ...state.drawPile].filter((id) => !mine.has(id)))
          const seen = events.map((e) => rules.redact(e, viewer))
          for (const [, id] of JSON.stringify(seen).matchAll(/"id":(\d+)/g)) {
            checked++
            expect(hidden.has(Number(id))).toBe(false)
          }
        }
      }
      const first = rules.setup({ seatCount: 3, options: rules.parseOptions({}) }, { now: T0, rng })
      let state = first.state
      check(state, first.events)
      while (!state.result) {
        const seat = driver.int(3)
        const action = randomPlayer(rules.view(state, seat), seat, driver)
        const result = action && rules.act(state, seat, action, { now: T0, rng })
        if (!result?.ok) continue
        state = result.step.state
        check(state, result.step.events)
      }
    }
    expect(checked).toBeGreaterThan(1_000)
  })

  it('能出的牌和摸到的牌只告诉轮到的人', () => {
    const s = act(table({ hands: ['b1', 'r3'], top: 'r5', draw: 'r9' }), 0, { type: 'draw' }).state
    expect(rules.view(s, 0)).toMatchObject({
      phase: { kind: 'drawn', card: held(s, 0, 'r9') },
      playable: [held(s, 0, 'r9')],
    })
    expect(rules.view(s, 1)).toMatchObject({ phase: { kind: 'drawn', card: null }, playable: [] })
  })
})

describe('输入校验', () => {
  it('操作只保留认识的字段', () => {
    expect(rules.parseAction({ type: 'play', card: 3, color: 'red', uno: true, hack: 1 })).toEqual({
      type: 'play',
      card: 3,
      color: 'red',
      uno: true,
    })
    expect(rules.parseAction({ type: 'draw', card: 3 })).toEqual({ type: 'draw' })
    for (const bad of [
      { type: 'play' },
      { type: 'play', card: '3' },
      { type: 'play', card: 1.5 },
      { type: 'play', card: 1, color: 'pink' },
      { type: 'color' },
    ])
      expect(rules.parseAction(bad)).toBeNull()
    expect(errorOf(table({ hands: ['r1', 'r2'], top: 'r5' }), 0, { type: 'play', card: 9_999 })).toBe('no_such_card')
  })

  it('选项只接受列出的值', () => {
    expect(rules.parseOptions({ target: 500, turnSeconds: 15 })).toEqual({ target: 500, turnSeconds: 15 })
    expect(rules.parseOptions({ target: 1, turnSeconds: '30' })).toEqual({ target: 0, turnSeconds: 30 })
  })
})
