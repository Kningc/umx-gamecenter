import { type ReactNode, useEffect, useRef, useState } from 'react'
import { Countdown } from '../../../client/ui/countdown.tsx'
import type { BoardProps } from '../../../engine/turn.ts'
import type { Card, CardBack, Color, UnoAction, UnoView, UnoVisibleEvent } from '../rules.ts'
import { BackFace, CardFace } from './card.tsx'
import { Hand } from './hand.tsx'
import { ROOMY_SEATS, seatSpots } from './layout.ts'
import { Avatar, OtherSeat } from './seat.tsx'
import { canToggle, nextStep, otherMode, type Selection, select, stepStatus, toggle } from './selection.ts'
import { SKINS, useSkin } from './skins.ts'
import {
  COLOR_NAMES,
  colorsOf,
  describe,
  othersInOrder,
  penaltyAmount,
  penaltyStatus,
  SIDE_NAMES,
  shortName,
  sortHand,
} from './text.ts'
import './board.css'

type Props = BoardProps<UnoView, UnoAction, UnoVisibleEvent>

const LOG_LINES = 3

export default function UnoBoard({ view, events, seats, mySeat, pending, serverNow, act }: Props) {
  const [chosen, setChosen] = useState<Selection | null>(null)
  /** 出倒数第二张之前先按下“喊 UNO” */
  const [callUno, setCallUno] = useState(false)
  const [skin, setSkin] = useSkin()
  /** 正在放大看谁的手牌 */
  const [watched, setWatched] = useState<number | null>(null)
  const nameOf = (seat: number) => (seat === mySeat ? '你' : shortName(seats[seat]?.nickname ?? '有人'))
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
  const peek = watched !== null && view.handCounts[watched] ? watched : null
  const canPeek = view.openHands !== null || view.backs !== null
  const spots = seatSpots(others.length)
  const roomy = others.length <= ROOMY_SEATS
  const score = (seat: number) => (view.options.target > 0 ? view.scores[seat]! : null)
  const turnOf = (seat: number) =>
    view.turn === seat && view.deadline !== null && phase.kind !== 'roundOver'
      ? { deadline: view.deadline, total: view.options.turnSeconds * 1000, now: serverNow }
      : null
  const cardsOf = (seat: number) => {
    if (!roomy) return null
    if (view.openHands) return { faces: sortHand(view.openHands[seat] ?? []), className: thisSide }
    if (view.backs) return { faces: view.backs[seat] ?? [], className: otherSide }
    return 'backs'
  }

  const cancel = (
    <button type="button" className="uno-button" onClick={() => setChosen(null)}>
      取消
    </button>
  )
  const switchButton = selection && switchTo && (
    <button type="button" className="uno-button" onClick={() => setChosen(select(view, selection.cards[0]!, switchTo))}>
      {switchTo === 'run' ? '改出顺子' : '改出同数字'}
    </button>
  )
  const clock = view.deadline !== null && (
    <span className="uno-clock">
      <Countdown until={view.deadline} now={serverNow} />
    </span>
  )
  /** 选颜色时盖住桌子，在正中间选 */
  const colorPicker =
    selection && step?.kind === 'color' ? (
      <ColorPicker
        title={stepStatus(view, selection, step)}
        clock={clock}
        colors={step.colors}
        disabled={pending}
        onPick={(color) => proceed({ ...selection, confirmed: true, color })}
      >
        {switchButton}
        {cancel}
      </ColorPicker>
    ) : myTurn && phase.kind === 'color' ? (
      <ColorPicker
        title="轮到你，先选一种颜色"
        clock={clock}
        colors={colorsOf(view.side)}
        disabled={pending}
        onPick={(color) => act({ type: 'color', color })}
      />
    ) : null

  return (
    <div
      className={`uno is-${skin}${view.color ? ` now-${view.color}` : ''}${view.side === 'dark' ? ' is-dark-side' : ''}${roomy ? '' : ' is-crowded'}`}
    >
      <div className="uno-scene">
        <Table
          view={view}
          thisSide={thisSide}
          otherSide={otherSide}
          onDraw={myTurn && !selection && !pending && view.canDraw ? () => act({ type: 'draw' }) : undefined}
        />

        <ul className="uno-seats" aria-label="其他人">
          {others.map((seat, index) => {
            const count = view.handCounts[seat] ?? null
            const info = seats[seat]
            const canPick = step?.kind === 'target' && selection !== null && !pending
            const mark = count === null ? goneText(view, seat, info?.left ?? false) : info?.online ? null : '离线'
            return (
              <OtherSeat
                key={seat}
                seat={seat}
                spot={spots[index]!}
                info={info}
                count={count}
                score={score(seat)}
                mark={mark}
                turn={turnOf(seat)}
                bubble={count === 1 && !view.exposed.includes(seat) ? 'UNO！' : null}
                cards={cardsOf(seat)}
                isTarget={canPick && count !== null}
                onClick={
                  count === null
                    ? undefined
                    : canPick
                      ? () => proceed(selection, seat)
                      : canPeek
                        ? () => setWatched(peek === seat ? null : seat)
                        : undefined
                }
              />
            )
          })}
        </ul>

        <ol className="uno-log" aria-live="polite">
          {lines.map((line) => (
            <li key={line.key}>{line.text}</li>
          ))}
        </ol>
        <SkinPicker skin={skin} onPick={setSkin} />

        {!colorPicker && (
          <div className="uno-bar">
            <p className={`uno-status${myTurn || step ? ' is-mine' : ''}`}>
              {clock}
              <span>
                {selection && step ? (
                  stepStatus(view, selection, step)
                ) : (
                  <Status view={view} myTurn={myTurn} mySeat={mySeat} nameOf={nameOf} />
                )}
              </span>
            </p>
            {selection && step?.kind === 'confirm' && (
              <>
                <button
                  type="button"
                  className="uno-button is-main"
                  disabled={pending}
                  onClick={() => proceed({ ...selection, confirmed: true })}
                >
                  出 {selection.cards.length} 张
                </button>
                {switchButton}
                {cancel}
              </>
            )}
            {selection && step?.kind === 'target' && (
              <>
                {step.optional && (
                  <button
                    type="button"
                    className="uno-button"
                    disabled={pending}
                    onClick={() => proceed(selection, NO_SWAP)}
                  >
                    不换，直接出
                  </button>
                )}
                {cancel}
              </>
            )}
            {myTurn && !selection && <TurnButtons view={view} pending={pending} act={act} />}
          </div>
        )}

        {peek !== null && canPeek && (
          <section className="uno-peek" aria-label={`${nameOf(peek)}的手牌`}>
            <header>
              <h2>
                {nameOf(peek)}
                {view.openHands ? '的手牌' : '手牌朝外的一面'}
              </h2>
              <button type="button" className="uno-button" onClick={() => setWatched(null)}>
                收起
              </button>
            </header>
            {view.openHands && <PeekCards className={thisSide} cards={sortHand(view.openHands[peek] ?? [])} />}
            {view.openHands && view.backs && <h2>朝外的一面</h2>}
            {view.backs && <PeekCards className={otherSide} cards={view.backs[peek] ?? []} />}
          </section>
        )}

        {colorPicker}

        {mySeat === null && <p className="uno-watching">你在观战</p>}
        {mySeat !== null && (
          <div className="uno-me">
            {score(mySeat) !== null && (
              <span className="uno-score">
                {score(mySeat)}/{view.options.target} 分
              </span>
            )}
            <Avatar
              seat={mySeat}
              nickname={seats[mySeat]?.nickname ?? '你'}
              count={view.handCounts[mySeat] ?? null}
              mark={playing ? null : goneText(view, mySeat, seats[mySeat]?.left ?? false)}
              turn={turnOf(mySeat)}
            />
          </div>
        )}
        {playing && (
          <>
            <Hand
              cards={hand}
              className={`${thisSide}${myTurn ? ' is-my-turn' : ''}`}
              isEnabled={(id) =>
                usable(id) || (selection !== null && (selection.cards.includes(id) || canToggle(view, selection, id)))
              }
              isPicked={(id) => selection?.cards.includes(id) ?? false}
              isFresh={(id) => fresh.has(id)}
              isJump={(id) => view.jumpable.includes(id)}
              selecting={selection !== null}
              pending={pending}
              onPick={pick}
            />
            <div className="uno-corner-buttons">
              <ShoutButton view={view} mySeat={mySeat} pending={pending} nameOf={nameOf} act={act} />
              <button
                type="button"
                className={`uno-button uno-call${canCallUno ? ' is-main' : ''}`}
                aria-pressed={callUno}
                disabled={pending || !canCallUno}
                onClick={() => setCallUno(!callUno)}
              >
                {callUno ? '出牌时喊 ✓' : '喊 UNO'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

/** 桌面。整张桌子是倾斜的，牌堆和打出的牌都躺在上面 */
function Table(props: { view: UnoView; thisSide: string; otherSide: string; onDraw: (() => void) | undefined }) {
  const { view, thisSide, otherSide, onDraw } = props
  const pile = useRecentTops(view.top, view.round)
  const drawPile = (
    <>
      {view.drawPileCount > 0 && (view.drawPileBack ? <CardFace card={view.drawPileBack} large /> : <BackFace large />)}
      <span className="uno-pile-count">剩 {view.drawPileCount} 张</span>
    </>
  )
  const drawClass = `uno-draw-pile ${otherSide}${view.drawPileCount > 8 ? ' is-thick' : ''}`
  return (
    <div className="uno-table">
      <svg className={`uno-flow${view.direction === 1 ? '' : ' is-reversed'}`} viewBox="0 0 400 300" role="img">
        <title>{view.direction === 1 ? '出牌方向：顺时针' : '出牌方向：逆时针'}</title>
        <path d="M70 60C120 14 280 14 330 60M330 240C280 286 120 286 70 240" />
        <path d="M318 38l14 24-28 4M82 262l-14-24 28-4" />
      </svg>
      <div className="uno-middle">
        {onDraw ? (
          <button type="button" className={drawClass} aria-label="从牌堆摸牌" onClick={onDraw}>
            {drawPile}
          </button>
        ) : (
          <span className={drawClass}>{drawPile}</span>
        )}
        <span className={`uno-discard ${thisSide}`}>
          {pile.map((card, index) => (
            <span key={card.id} className={`uno-thrown${index === pile.length - 1 ? ' is-top' : ''}`}>
              <CardFace card={card} large />
            </span>
          ))}
        </span>
        <span className="uno-now">
          {view.color ? (
            <span className={`uno-chip is-${view.color}`}>{COLOR_NAMES[view.color]}色</span>
          ) : (
            view.phase.kind === 'color' && <span className="uno-chip">待选颜色</span>
          )}
          {view.side && <span className="uno-chip is-plain">{SIDE_NAMES[view.side]}</span>}
        </span>
      </div>
    </div>
  )
}

const PILE_SHOWN = 4

/** 弃牌堆露出来的几张。只是装饰：刷新后只剩最上面那张，也不影响对局 */
function useRecentTops(top: Card, round: number): Card[] {
  const [pile, setPile] = useState({ round, cards: [top] })
  const same = pile.round === round
  if (same && pile.cards.at(-1)?.id === top.id) return pile.cards
  // 洗牌后同一张牌可能再打出来，编号不能重复
  const under = same ? pile.cards.filter((card) => card.id !== top.id) : []
  const next = { round, cards: [...under, top].slice(-PILE_SHOWN) }
  setPile(next)
  return next.cards
}

function SkinPicker({ skin, onPick }: { skin: string; onPick: (skin: (typeof SKINS)[number]['id']) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="uno-skins">
      {open && (
        <fieldset aria-label="皮肤">
          {SKINS.map(({ id, name }) => (
            <button
              key={id}
              type="button"
              className="uno-button"
              aria-pressed={skin === id}
              onClick={() => {
                onPick(id)
                setOpen(false)
              }}
            >
              {name}
            </button>
          ))}
        </fieldset>
      )}
      <button type="button" className="uno-button" aria-expanded={open} onClick={() => setOpen(!open)}>
        皮肤
      </button>
    </div>
  )
}

function ColorPicker(props: {
  title: string
  clock: ReactNode
  colors: Color[]
  disabled: boolean
  onPick: (color: Color) => void
  /** 除了选颜色还能做的事 */
  children?: ReactNode
}) {
  const { title, clock, colors, disabled, onPick, children } = props
  return (
    <div className="uno-colors">
      <p>
        {clock}
        <span>{title}</span>
      </p>
      <div>
        {colors.map((color) => (
          <button
            key={color}
            type="button"
            className={`uno-color is-${color}`}
            disabled={disabled}
            onClick={() => onPick(color)}
          >
            {COLOR_NAMES[color]}
          </button>
        ))}
      </div>
      {children && <div>{children}</div>}
    </div>
  )
}

function PeekCards({ cards, className }: { cards: CardBack[]; className: string }) {
  return (
    <ul className={className}>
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

/** 喊和抓不分轮次，谁都可以随时按。位置固定，不挤动别的按钮 */
function ShoutButton(props: {
  view: UnoView
  mySeat: number
  pending: boolean
  nameOf: (seat: number) => string
  act: Props['act']
}) {
  const { view, mySeat, pending, nameOf, act } = props
  if (view.exposed.length === 0 || view.deadline === null) return null
  const mine = view.exposed.includes(mySeat)
  const who = view.exposed.length === 1 ? nameOf(view.exposed[0]!) : `${view.exposed.length} 个人`
  return (
    <button
      type="button"
      className="uno-button is-alert"
      disabled={pending}
      onClick={() => act({ type: mine ? 'uno' : 'catch' })}
    >
      {mine ? '快喊 UNO！' : '抓！'}
      {!mine && <small>{who}没喊 UNO</small>}
    </button>
  )
}

const DRAW_LABELS = {
  one: ['摸一张', null],
  five: ['摸牌', '到能出为止，最多 5 张'],
  until: ['摸牌', '到能出为止'],
} as const

function TurnButtons({ view, pending, act }: { view: UnoView; pending: boolean; act: Props['act'] }) {
  const { phase } = view
  if (phase.kind === 'penalty') {
    const extra = phase.until ? '失败多摸 2 张' : `失败摸 ${phase.count + 2} 张`
    return (
      <>
        <button type="button" className="uno-button" disabled={pending} onClick={() => act({ type: 'accept' })}>
          接受
          <small>{penaltyAmount(phase)}</small>
        </button>
        {phase.canChallenge && (
          <button type="button" className="uno-button" disabled={pending} onClick={() => act({ type: 'challenge' })}>
            质疑
            <small>{extra}</small>
          </button>
        )}
      </>
    )
  }
  if (phase.kind === 'drawn' && view.canPass)
    return (
      <button type="button" className="uno-button" disabled={pending} onClick={() => act({ type: 'pass' })}>
        留下，不出
      </button>
    )
  if (phase.kind === 'turn' && view.canDraw) {
    const [label, note] = DRAW_LABELS[view.options.draw]
    return (
      <button type="button" className="uno-button" disabled={pending} onClick={() => act({ type: 'draw' })}>
        {label}
        {note && <small>{note}</small>}
      </button>
    )
  }
  return null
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
