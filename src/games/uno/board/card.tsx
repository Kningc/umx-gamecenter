import type { CardBack, Color } from '../rules.ts'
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

/** 每种颜色有自己的底纹形状，分不清颜色也能认牌。正反面对应的颜色用同一种 */
function Motif({ color }: { color: Color }) {
  switch (color) {
    case 'red':
    case 'pink':
      return <circle cx="50" cy="50" r="40" />
    case 'yellow':
    case 'orange':
      return <path d="M50 10 92 84H8Z" />
    case 'green':
    case 'teal':
      return <rect x="14" y="14" width="72" height="72" rx="12" />
    case 'blue':
    case 'violet':
      return <path d="M50 6 94 50 50 94 6 50Z" />
  }
}

/** 牌背。图案由皮肤决定，svg 只在图片缩小后看不清时才显示，见 board.css */
export function BackFace({ large = false }: { large?: boolean }) {
  return (
    <span className={`uno-card uno-back${large ? ' is-large' : ''}`} aria-hidden="true">
      <svg viewBox="0 0 40 60" aria-hidden="true">
        <path d="M20 14 31 30 20 46 9 30Z" />
        <path d="M20 23 25 30 20 37 15 30Z" fill="currentColor" />
      </svg>
    </span>
  )
}

/** 牌面。角上写着颜色和数字，不靠颜色也能分辨。 */
export function CardFace({ card, large = false }: { card: CardBack; large?: boolean }) {
  return (
    <span
      className={`uno-card is-${card.color ?? 'wild'}${large ? ' is-large' : ''}`}
      role="img"
      aria-label={cardName(card)}
    >
      {card.color && (
        <svg className="uno-motif" viewBox="0 0 100 100" aria-hidden="true">
          <Motif color={card.color} />
        </svg>
      )}
      <span className="uno-corner" aria-hidden="true">
        <span>{card.color ? COLOR_NAMES[card.color] : '万能'}</span>
        {/* 牌叠起来时只露出左边一条，数字也要在角上写一遍 */}
        <span className="uno-corner-symbol">
          <FaceSymbol card={card} />
        </span>
      </span>
      <span className="uno-symbol" aria-hidden="true">
        <FaceSymbol card={card} />
      </span>
    </span>
  )
}
