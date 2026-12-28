import { type CSSProperties, type PointerEvent, useRef, useState } from 'react'
import type { Card } from '../rules.ts'
import { CardFace } from './card.tsx'
import { fan } from './layout.ts'
import { cardName } from './text.ts'

/**
 * 自己的手牌。牌多时叠得很紧，手指按住滑动，指到的那张会放大，松手才出，免得点错。
 */
export function Hand(props: {
  cards: Card[]
  className: string
  isEnabled: (id: number) => boolean
  isPicked: (id: number) => boolean
  isFresh: (id: number) => boolean
  isJump: (id: number) => boolean
  /** 正在选几张一起出 */
  selecting: boolean
  pending: boolean
  onPick: (id: number) => void
}) {
  const { cards, className, isEnabled, isPicked, isFresh, isJump, selecting, pending, onPick } = props
  const [pointed, setPointed] = useState<number | null>(null)
  /** 这次按下之后滑到过别的牌：由松手的位置决定，浏览器的点击不算 */
  const slid = useRef(false)
  const slots = fan(cards.length)

  const point = (e: PointerEvent<HTMLUListElement>) => {
    const id = cardAt(e)
    if (id === pointed) return
    if (pointed !== null && e.buttons > 0 && e.pointerType !== 'mouse') slid.current = true
    setPointed(id)
  }
  const release = (e: PointerEvent<HTMLUListElement>) => {
    const id = cardAt(e)
    if (slid.current && id !== null && isEnabled(id) && !pending) onPick(id)
    if (e.pointerType !== 'mouse') setPointed(null)
  }

  return (
    <ul
      className={`uno-hand ${className}${selecting ? ' is-selecting' : ''}`}
      style={{ '--n': cards.length } as CSSProperties}
      aria-label={`你的手牌，${cards.length} 张`}
      onPointerDown={(e) => {
        slid.current = false
        setPointed(cardAt(e))
      }}
      onPointerMove={point}
      onPointerUp={release}
      onPointerCancel={() => setPointed(null)}
      onPointerLeave={() => setPointed(null)}
    >
      {cards.map((card, index) => {
        const { offset, angle, drop } = slots[index]!
        const enabled = isEnabled(card.id)
        const picked = isPicked(card.id)
        const state = [
          'uno-pick',
          enabled && 'is-playable',
          picked && 'is-chosen',
          isFresh(card.id) && 'is-fresh',
          pointed === card.id && 'is-pointed',
        ]
        return (
          <li
            key={card.id}
            data-card={card.id}
            className={pointed === card.id ? 'is-pointed' : undefined}
            style={{ '--offset': offset, '--angle': `${angle}deg`, '--drop': drop } as CSSProperties}
          >
            <button
              type="button"
              className={state.filter(Boolean).join(' ')}
              disabled={!enabled || pending}
              aria-pressed={selecting ? picked : undefined}
              aria-label={`${isJump(card.id) ? '抢出' : '出'}${cardName(card)}`}
              // 键盘和读屏软件触发的点击 detail 是 0，前面没有按下的动作，和滑动无关
              onClick={(e) => (e.detail === 0 || !slid.current) && onPick(card.id)}
            >
              <CardFace card={card} />
            </button>
          </li>
        )
      })}
    </ul>
  )
}

/** 指着哪张牌。放大的牌会盖住右边的邻居，所以取叠在一起的牌里最靠右的，也就是平时露在外面的那张 */
function cardAt(e: PointerEvent<HTMLUListElement>): number | null {
  const items = document
    .elementsFromPoint(e.clientX, e.clientY)
    .map((element) => element.closest<HTMLElement>('[data-card]'))
    .filter((item) => item !== null && e.currentTarget.contains(item))
  const all = [...e.currentTarget.children]
  const last = Math.max(...items.map((item) => all.indexOf(item!)))
  const id = (all[last] as HTMLElement | undefined)?.dataset.card
  return id === undefined ? null : Number(id)
}
