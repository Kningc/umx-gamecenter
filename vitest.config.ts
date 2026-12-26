import { cloudflareTest } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'unit', include: ['src/**/*.test.ts'], environment: 'node' } },
      {
        plugins: [
          cloudflareTest({
            config: true,
            main: './test/worker/entry.ts',
            miniflare: {
              bindings: {
                SESSION_SECRET: 'test-only-secret-0123456789-0123456789',
                HOST_ALLOWLIST: '[{"id":1,"note":"房主"},{"id":2,"note":"另一个房主"}]',
                GITHUB_CLIENT_ID: 'test-client',
                GITHUB_CLIENT_SECRET: 'test-secret',
              },
              durableObjects: {
                FAKE_ROOM: { className: 'FakeRoomDO', useSQLite: true },
                // 测试工具只能通过绑定列出 DO
                ROOM_IDS: { className: 'RoomDO', useSQLite: true },
                LOBBY_IDS: { className: 'LobbyDO', useSQLite: true },
              },
            },
          }),
        ],
        test: { name: 'worker', include: ['test/worker/**/*.test.ts'] },
      },
    ],
  },
})
