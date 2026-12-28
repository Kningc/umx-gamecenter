import { type CSSProperties, useState } from 'react'
import type { SeatInfo } from '../../../engine/types.ts'
import type { CardBack } from '../rules.ts'
import fox from './art/avatar-fox.jpg'
import panda from './art/avatar-panda.jpg'
import { BackFace, CardFace } from './card.tsx'
import type { Spot } from './layout.ts'

/** 按座位分配。图还不够十张，没有的用昵称的第一个字 */
const AVATARS = [fox, panda]

export interface Turn {
  deadline: number
  /** 这一回合一共多久 */
  total: number
  now: () => number
}

/** 头像，外圈是剩余时间 */
export function Avatar(props: {
  seat: number
  nickname: string
  count: number | null
  /** 盖在头像下沿的状态，例如“离线” */
  mark?: string | null
  turn: Turn | null
}) {
  const { seat, nickname, count, mark, turn } = props
  const image = AVATARS[seat]
  return (
    <span className={`uno-avatar is-seat-${seat}${turn ? ' is-active' : ''}${mark ? ' is-marked' : ''}`}>
      {turn && <TurnRing key={turn.deadline} {...turn} />}
      {image ? <img src={image} alt="" draggable={false} /> : <span aria-hidden="true">{Array.from(nickname)[0]}</span>}
      {count !== null && <span className={`uno-count${count === 1 ? ' is-last' : ''}`}>{count}</span>}
      {mark && <span className="uno-mark">{mark}</span>}
    </span>
  )
}

/** 交给浏览器播放，不用每一帧都重新渲染。具体秒数另有文字 */
function TurnRing({ deadline, total, now }: Turn) {
  const [left] = useState(() => Math.max(0, deadline - now()))
  const style = { '--spent': 1 - Math.min(1, left / total), animationDuration: `${left}ms` } as CSSProperties
  return (
    <svg className="uno-ring" viewBox="0 0 52 52" aria-hidden="true">
      <circle cx="26" cy="26" r="24" />
      <circle cx="26" cy="26" r="24" pathLength="1" className="uno-ring-left" style={style} />
    </svg>
  )
}

export function OtherSeat(props: {
  seat: number
  spot: Spot
  info: SeatInfo | undefined
  count: number | null
  /** 计分赛制里的分数 */
  score: number | null
  mark: string | null
  turn: Turn | null
  /** 头像旁边的话 */
  bubble: string | null
  /** 画在头像旁边的手牌：能看到的牌面，或者只有张数；null 表示不画 */
  cards: { faces: CardBack[]; className: string } | 'backs' | null
  onClick: (() => void) | undefined
  /** 正在选人，点了就是选中 */
  isTarget: boolean
}) {
  const { seat, spot, info, count, score, mark, turn, bubble, cards, onClick, isTarget } = props
  const nickname = info?.nickname ?? '有人'
  const side = Math.abs(spot.x) === 1 ? '' : ' is-top'
  const className = `uno-seat${side}${spot.x > 0.5 ? ' is-right' : ''}${isTarget ? ' is-target' : ''}`
  const style = { '--x': spot.x, '--y': spot.y } as CSSProperties
  const content = (
    <>
      <span className="uno-person">
        <Avatar seat={seat} nickname={nickname} count={count} mark={mark} turn={turn} />
        <span className="uno-name">
          <span>{nickname}</span>
          {score !== null && <span className="uno-score">{score} 分</span>}
        </span>
        <span className="uno-hidden">
          {count !== null && `，${count} 张牌`}
          {turn && '，出牌中'}
        </span>
        {bubble && <span className="uno-bubble">{bubble}</span>}
      </span>
      {cards && count !== null && <SeatCards cards={cards} count={count} />}
    </>
  )
  return (
    <li className={className} style={style}>
      {onClick ? (
        <button type="button" onClick={onClick}>
          {content}
        </button>
      ) : (
        <div>{content}</div>
      )}
    </li>
  )
}

/** 再多也只画这么几张，张数看头像上的数字 */
const SEAT_CARDS = 7

function SeatCards({ cards, count }: { cards: NonNullable<Parameters<typeof OtherSeat>[0]['cards']>; count: number }) {
  const shown = Math.min(count, SEAT_CARDS)
  return (
    <span className={`uno-seat-cards ${cards === 'backs' ? '' : cards.className}`} aria-hidden="true">
      {Array.from({ length: shown }, (_, i) => {
        const style = { '--i': i - (shown - 1) / 2 } as CSSProperties
        const face = cards === 'backs' ? null : cards.faces[i]
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: 牌背都一样；朝外的一面没有编号，同样的牌可以互换
          <span key={i} style={style}>
            {face ? <CardFace card={face} /> : <BackFace />}
          </span>
        )
      })}
    </span>
  )
}
