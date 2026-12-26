import { bindings, defineConfig, exports } from 'cf/config'
import * as entrypoint from './src/worker/index.ts' with { type: 'cf-worker' }

export default defineConfig({
  worker: {
    name: 'game-center',
    compatibilityDate: '2026-12-01',
    entrypoint,
    // 只走自有域名，避免绕过域名上的限流规则。上线前在这里加 domains: ['你的域名']
    workersDev: false,
    previewUrls: false,
    observability: { enabled: true },
    assets: {
      notFoundHandling: 'single-page-application',
      runWorkerFirst: ['/api/*'],
    },
    env: {
      // 改成 '1' 后拒绝所有建房和进房
      MAINTENANCE: bindings.text<string>('0'),
      SESSION_SECRET: bindings.secret(),
      HOST_ALLOWLIST: bindings.secret(),
      GITHUB_CLIENT_ID: bindings.secret(),
      GITHUB_CLIENT_SECRET: bindings.secret(),
    },
    // DO 类由这里声明；改类名要分几次发布，不要直接改
    exports: {
      RoomDO: exports.durableObject({ storage: 'sqlite' }),
      LobbyDO: exports.durableObject({ storage: 'sqlite' }),
    },
  },
})
