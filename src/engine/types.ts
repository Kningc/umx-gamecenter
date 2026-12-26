export type Seat = number
export type Viewer = Seat | 'spectator'

/** 对局结果，所有玩法共用。平局或合作失败时 winners 为空。 */
export interface Outcome {
  winners: Seat[]
  /** 从高到低；同一组表示并列 */
  ranking?: Seat[][]
  scores?: number[]
}

/** 房间里可以调的一个开关。界面按它自动生成，不用为每个游戏写设置页。 */
export interface OptionField {
  key: string
  label: string
  choices: { value: string | number | boolean; label: string }[]
  default: string | number | boolean
}

/** 游戏元信息，服务器和浏览器都能用，不含规则代码。 */
export interface GameMeta {
  id: string
  name: string
  tagline: string
  /** 玩法，决定用哪个运行器 */
  mode: 'turn'
  seats: { min: number; max: number }
  options: OptionField[]
  /** 规则返回的错误代码对应的提示；没写的用通用提示 */
  errors?: Record<string, string>
}

/** 牌桌上一个座位的展示信息。 */
export interface SeatInfo {
  nickname: string
  online: boolean
  /** 已经永久离开这一局 */
  left: boolean
}
