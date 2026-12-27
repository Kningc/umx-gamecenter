import { useEffect, useRef, useState } from 'react'
import { Countdown } from '../../../client/ui/countdown.tsx'
import type { BoardProps } from '../../../engine/turn.ts'
import type { Card, Color, UnoAction, UnoView, UnoVisibleEvent } from '../rules.ts'
import { CardFace } from './card.tsx'
import { COLOR_NAMES, COLOR_ORDER, cardName, describe, othersInOrder, penaltyStatus, sortHand } from './text.ts'
import './board.css'

type Props = BoardProps<UnoView, UnoAction, UnoVisibleEvent>

const LOG_LINES = 3

export default function UnoBoard({ view, events, seats, mySeat, pending, serverNow, act }: Props) {
  /** 点了万能牌，正在选颜色 */
  const [choosing, setChoosing] = useState<number | null>(null)
  /** 出倒数第二张之前先按下“喊 UNO” */
  const [callUno, setCallUno] = useState(false)
  const nameOf = (seat: number) => (seat === mySeat ? '你' : (seats[seat]?.nickname ?? '有人'))
  const { lines, fresh } = useLog(events, nameOf, mySeat)

  const playing = mySeat !== null && !seats[mySeat]?.left
  const { phase } = view
  const myTurn = mySeat !== null && view.turn === mySeat && view.deadline !== null && phase.kind !== 'roundOver'
  const hand = sortHand(view.hand)
  const canCallUno = myTurn && view.options.unoPenalty > 0 && hand.length === 2 && view.playable.length > 0
  const wildCard =
    choosing !== null && view.playable.includes(choosing) ? hand.find((c) => c.id === choosing) : undefined

  // 局面变了，之前按到一半的操作就不算数
  useEffect(() => {
    if (!canCallUno) setCallUno(false)
  }, [canCallUno])
  useEffect(() => {
    if (!myTurn) setChoosing(null)
  }, [myTurn])

  const play = (card: Card, color?: Color) => {
    if (!card.color && !color) return setChoosing(card.id)
    setChoosing(null)
    act({ type: 'play', card: card.id, ...(color ? { color } : {}), ...(callUno ? { uno: true } : {}) })
  }

  return (
    <div className="uno">
      <ul className="uno-players">
        {othersInOrder(seats.length, mySeat).map((seat) => (
          <PlayerChip key={seat} view={view} seat={seat} info={seats[seat]} />
        ))}
      </ul>

      <div className="uno-table">
        <div className="uno-pile">
          <span className="uno-back" aria-hidden="true" />
          <span>剩 {view.drawPileCount} 张</span>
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

      <p className={`uno-status${myTurn ? ' is-mine' : ''}`}>
        <Status view={view} myTurn={myTurn} wildCard={wildCard} nameOf={nameOf} />
      </p>

      {playing && (
        <>
          <div className="uno-actions">
            {canCallUno && (
              <button type="button" aria-pressed={callUno} disabled={pending} onClick={() => setCallUno(!callUno)}>
                {callUno ? '出牌时喊 UNO ✓' : '喊 UNO'}
              </button>
            )}
            {myTurn && wildCard && (
              <>
                <ColorButtons disabled={pending} onPick={(color) => play(wildCard, color)} />
                <button type="button" onClick={() => setChoosing(null)}>
                  取消
                </button>
              </>
            )}
            {myTurn && !wildCard && <TurnButtons view={view} pending={pending} act={act} />}
          </div>

          <ul className={`uno-hand${myTurn ? ' is-my-turn' : ''}`} aria-label={`你的手牌，${hand.length} 张`}>
            {hand.map((card) => {
              const playable = view.playable.includes(card.id)
              const state = `${playable ? ' is-playable' : ''}${card.id === choosing ? ' is-chosen' : ''}${fresh.has(card.id) ? ' is-fresh' : ''}`
              return (
                <li key={card.id}>
                  <button
                    type="button"
                    className={`uno-pick${state}`}
                    disabled={!playable || pending}
                    aria-label={`出${cardName(card)}`}
                    onClick={() => play(card)}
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

function PlayerChip({ view, seat, info }: { view: UnoView; seat: number; info: Props['seats'][number] | undefined }) {
  const count = view.handCounts[seat] ?? null
  const active = view.turn === seat && view.deadline !== null && view.phase.kind !== 'roundOver'
  const left = count === null
  const mark = active ? '出牌中' : !left && !info?.online ? '离线' : null
  // 每格固定两行：高度一变，下面的手牌就会移动
  return (
    <li className={`uno-player${active ? ' is-active' : ''}${count === 1 ? ' is-last' : ''}`}>
      <span className="uno-player-name">
        {info?.nickname}
        {mark && <span className="uno-hidden">（{mark}）</span>}
      </span>
      <span className="uno-player-note">
        {left ? '已离开' : `${count} 张`}
        {view.options.target > 0 && ` · ${view.scores[seat]} 分`}
        {mark === '离线' && ' · 离线'}
      </span>
    </li>
  )
}

function Status(props: {
  view: UnoView
  myTurn: boolean
  wildCard: Card | undefined
  nameOf: (seat: number) => string
}) {
  const { view, myTurn, wildCard, nameOf } = props
  const { phase } = view
  if (view.deadline === null) return '这局结束了'
  if (phase.kind === 'roundOver')
    return `${phase.winner === null ? '没人得分' : `${nameOf(phase.winner)}得 ${phase.points} 分`}，马上开始下一局`
  if (!myTurn) {
    if (phase.kind === 'penalty') return `${nameOf(view.turn)}要被罚 ${phase.count} 张，正在考虑`
    return `轮到${nameOf(view.turn)}`
  }
  if (wildCard) {
    const risky = wildCard.face.kind === 'wild4' && view.wild4Risky && view.color
    return risky ? `你还有${COLOR_NAMES[risky]}色牌，被质疑要摸 4 张。选颜色就打出` : '选颜色就打出'
  }
  switch (phase.kind) {
    case 'penalty':
      return penaltyStatus(phase, view.playable.length > 0, nameOf(phase.by))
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
  if (view.exposed === null || view.deadline === null) return null
  if (view.exposed === mySeat) {
    return (
      <button type="button" className="primary uno-shout" disabled={pending} onClick={() => act({ type: 'uno' })}>
        快喊 UNO！
      </button>
    )
  }
  return (
    <button type="button" className="primary uno-shout" disabled={pending} onClick={() => act({ type: 'catch' })}>
      <span>抓！没喊 UNO</span>
      <span className="uno-shout-name">{nameOf(view.exposed)}</span>
    </button>
  )
}

const DRAW_LABELS = { one: '摸一张', five: '摸到能出为止（最多 5 张）', until: '摸到能出为止' }

function TurnButtons({ view, pending, act }: { view: UnoView; pending: boolean; act: Props['act'] }) {
  switch (view.phase.kind) {
    case 'color':
      return <ColorButtons disabled={pending} onPick={(color) => act({ type: 'color', color })} />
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

function ColorButtons({ disabled, onPick }: { disabled: boolean; onPick: (color: Color) => void }) {
  return COLOR_ORDER.map((color) => (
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
function useLog(events: UnoVisibleEvent[], nameOf: (seat: number) => string, mySeat: number | null) {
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
    setFresh(new Set(mine.map((card) => card.id)))
  })
  return { lines, fresh }
}
