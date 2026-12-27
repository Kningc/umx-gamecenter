import { useEffect, useRef, useState } from 'react'
import { Countdown } from '../../../client/ui/countdown.tsx'
import type { BoardProps } from '../../../engine/turn.ts'
import type { Card, CardBack, Color, UnoAction, UnoView, UnoVisibleEvent } from '../rules.ts'
import { CardFace } from './card.tsx'
import { canToggle, nextStep, otherMode, type Selection, select, stepStatus, toggle } from './selection.ts'
import {
  COLOR_NAMES,
  cardName,
  colorsOf,
  describe,
  othersInOrder,
  penaltyAmount,
  penaltyStatus,
  SIDE_NAMES,
  sortHand,
} from './text.ts'
import './board.css'

type Props = BoardProps<UnoView, UnoAction, UnoVisibleEvent>

const LOG_LINES = 3

export default function UnoBoard({ view, events, seats, mySeat, pending, serverNow, act }: Props) {
  const [chosen, setChosen] = useState<Selection | null>(null)
  /** 出倒数第二张之前先按下“喊 UNO” */
  const [callUno, setCallUno] = useState(false)
  /** 明牌时正在看谁的手牌 */
  const [watched, setWatched] = useState<number | null>(null)
  const nameOf = (seat: number) => (seat === mySeat ? '你' : (seats[seat]?.nickname ?? '有人'))
  const { lines, fresh } = useLog(events, nameOf, mySeat, view.hand)

  const playing = mySeat !== null && view.handCounts[mySeat] != null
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
    if (selection && canToggle(view, selection, id)) return setChosen(toggle(view, selection, id))
    if (selection?.cards[0] === id) return setChosen(null)
    proceed(select(view, id))
  }
  const switchTo = selection && otherMode(view, selection)
  const others = othersInOrder(seats.length, mySeat)
  const thisSide = view.side === 'dark' ? 'uno-dark' : ''
  const otherSide = view.side === 'light' ? 'uno-dark' : ''
  // 没选过，或者那个人已经没牌了，就看下一个还有牌的人
  const peek = watched !== null && view.handCounts[watched] ? watched : others.find((seat) => view.handCounts[seat])

  return (
    <div className="uno">
      <ul className="uno-players">
        {others.map((seat) => (
          <PlayerChip
            key={seat}
            view={view}
            seat={seat}
            info={seats[seat]}
            onPick={selection && step?.kind === 'target' && !pending ? () => proceed(selection, seat) : undefined}
            onPeek={view.openHands || view.backs ? () => setWatched(seat) : undefined}
          />
        ))}
      </ul>

      <div className={`uno-table${view.side === 'dark' ? ' is-dark-side' : ''}`}>
        <div className="uno-pile">
          {view.drawPileBack ? (
            <span className={`uno-pile-top ${otherSide}`} title="牌堆顶朝外的一面">
              <CardFace card={view.drawPileBack} />
            </span>
          ) : (
            <span className="uno-back" aria-hidden="true" />
          )}
          <span>剩 {view.drawPileCount} 张</span>
          {view.decks > 1 && <span>共 {view.decks} 副牌</span>}
          {view.options.target > 0 && mySeat !== null && (
            <span>
              你 {view.scores[mySeat]}/{view.options.target} 分
            </span>
          )}
        </div>
        <span className={thisSide}>
          <CardFace card={view.top} large />
        </span>
        <div className="uno-now">
          {view.color ? (
            <span className={`uno-color is-${view.color}`}>{COLOR_NAMES[view.color]}色</span>
          ) : (
            phase.kind === 'color' && <span>待选颜色</span>
          )}
          {view.side && <span>{SIDE_NAMES[view.side]}</span>}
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
        {selection && step ? (
          stepStatus(view, selection, step)
        ) : (
          <Status view={view} myTurn={myTurn} mySeat={mySeat} nameOf={nameOf} />
        )}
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
                {switchTo && (
                  <button type="button" onClick={() => setChosen(select(view, selection.cards[0]!, switchTo))}>
                    {switchTo === 'run' ? '改出顺子' : '改出同数字'}
                  </button>
                )}
                <button type="button" onClick={() => setChosen(null)}>
                  取消
                </button>
              </>
            )}
            {myTurn && !selection && <TurnButtons view={view} pending={pending} act={act} />}
          </div>

          <ul
            className={`uno-hand ${thisSide}${myTurn ? ' is-my-turn' : ''}`}
            aria-label={`你的手牌，${hand.length} 张`}
          >
            {hand.map((card) => {
              const enabled =
                usable(card.id) ||
                (selection?.cards.includes(card.id) ?? false) ||
                (selection !== null && canToggle(view, selection, card.id))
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

      {/* 放在最下面，换人看时不会移动自己的手牌 */}
      {(view.openHands || view.backs) && peek !== undefined && (
        <section className="uno-peek">
          {view.openHands && <h2>{nameOf(peek)}的手牌（点上面的人换着看）</h2>}
          {view.openHands && <PeekCards className={thisSide} cards={sortHand(view.openHands[peek] ?? [])} />}
          {view.backs && <h2>{nameOf(peek)}手牌朝外的一面（点上面的人换着看）</h2>}
          {view.backs && <PeekCards className={otherSide} cards={view.backs[peek] ?? []} />}
        </section>
      )}
    </div>
  )
}

function PeekCards({ cards, className }: { cards: CardBack[]; className: string }) {
  return (
    <ul className={`uno-hand ${className}`}>
      {cards.map((card, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: 朝外的一面没有编号，同样的牌可以互换
        <li key={index}>
          <CardFace card={card} />
        </li>
      ))}
    </ul>
  )
}

/** 选“不换”时代替座位号 */
const NO_SWAP = -1

function PlayerChip(props: {
  view: UnoView
  seat: number
  info: Props['seats'][number] | undefined
  /** 正在选和谁换手牌 */
  onPick: (() => void) | undefined
  /** 明牌时，点了看他的手牌 */
  onPeek: (() => void) | undefined
}) {
  const { view, seat, info, onPick, onPeek } = props
  const count = view.handCounts[seat] ?? null
  const active = view.turn === seat && view.deadline !== null && view.phase.kind !== 'roundOver'
  const gone = count === null
  const mark = active ? '出牌中' : !gone && !info?.online ? '离线' : null
  const { mercy, target } = view.options
  const className = `uno-player${active ? ' is-active' : ''}${count === 1 ? ' is-last' : ''}`
  // 每格固定两行：高度一变，下面的手牌就会移动
  const content = (
    <>
      <span className="uno-player-name">
        {info?.nickname}
        {mark && <span className="uno-hidden">（{mark}）</span>}
      </span>
      <span className="uno-player-note">
        {gone ? goneText(view, seat, info?.left ?? false) : `${count}${mercy > 0 ? `/${mercy}` : ''} 张`}
        {target > 0 && ` · ${view.scores[seat]} 分`}
        {mark === '离线' && ' · 离线'}
      </span>
    </>
  )
  return (
    <li>
      {!gone && (onPick ?? onPeek) ? (
        <button type="button" className={`${className}${onPick ? ' is-target' : ''}`} onClick={onPick ?? onPeek}>
          {content}
        </button>
      ) : (
        <div className={className}>{content}</div>
      )}
    </li>
  )
}

function goneText(view: UnoView, seat: number, left: boolean): string {
  const place = view.done.indexOf(seat) + 1
  if (place > 0) return `第 ${place} 名`
  return left ? '已离开' : '已出局'
}

function Status(props: { view: UnoView; myTurn: boolean; mySeat: number | null; nameOf: (seat: number) => string }) {
  const { view, myTurn, mySeat, nameOf } = props
  const { phase } = view
  if (view.deadline === null) return '这局结束了'
  if (phase.kind === 'roundOver') return `${roundResult(phase, nameOf)}，马上开始下一局`
  if (mySeat !== null && view.done.includes(mySeat)) return `你是第 ${view.done.indexOf(mySeat) + 1} 名，等其他人打完`
  if (mySeat !== null && view.outs.includes(mySeat)) return '你已经出局，等其他人打完'
  if (!myTurn) {
    const jump = view.jumpable.length > 0 ? '。亮着的牌能抢出来' : ''
    if (phase.kind === 'penalty') return `${nameOf(view.turn)}要被罚${penaltyAmount(phase)}，正在考虑${jump}`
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

function roundResult({ winner, points }: UnoView['phase'] & { kind: 'roundOver' }, nameOf: (seat: number) => string) {
  if (winner === null) return '谁都动不了'
  return points === null ? `${nameOf(winner)}赢了这一局，其他人扣分` : `${nameOf(winner)}得 ${points} 分`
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
      return (
        <ColorButtons
          colors={colorsOf(view.side)}
          disabled={pending}
          onPick={(color) => act({ type: 'color', color })}
        />
      )
    case 'penalty':
      return (
        <>
          <button type="button" disabled={pending} onClick={() => act({ type: 'accept' })}>
            接受，{penaltyAmount(view.phase)}
          </button>
          {view.phase.canChallenge && (
            <button type="button" disabled={pending} onClick={() => act({ type: 'challenge' })}>
              {view.phase.until ? '质疑，失败多摸 2 张' : `质疑，失败摸 ${view.phase.count + 2} 张`}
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
        event.type === 'flipped' ||
        (event.type === 'swapped' && (event.seat === mySeat || event.target === mySeat)),
    )
    setFresh(new Set((exchanged ? hand : mine).map((card) => card.id)))
  })
  return { lines, fresh }
}
