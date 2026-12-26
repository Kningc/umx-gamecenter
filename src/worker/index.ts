import { catalog, defaultGameId } from '../games/catalog.ts'
import { turnRules } from '../games/rules.ts'
import { handleApi } from './api.ts'
import { RoomShell } from './room/room-shell.ts'
import { turnRunnerKind } from './runners/turn.ts'

export { LobbyDO } from './lobby-do.ts'

const setup = {
  games: catalog,
  defaultGameId,
  // 以后加 realtime
  runners: { turn: turnRunnerKind(turnRules) },
}

export class RoomDO extends RoomShell {
  protected override setup() {
    return setup
  }
}

export default {
  async fetch(request, env) {
    try {
      return await handleApi(request, env, defaultGameId)
    } catch (error) {
      console.error('请求出错', error)
      return Response.json({ error: 'internal_error' }, { status: 500 })
    }
  },
} satisfies ExportedHandler<Env>
