import type { GameMeta } from '../../engine/types.ts'

export const unoMeta: GameMeta = {
  id: 'uno',
  name: 'UNO',
  tagline: '最快出完手牌的人赢',
  mode: 'turn',
  seats: { min: 2, max: 10 },
  options: [
    {
      key: 'target',
      label: '赛制',
      choices: [
        { value: 0, label: '一局定胜负' },
        { value: 200, label: '先到 200 分' },
        { value: 500, label: '先到 500 分' },
      ],
      default: 0,
    },
    {
      key: 'turnSeconds',
      label: '每回合时限',
      choices: [
        { value: 15, label: '15 秒' },
        { value: 30, label: '30 秒' },
        { value: 60, label: '60 秒' },
      ],
      default: 30,
    },
  ],
}
