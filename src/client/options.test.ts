import { expect, it } from 'vitest'
import { changedRules, currentPreset, type Meta, plainFields, presetOptions, ruleGroups } from './options.ts'

const choices = [
  { value: 'a', label: '甲' },
  { value: 'b', label: '乙' },
]
const meta: Meta = {
  id: 'x',
  name: 'x',
  tagline: '',
  mode: 'turn',
  seats: { min: 2, max: 4 },
  options: [
    { key: 'time', label: '时限', choices, default: 'a' },
    { key: 'draw', label: '摸牌', group: '一组', choices, default: 'a' },
    { key: 'last', label: '最后一张', group: '二组', choices, default: 'a' },
    { key: 'pass', label: '留牌', group: '一组', choices, default: 'a' },
  ],
  presets: [
    { id: 'plain', name: '默认', tagline: '', options: {} },
    { id: 'fun', name: '好玩', tagline: '', options: { draw: 'b' } },
  ],
}
const [plain, fun] = meta.presets!

it('选预设：没写的规则恢复默认，不碰没有分组的选项', () => {
  expect(presetOptions(meta, fun!)).toEqual({ draw: 'b', last: 'a', pass: 'a' })
})

it('当前是哪个预设，由内容决定；没有分组的选项不影响', () => {
  expect(currentPreset(meta, { time: 'b', draw: 'b', last: 'a', pass: 'a' })).toBe(fun)
  expect(currentPreset(meta, { time: 'b', draw: 'b', last: 'b', pass: 'a' })).toBeNull()
})

it('旧房间缺少的选项按默认值算', () => {
  expect(currentPreset(meta, { time: 'a' })).toBe(plain)
  expect(changedRules(meta, { time: 'b' })).toEqual([])
})

it('列出改过的规则', () => {
  expect(changedRules(meta, { time: 'b', draw: 'a', last: 'b', pass: 'b' })).toEqual([
    { label: '最后一张', choice: '乙' },
    { label: '留牌', choice: '乙' },
  ])
})

it('不起作用的选项不显示', () => {
  const extra = { key: 'score', label: '计分', choices, default: 'a', hiddenWhen: { key: 'time', value: 'a' } }
  const more: Meta = { ...meta, options: [...meta.options, extra] }
  const keys = (options: Record<string, unknown>) => plainFields(more, options).map((field) => field.key)
  expect(keys({ time: 'a' })).toEqual(['time'])
  expect(keys({})).toEqual(['time'])
  expect(keys({ time: 'b' })).toEqual(['time', 'score'])
})

it('分组按出现的先后排', () => {
  expect(ruleGroups(meta).map((g) => [g.name, g.fields.map((f) => f.key)])).toEqual([
    ['一组', ['draw', 'pass']],
    ['二组', ['last']],
  ])
})
