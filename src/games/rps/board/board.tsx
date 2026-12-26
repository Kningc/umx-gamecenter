import { useEffect, useState } from 'react'
import { Countdown } from '../../../client/ui/countdown.tsx'
import type { BoardProps } from '../../../engine/turn.ts'
import type { Pick, RpsAction, RpsEvent, RpsView } from '../rules.ts'
import './board.css'

const HANDS: { pick: Pick; icon: string; label: string }[] = [
  { pick: 'rock', icon: '✊', label: '石头' },
  { pick: 'scissors', icon: '✌️', label: '剪刀' },
  { pick: 'paper', icon: '🖐️', label: '布' },
]
const icon = (pick: Pick | null) => HANDS.find((h) => h.pick === pick)?.icon ?? '—'

export default function RpsBoard({
  view,
  events,
  seats,
  mySeat,
  pending,
  serverNow,
  act,
}: BoardProps<RpsView, RpsAction, RpsEvent>) {
  const [last, setLast] = useState<Extract<RpsEvent, { type: 'revealed' }> | null>(null)
  useEffect(() => {
    const revealed = events.findLast((e) => e.type === 'revealed')
    if (revealed) setLast(revealed)
  }, [events])

  // 自己始终在下方
  const bottom = mySeat ?? 0
  const top = 1 - bottom
  // 新一轮还没人出手时，继续展示上一轮的结果
  const showLast = last !== null && last.round === view.round - 1 && !view.picked.some(Boolean)

  const hand = (seat: number) => {
    if (showLast) return icon(last.picks[seat] ?? null)
    if (seat === mySeat && view.myPick) return icon(view.myPick)
    return view.picked[seat] ? '🫣' : '…'
  }
  const player = (seat: number) => (
    <div className={`rps-player${showLast && last.winner === seat ? ' is-winner' : ''}`}>
      <div className="rps-name">
        {seats[seat]?.nickname}
        {seat === mySeat && '（你）'}
        {seats[seat]?.left ? ' · 已离开' : seats[seat]?.online ? '' : ' · 离线'}
      </div>
      <div className="rps-hand" role="img" aria-label={view.picked[seat] ? '已出手' : '还没出手'}>
        {hand(seat)}
      </div>
      <div className="rps-score">
        {view.scores[seat]} / {view.target}
      </div>
    </div>
  )

  return (
    <div className="rps">
      {player(top)}
      <div className="rps-middle">
        {view.deadline === null ? (
          '对局结束'
        ) : (
          <>
            第 {view.round} 轮 · <Countdown until={view.deadline} now={serverNow} />
          </>
        )}
      </div>
      {player(bottom)}
      {mySeat !== null && (
        <div className="rps-hands">
          {HANDS.map((h) => (
            <button
              type="button"
              key={h.pick}
              className={view.myPick === h.pick ? 'primary' : ''}
              disabled={pending || view.myPick !== null}
              onClick={() => act({ type: 'pick', pick: h.pick })}
            >
              <span className="rps-icon">{h.icon}</span>
              {h.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
