import type { Ctx, GameRules, Step } from '../../engine/turn.ts'
import type { Seat } from '../../engine/types.ts'

export const PICKS = ['rock', 'paper', 'scissors'] as const
export type Pick = (typeof PICKS)[number]

export interface RpsOptions {
  target: number
}
export interface RpsState {
  target: number
  picks: (Pick | null)[]
  scores: number[]
  round: number
  /** 连续几轮没人出手，用来结束没人玩的对局 */
  idleRounds: number
  deadline: number
  left: Seat | null
}
export type RpsAction = { type: 'pick'; pick: Pick }
export type RpsEvent =
  | { type: 'picked'; seat: Seat }
  | { type: 'revealed'; round: number; picks: (Pick | null)[]; winner: Seat | null }
export interface RpsView {
  target: number
  round: number
  scores: number[]
  myPick: Pick | null
  picked: boolean[]
  /** 对局结束后为 null */
  deadline: number | null
}

const ROUND_MS = 15_000
const MAX_IDLE_ROUNDS = 3
const BEATS: Record<Pick, Pick> = { rock: 'scissors', paper: 'rock', scissors: 'paper' }

function roundWinner([a, b]: (Pick | null)[]): Seat | null {
  if (!a && !b) return null
  if (!b) return 0
  if (!a) return 1
  if (a === b) return null
  return BEATS[a] === b ? 0 : 1
}

function reveal(state: RpsState, now: number): Step<RpsState, RpsEvent> {
  const winner = roundWinner(state.picks)
  const idle = state.picks.every((p) => p === null)
  return {
    state: {
      ...state,
      picks: [null, null],
      scores: state.scores.map((s, seat) => (seat === winner ? s + 1 : s)),
      round: state.round + 1,
      idleRounds: idle ? state.idleRounds + 1 : 0,
      deadline: now + ROUND_MS,
    },
    events: [{ type: 'revealed', round: state.round, picks: state.picks, winner }],
  }
}

export const rpsRules: GameRules<RpsState, RpsAction, RpsView, RpsOptions, RpsEvent> = {
  id: 'rps',
  stateVersion: 1,
  seats: { min: 2, max: 2 },

  parseOptions(raw) {
    const target = (raw as Partial<RpsOptions> | null | undefined)?.target
    return { target: target === 1 || target === 3 || target === 5 ? target : 3 }
  },

  parseAction(raw) {
    const action = raw as Partial<RpsAction> | null | undefined
    if (action?.type !== 'pick' || !PICKS.includes(action.pick as Pick)) return null
    return { type: 'pick', pick: action.pick as Pick }
  },

  setup({ options }, ctx) {
    return {
      state: {
        target: options.target,
        picks: [null, null],
        scores: [0, 0],
        round: 1,
        idleRounds: 0,
        deadline: ctx.now + ROUND_MS,
        left: null,
      },
      events: [],
    }
  },

  act(state, seat, action, ctx: Ctx) {
    if (rpsRules.outcome(state)) return { ok: false, code: 'game_over' }
    if (state.picks[seat]) return { ok: false, code: 'already_picked' }
    const next = { ...state, picks: state.picks.map((p, i) => (i === seat ? action.pick : p)) }
    const picked: RpsEvent = { type: 'picked', seat }
    if (next.picks.some((p) => p === null)) return { ok: true, step: { state: next, events: [picked] } }
    const step = reveal(next, ctx.now)
    return { ok: true, step: { state: step.state, events: [picked, ...step.events] } }
  },

  leave: (state, seat) => ({ state: { ...state, left: state.left ?? seat }, events: [] }),

  deadline: (state) => (rpsRules.outcome(state) ? null : state.deadline),
  timeout: (state, ctx) => reveal(state, ctx.now),

  view: (state, viewer) => ({
    target: state.target,
    round: state.round,
    scores: state.scores,
    myPick: viewer === 'spectator' ? null : (state.picks[viewer] ?? null),
    picked: state.picks.map((p) => p !== null),
    deadline: rpsRules.deadline(state),
  }),

  // picked 只说明谁出了手，不含出的是什么
  redact: (event) => event,

  outcome(state) {
    const { scores } = state
    if (state.left !== null) return { winners: [1 - state.left], scores }
    const winner = scores.findIndex((s) => s >= state.target)
    if (winner >= 0) return { winners: [winner], ranking: [[winner], [1 - winner]], scores }
    if (state.idleRounds >= MAX_IDLE_ROUNDS) return { winners: [], scores }
    return null
  },

  bot: (view, rng) => (view.myPick ? null : { type: 'pick', pick: PICKS[rng.int(3)]! }),
}
