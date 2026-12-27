import type { catalog } from '../games/catalog.ts'

export type Meta = (typeof catalog)[string]
type Field = Meta['options'][number]
type Preset = NonNullable<Meta['presets']>[number]
type Values = Record<string, unknown>

/** 房间可能是更新之前建的，缺少后来新加的选项，这时按默认值显示 */
export const optionValue = (field: Field, options: Values): unknown => options[field.key] ?? field.default

/** 没有分组、现在起作用的选项 */
export const plainFields = (meta: Meta, options: Values) =>
  meta.options.filter((field) => {
    if (field.group) return false
    const { hiddenWhen } = field
    const other = meta.options.find((f) => f.key === hiddenWhen?.key)
    return !hiddenWhen || !other || optionValue(other, options) !== hiddenWhen.value
  })

const grouped = (meta: Meta) => meta.options.filter((field) => field.group)

/** 选预设时要发送的内容：预设没写的规则恢复默认，没有分组的选项不动 */
export function presetOptions(meta: Meta, preset: Preset): Values {
  return Object.fromEntries(grouped(meta).map((field) => [field.key, preset.options[field.key] ?? field.default]))
}

/** 房间不保存选了哪个预设，靠比较得出，所以名字和内容不会对不上。都不一样时返回 null */
export function currentPreset(meta: Meta, options: Values): Preset | null {
  const matches = (preset: Preset) => {
    const wanted = presetOptions(meta, preset)
    return grouped(meta).every((field) => optionValue(field, options) === wanted[field.key])
  }
  return meta.presets?.find(matches) ?? null
}

/** 和默认值不同的规则 */
export function changedRules(meta: Meta, options: Values): { label: string; choice: string }[] {
  return grouped(meta).flatMap((field) => {
    const value = optionValue(field, options)
    if (value === field.default) return []
    return [{ label: field.label, choice: field.choices.find((c) => c.value === value)?.label ?? '' }]
  })
}

/** 按出现的先后分组 */
export function ruleGroups(meta: Meta): { name: string; fields: Field[] }[] {
  const groups = new Map<string, Field[]>()
  for (const field of grouped(meta)) {
    const name = field.group!
    groups.set(name, [...(groups.get(name) ?? []), field])
  }
  return [...groups].map(([name, fields]) => ({ name, fields }))
}
