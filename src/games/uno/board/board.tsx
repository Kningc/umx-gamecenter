import { useEffect, useRef, useState } from 'react'
import { Countdown } from '../../../client/ui/countdown.tsx'
import type { BoardProps } from '../../../engine/turn.ts'
import type { Card, Color, UnoAction, UnoView, UnoVisibleEvent } from '../rules.ts'
import { CardFace } from './card.tsx'
import { COLOR_NAMES, COLOR_ORDER, cardName, describe, othersInOrder, penaltyStatus, sortHand } from './text.ts'
import './board.css'

type Props = BoardProps<UnoView, UnoAction, UnoVisibleEvent>

const LOG_LINES = 3

/** 点了牌但还没打出：正在挑一起出的牌、选颜色，或者选和谁换手牌 */
interface Selection {
  /** 第一张是点的那张，它必须接得上 */
  cards: number[]
  /** 选好了要一起出哪几张 */
  confirmed?: boolean
  color?: Color
}

export default function UnoBoard({ view, events, seats, mySeat, pending, serverNow, act }: Props) {
  const [chosen, setChosen] = useState<Selection | null>(null)
  /** 出倒数第二张之前先按下“喊 UNO” */
  const [callUno, setCallUno] = useState(false)
  const nameOf = (seat: number) => (seat === mySeat ? '你' : (seats[seat]?.nickname ?? '有人'))
  const { lines, fresh } = useLog(events, nameOf, mySeat, view.hand)

  const playing = mySeat !== null && !seats[mySeat]?.left
  const { phase } = view
  const myTurn = mySeat !== null && view.turn === mySeat && view.deadline !== null && phase.kind !== 'roundOver'
  const hand = sortHand(view.hand)
  const usable = (id: number) => view.playable.includes(id) || view.jumpable.includes(id)
  // 选到一半，局面可能因为别人抢牌、超时而变了，那就不算数
  const stillValid =
    chosen !== null && usable(chosen.cards[0]!) && chosen.cards.every((id) => hand.some((c) => c.id === id))
  const selection = stillValid ? chosen : null
  const step = selection && nextStep(view, selection)
  const canCallUno =
    view.options.unoPenalty > 0 &&
    hand.length - (selection?.cards.length ?? 1) === 1 &&
    view.playable.length + view.jumpable.length > 0

  useEffect(() => {
    if (!canCallUno) setCallUno(false)
  }, [canCallUno])
  useEffect(() => {
    if (!stillValid) setChosen(null)
  }, [stillValid])

  /** 该选的都选完就打出，否则停下来等 */
  const proceed = (next: Selection, target?: number) => {
    const [card, ...more] = next.cards
    if (target === undefined && nextStep(view, next)) return setChosen(next)
    setChosen(null)
    act({
      ...(view.playable.includes(card!) ? { type: 'play', more } : { type: 'jump' }),
      card: card!,
      ...(next.color ? { color: next.color } : {}),
      ...(callUno ? { uno: true } : {}),
      ...(target !== undefined && target !== NO_SWAP ? { target } : {}),
    })
  }
  const pick = (id: number) => {
    const partners = selection ? (view.partners[selection.cards[0]!] ?? []) : []
    if (selection && !selection.confirmed && partners.includes(id)) {
      const { cards } = selection
      return setChosen({ cards: cards.includes(id) ? cards.filter((c) => c !== id) : [...cards, id] })
    }
    if (selection?.cards[0] === id) return setChosen(null)
    // 默认全部一起出，再点一下可以留下某张
    proceed({ cards: [id, ...(view.partners[id] ?? [])] })
  }

  return (
    <div className="uno">
      <ul className="uno-players">
        {othersInOrder(seats.length, mySeat).map((seat) => (
          <PlayerChip
            key={seat}
            view={view}
            seat={seat}
            info={seats[seat]}
            onPick={selection && step?.kind === 'target' && !pending ? () => proceed(selection, seat) : undefined}
          />
        ))}
      </ul>

      <div className="uno-table">
        <div className="uno-pile">
          <span className="uno-back" aria-hidden="true" />
          <span>剩 {view.drawPileCount} 张</span>
          {view.decks > 1 && <span>共 {view.decks} 副牌</span>}
          {view.options.target > 0 && mySeat !== null && (
            <span>
              你 {view.scores[mySeat]}/{view.options.target} 分
            </span>
          )}
        </div>
        <CardFace card={view.top} large />
        <div className="uno-now">
          {view.color ? (
            <span className={`uno-color is-${view.color}`}>{COLOR_NAMES[view.color]}色</span>
          ) : (
            <span>待选颜色</span>
          )}
          <span>{view.direction === 1 ? '顺序 →' : '← 顺序'}</span>
          {view.deadline !== null && <Countdown until={view.deadline} now={serverNow} />}
        </div>
      </div>

      {/* 抓和喊的按钮随时会冒出来，放在固定的位置，不挤动下面的按钮 */}
      <div className="uno-events">
        <ol className="uno-log" aria-live="polite">
          {lines.map((line) => (
            <li key={line.key}>{line.text}</li>
          ))}
        </ol>
        {playing && <UnoButton view={view} mySeat={mySeat} pending={pending} nameOf={nameOf} act={act} />}
      </div>

      <p className={`uno-status${myTurn || step ? ' is-mine' : ''}`}>
        {selection && step ? stepStatus(view, selection, step) : <Status view={view} myTurn={myTurn} nameOf={nameOf} />}
      </p>

      {playing && (
        <>
          <div className="uno-actions">
            {canCallUno && (
              <button type="button" aria-pressed={callUno} disabled={pending} onClick={() => setCallUno(!callUno)}>
                {callUno ? '出牌时喊 UNO ✓' : '喊 UNO'}
              </button>
            )}
            {selection && step && (
              <>
                {step.kind === 'confirm' && (
                  <button
                    type="button"
                    className="primary"
                    disabled={pending}
                    onClick={() => proceed({ ...selection, confirmed: true })}
                  >
                    出 {selection.cards.length} 张
                  </button>
                )}
                {step.kind === 'color' && (
                  <ColorButtons
                    colors={step.colors}
                    disabled={pending}
                    onPick={(color) => proceed({ ...selection, confirmed: true, color })}
                  />
                )}
                {step.kind === 'target' && step.optional && (
                  <button type="button" disabled={pending} onClick={() => proceed(selection, NO_SWAP)}>
                    不换，直接出
                  </button>
                )}
                <button type="button" onClick={() => setChosen(null)}>
                  取消
                </button>
              </>
            )}
            {myTurn && !selection && <TurnButtons view={view} pending={pending} act={act} />}
          </div>

          <ul className={`uno-hand${myTurn ? ' is-my-turn' : ''}`} aria-label={`你的手牌，${hand.length} 张`}>
            {hand.map((card) => {
              const enabled =
                usable(card.id) || (selection?.cards.includes(card.id) ?? false) || isPartner(view, selection, card.id)
              const picked = selection?.cards.includes(card.id) ?? false
              const state = `${enabled ? ' is-playable' : ''}${picked ? ' is-chosen' : ''}${fresh.has(card.id) ? ' is-fresh' : ''}`
              return (
                <li key={card.id}>
                  <button
                    type="button"
                    className={`uno-pick${state}`}
                    disabled={!enabled || pending}
                    aria-pressed={selection ? picked : undefined}
                    aria-label={`${view.jumpable.includes(card.id) ? '抢出' : '出'}${cardName(card)}`}
                    onClick={() => pick(card.id)}
                  >
                    <CardFace card={card} />
                  </button>
                </li>
              )
            })}
          </ul>
        </>
      )}
    </div>
  )
}

/** 选“不换”时代替座位号 */
const NO_SWAP = -1

type Step = { kind: 'confirm' } | { kind: 'color'; colors: Color[] } | { kind: 'target'; optional: boolean }

const isPartner = (view: UnoView, selection: Selection | null, id: number) =>
  selection !== null && !selection.confirmed && (view.partners[selection.cards[0]!] ?? []).includes(id)

/** 打出之前还差哪一步；都选好了返回 null */
function nextStep(view: UnoView, { cards, confirmed, color }: Selection): Step | null {
  const lead = cards[0]!
  if (!color) {
    const colors = new Set(cards.map((id) => view.hand.find((card) => card.id === id)?.color ?? null))
    if (colors.has(null)) return { kind: 'color', colors: COLOR_ORDER }
    if (colors.size > 1) return { kind: 'color', colors: COLOR_ORDER.filter((c) => colors.has(c)) }
  }
  if (view.partners[lead] && !confirmed) return { kind: 'confirm' }
  // 一次出完就赢了，不用换
  const swap = cards.length < view.hand.length ? view.swaps[lead] : undefined
  return swap ? { kind: 'target', optional: swap === 'may' } : null
}

function stepStatus(view: UnoView, { cards, confirmed }: Selection, step: Step): string {
  const lead = view.hand.find((card) => card.id === cards[0])
  const several = !confirmed && view.partners[cards[0]!] ? `出 ${cards.length} 张，不想出的再点一下。` : ''
  switch (step.kind) {
    case 'confirm':
      return several
    case 'color': {
      if (lead?.face.kind === 'wild4' && view.wild4Risky && view.color)
        return `你还有${COLOR_NAMES[view.color]}色牌，被质疑要摸 ${4 * cards.length} 张。选颜色就打出`
      return `${several}选颜色就打出`
    }
    case 'target':
      return '点上面的人，和对方交换全部手牌'
  }
}

function PlayerChip(props: {
  view: UnoView
  seat: number
  info: Props['seats'][number] | undefined
  /** 正在选和谁换手牌 */
  onPick: (() => void) | undefined
}) {
  const { view, seat, info, onPick } = props
  const count = view.handCounts[seat] ?? null
  const active = view.turn === seat && view.deadline !== null && view.phase.kind !== 'roundOver'
  const left = count === null
  const mark = active ? '出牌中' : !left && !info?.online ? '离线' : null
  const className = `uno-player${active ? ' is-active' : ''}${count === 1 ? ' is-last' : ''}`
  // 每格固定两行：高度一变，下面的手牌就会移动
  const content = (
    <>
      <span className="uno-player-name">
        {info?.nickname}
        {mark && <span className="uno-hidden">（{mark}）</span>}
      </span>
      <span className="uno-player-note">
        {left ? '已离开' : `${count} 张`}
        {view.options.target > 0 && ` · ${view.scores[seat]} 分`}
        {mark === '离线' && ' · 离线'}
      </span>
    </>
  )
  return (
    <li>
      {onPick && !left ? (
        <button type="button" className={`${className} is-target`} onClick={onPick}>
          {content}
        </button>
      ) : (
        <div className={className}>{content}</div>
      )}
    </li>
  )
}

function Status(props: { view: UnoView; myTurn: boolean; nameOf: (seat: number) => string }) {
  const { view, myTurn, nameOf } = props
  const { phase } = view
  if (view.deadline === null) return '这局结束了'
  if (phase.kind === 'roundOver')
    return `${phase.winner === null ? '没人得分' : `${nameOf(phase.winner)}得 ${phase.points} 分`}，马上开始下一局`
  if (!myTurn) {
    const jump = view.jumpable.length > 0 ? '。亮着的牌能抢出来' : ''
    if (phase.kind === 'penalty') return `${nameOf(view.turn)}要被罚 ${phase.count} 张，正在考虑${jump}`
    return `轮到${nameOf(view.turn)}${jump}`
  }
  switch (phase.kind) {
    case 'penalty':
      return penaltyStatus(phase, view.playable.length + view.jumpable.length > 0, nameOf(phase.by))
    case 'color':
      return '轮到你，先选一种颜色'
    case 'drawn':
      return view.canPass ? '摸到能出的牌，要打出吗？' : '摸到能出的牌，必须打出'
    default:
      if (view.playable.length === 0) return '轮到你，没有能出的牌'
      return view.canDraw ? '轮到你，亮着的牌可以出' : '轮到你，有能出的牌，必须出一张'
  }
}

/** 喊和抓不分轮次，谁都可以随时按 */
function UnoButton(props: {
  view: UnoView
  mySeat: number
  pending: boolean
  nameOf: (seat: number) => string
  act: Props['act']
}) {
  const { view, mySeat, pending, nameOf, act } = props
  if (view.exposed.length === 0 || view.deadline === null) return null
  if (view.exposed.includes(mySeat)) {
    return (
      <button type="button" className="primary uno-shout" disabled={pending} onClick={() => act({ type: 'uno' })}>
        快喊 UNO！
      </button>
    )
  }
  return (
    <button type="button" className="primary uno-shout" disabled={pending} onClick={() => act({ type: 'catch' })}>
      <span>抓！没喊 UNO</span>
      <span className="uno-shout-name">
        {view.exposed.length === 1 ? nameOf(view.exposed[0]!) : `${view.exposed.length} 个人`}
      </span>
    </button>
  )
}

const DRAW_LABELS = { one: '摸一张', five: '摸到能出为止（最多 5 张）', until: '摸到能出为止' }

function TurnButtons({ view, pending, act }: { view: UnoView; pending: boolean; act: Props['act'] }) {
  switch (view.phase.kind) {
    case 'color':
      return <ColorButtons colors={COLOR_ORDER} disabled={pending} onPick={(color) => act({ type: 'color', color })} />
    case 'penalty':
      return (
        <>
          <button type="button" disabled={pending} onClick={() => act({ type: 'accept' })}>
            接受，摸 {view.phase.count} 张
          </button>
          {view.phase.canChallenge && (
            <button type="button" disabled={pending} onClick={() => act({ type: 'challenge' })}>
              质疑，失败摸 {view.phase.count + 2} 张
            </button>
          )}
        </>
      )
    case 'drawn':
      return view.canPass ? (
        <button type="button" disabled={pending} onClick={() => act({ type: 'pass' })}>
          留下，不出
        </button>
      ) : null
    case 'turn':
      return view.canDraw ? (
        <button type="button" disabled={pending} onClick={() => act({ type: 'draw' })}>
          {DRAW_LABELS[view.options.draw]}
        </button>
      ) : null
    default:
      return null
  }
}

function ColorButtons(props: { colors: Color[]; disabled: boolean; onPick: (color: Color) => void }) {
  const { colors, disabled, onPick } = props
  return colors.map((color) => (
    <button
      key={color}
      type="button"
      className={`uno-color is-${color}`}
      disabled={disabled}
      onClick={() => onPick(color)}
    >
      {COLOR_NAMES[color]}
    </button>
  ))
}

/** 最近发生的事，以及刚拿到的牌。只是提示，刷新后清空也不影响对局。 */
function useLog(events: UnoVisibleEvent[], nameOf: (seat: number) => string, mySeat: number | null, hand: Card[]) {
  const [lines, setLines] = useState<{ key: number; text: string }[]>([])
  const [fresh, setFresh] = useState<ReadonlySet<number>>(new Set())
  const seen = useRef<UnoVisibleEvent[] | null>(null)
  const nextKey = useRef(0)

  useEffect(() => {
    // 同一批事件只处理一次：组件会因为别的原因重新渲染
    if (seen.current === events || events.length === 0) return
    seen.current = events
    const added = events.flatMap((event) => {
      const text = describe(event, nameOf)
      return text ? [{ key: nextKey.current++, text }] : []
    })
    setLines((old) => [...old, ...added].slice(-LOG_LINES))
    const mine = events.flatMap((event) => (event.type === 'drew' && event.seat === mySeat ? (event.cards ?? []) : []))
    // 换来的整手牌都是新的
    const exchanged = events.some(
      (event) =>
        event.type === 'handsPassed' ||
        (event.type === 'swapped' && (event.seat === mySeat || event.target === mySeat)),
    )
    setFresh(new Set((exchanged ? hand : mine).map((card) => card.id)))
  })
  return { lines, fresh }
}
