import type { CardBack } from '../rules.ts'
import { COLOR_NAMES, cardName } from './text.ts'

function FaceSymbol({ card }: { card: CardBack }) {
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
    case 'draw1':
      return <span>+1</span>
    case 'wild2':
      return <span>+2</span>
    case 'draw5':
      return <span>+5</span>
    case 'skipAll':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="9" cy="12" r="6" />
          <path d="M4.8 16.2 13.2 7.8M14.5 6.5a6 6 0 1 1 0 11" />
        </svg>
      )
    case 'flip':
      return (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 9.5h11v11H3zM8 5.5V3.5h13v13h-3" />
        </svg>
      )
    case 'wildColor':
      return <span className="uno-wild-word">抽色</span>
    case 'wild':
      return <span className="uno-wild-word">变色</span>
  }
}

/** 牌面。角上写着颜色，不靠颜色也能分辨。 */
export function CardFace({ card, large = false }: { card: CardBack; large?: boolean }) {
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
