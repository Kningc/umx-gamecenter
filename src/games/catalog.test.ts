import { expect, it } from 'vitest'
import { catalog } from './catalog.ts'
import { turnRules } from './rules.ts'

const games = Object.values(catalog)

it.each(games)('$id：选项的默认值在可选的值里，规则认识每一个值', (game) => {
  for (const option of game.options) {
    expect(option.choices.map((c) => c.value)).toContain(option.default)
    if (option.hiddenWhen) {
      const other = game.options.find((o) => o.key === option.hiddenWhen!.key)
      expect(other?.choices.map((c) => c.value)).toContain(option.hiddenWhen.value)
    }
    for (const { value } of option.choices)
      expect(turnRules[game.id]!.parseOptions({ [option.key]: value })).toMatchObject({ [option.key]: value })
  }
})

it.each(games.filter((g) => g.presets))('$id：预设只设置有分组的选项，值都有效，第一个是默认规则', (game) => {
  const grouped = new Map(game.options.filter((o) => o.group).map((o) => [o.key, o]))
  for (const preset of game.presets!) {
    for (const [key, value] of Object.entries(preset.options)) {
      expect(
        grouped.get(key)?.choices.map((c) => c.value),
        `${preset.id} 的 ${key}`,
      ).toContain(value)
      expect(value, `${preset.id} 的 ${key} 和默认值一样，不用写`).not.toBe(grouped.get(key)!.default)
    }
  }
  expect(game.presets![0]!.options).toEqual({})
  // 内容相同的预设，界面上分不清选的是哪个
  expect(new Set(game.presets!.map((p) => JSON.stringify(Object.entries(p.options).sort()))).size).toBe(
    game.presets!.length,
  )
})
