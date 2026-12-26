declare namespace Cloudflare {
  interface Env {
    ROOM_IDS: DurableObjectNamespace
    LOBBY_IDS: DurableObjectNamespace
    FAKE_ROOM: DurableObjectNamespace<import('./entry.ts').FakeRoomDO>
  }
}
