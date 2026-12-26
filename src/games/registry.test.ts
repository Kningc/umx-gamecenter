import { expect, it } from 'vitest'
import { catalog } from './catalog.ts'
import { turnRules } from './rules.ts'

it('目录和规则注册表一致', () => {
  expect(Object.keys(turnRules).sort()).toEqual(Object.keys(catalog).sort())
  for (const [id, meta] of Object.entries(catalog)) {
    const rules = turnRules[id]!
    expect(rules.id).toBe(id)
    expect(rules.seats).toEqual(meta.seats)
    // 元信息里的默认值必须和规则的默认值相同
    const defaults = Object.fromEntries(meta.options.map((o) => [o.key, o.default]))
    expect(rules.parseOptions({})).toEqual(defaults)
    for (const option of meta.options)
      for (const choice of option.choices)
        expect(rules.parseOptions({ [option.key]: choice.value })).toMatchObject({ [option.key]: choice.value })
  }
})
