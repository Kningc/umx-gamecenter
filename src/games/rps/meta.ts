import type { GameMeta } from '../../engine/types.ts'

export const rpsMeta: GameMeta = {
  id: 'rps',
  name: '猜拳',
  tagline: '两个人，同时出手',
  mode: 'turn',
  seats: { min: 2, max: 2 },
  options: [
    {
      key: 'target',
      label: '先赢几轮',
      choices: [
        { value: 1, label: '1 轮' },
        { value: 3, label: '3 轮' },
        { value: 5, label: '5 轮' },
      ],
      default: 3,
    },
  ],
  errors: { already_picked: '这一轮已经出过了' },
}
