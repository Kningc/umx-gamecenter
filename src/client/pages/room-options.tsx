import type { RoomCommand, RoomView } from '../../protocol/messages.ts'
import {
  changedRules,
  currentPreset,
  type Meta,
  optionValue,
  plainFields,
  presetOptions,
  ruleGroups,
} from '../options.ts'

type Values = RoomView['options']

/** 开局前的设置。所有人都看得到，只有房主能改。 */
export function RoomOptions(props: {
  meta: Meta
  options: Values
  isHost: boolean
  send: (command: RoomCommand) => void
}) {
  const { meta, options, isHost, send } = props
  const configure = (values: Values) => send({ t: 'room.configure', options: values })
  const groups = ruleGroups(meta)
  const preset = currentPreset(meta, options)
  const changed = changedRules(meta, options)

  return (
    <>
      {plainFields(meta, options).map((field) => (
        <fieldset key={field.key} className="field" disabled={!isHost}>
          <legend>{field.label}</legend>
          <div className="choices">
            {field.choices.map((choice) => (
              <button
                type="button"
                key={String(choice.value)}
                aria-pressed={optionValue(field, options) === choice.value}
                onClick={() => configure({ [field.key]: choice.value })}
              >
                {choice.label}
              </button>
            ))}
          </div>
          {field.help && <p className="muted">{field.help}</p>}
        </fieldset>
      ))}

      {meta.presets && (
        <fieldset className="field" disabled={!isHost}>
          <legend>规则</legend>
          <div className="choices">
            {meta.presets.map((p) => (
              <button
                type="button"
                key={p.id}
                aria-pressed={p === preset}
                onClick={() => configure(presetOptions(meta, p))}
              >
                {p.name}
              </button>
            ))}
          </div>
          <p className="muted">{preset ? preset.tagline : `自定义，改了 ${changed.length} 项`}</p>
          {changed.length > 0 && <ChangedRules rules={changed} />}
        </fieldset>
      )}

      {groups.length > 0 && (
        <details className="rules">
          <summary>{isHost ? '逐项调整规则' : '查看全部规则'}</summary>
          {groups.map((group) => (
            <fieldset key={group.name} className="field" disabled={!isHost}>
              <legend>{group.name}</legend>
              {group.fields.map((field) => {
                const value = optionValue(field, options)
                return (
                  <label key={field.key} className="rule">
                    <span>
                      {field.label}
                      {value !== field.default && <span className="tag">已改</span>}
                    </span>
                    <select
                      value={field.choices.findIndex((c) => c.value === value)}
                      onChange={(e) => configure({ [field.key]: field.choices[Number(e.target.value)]!.value })}
                    >
                      {field.choices.map((choice, index) => (
                        <option key={String(choice.value)} value={index}>
                          {choice.label}
                        </option>
                      ))}
                    </select>
                    {field.help && <span className="muted">{field.help}</span>}
                  </label>
                )
              })}
            </fieldset>
          ))}
        </details>
      )}
    </>
  )
}

/** 对局中随时可以查看这局的规则，中途来观战的人也看得到。 */
export function MatchRules({ meta, options }: { meta: Meta; options: Values }) {
  if (!meta.presets) return null
  const preset = currentPreset(meta, options)
  const changed = changedRules(meta, options)
  return (
    <details className="card rules">
      <summary>这局的规则：{preset ? preset.name : `自定义，改了 ${changed.length} 项`}</summary>
      {changed.length > 0 ? <ChangedRules rules={changed} /> : <p className="muted">{preset?.tagline}</p>}
    </details>
  )
}

function ChangedRules({ rules }: { rules: { label: string; choice: string }[] }) {
  return (
    <ul className="changed">
      {rules.map((rule) => (
        <li key={rule.label}>
          {rule.label}：<strong>{rule.choice}</strong>
        </li>
      ))}
    </ul>
  )
}
