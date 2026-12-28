export type Seat = number
export type Viewer = Seat | 'spectator'

/** 对局结果，所有玩法共用。平局或合作失败时 winners 为空。 */
export interface Outcome {
  winners: Seat[]
  /** 从高到低；同一组表示并列 */
  ranking?: Seat[][]
  scores?: number[]
}

export type OptionValue = string | number | boolean

/** 房间里可以调的一个开关。界面按它自动生成，不用为每个游戏写设置页。 */
export interface OptionField {
  key: string
  label: string
  /** 一句话说明，选项名说不清时才写 */
  help?: string
  /** 有分组的开关收在“调整规则”里，由预设统一设置；没有分组的一直显示，预设不改它 */
  group?: string
  /** 另一个选项是这个值时，这一项不起作用，设置页不显示它 */
  hiddenWhen?: { key: string; value: OptionValue }
  choices: { value: OptionValue; label: string }[]
  default: OptionValue
}

/** 一组搭配好的规则。只写和默认值不同的开关，其余有分组的开关都恢复默认。 */
export interface OptionPreset {
  id: string
  name: string
  tagline: string
  options: Record<string, OptionValue>
}

/** 游戏元信息，服务器和浏览器都能用，不含规则代码。 */
export interface GameMeta {
  id: string
  name: string
  tagline: string
  /** 玩法，决定用哪个运行器 */
  mode: 'turn'
  /** 对局时怎么显示。landscape 是全屏横屏，竖着拿手机时整个画面转 90 度；不写就放在普通页面里 */
  layout?: 'landscape'
  seats: { min: number; max: number }
  options: OptionField[]
  /** 第一个应当全是默认值 */
  presets?: OptionPreset[]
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
