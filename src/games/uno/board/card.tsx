import type { Card } from '../rules.ts'
import { COLOR_NAMES, cardName } from './text.ts'

function FaceSymbol({ card }: { card: Card }) {
  const { face } = card
  switch (face.kind) {
    case 'number':
      // 6 和 9 倒过来分不清，加下划线
      return <span className={face.value === 6 || face.value === 9 ? 'uno-underline' : undefined}>{face.value}</span>
    case 'draw2':
      return <span>+2</span>
    case 'wild4':
      return <span>+4</span>
    case 'skip':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="8" />
          <path d="M6.5 17.5 17.5 6.5" />
        </svg>
      )
    case 'reverse':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 9h14l-4-4M20 15H6l4 4" />
        </svg>
      )
    case 'wild':
      return <span className="uno-wild-word">变色</span>
  }
}

/** 牌面。角上写着颜色，不靠颜色也能分辨。 */
export function CardFace({ card, large = false }: { card: Card; large?: boolean }) {
  return (
    <span
      className={`uno-card is-${card.color ?? 'wild'}${large ? ' is-large' : ''}`}
      role="img"
      aria-label={cardName(card)}
    >
      <span className="uno-corner" aria-hidden="true">
        {card.color ? COLOR_NAMES[card.color] : '万能'}
      </span>
      <span className="uno-symbol" aria-hidden="true">
        <FaceSymbol card={card} />
      </span>
    </span>
  )
}
