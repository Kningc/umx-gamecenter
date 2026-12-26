// 检查构建产物：假登录不能进生产代码，规则和密钥不能进浏览器代码。
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const dist = fileURLToPath(new URL('../.cloudflare/output/v1/workers/default', import.meta.url))
const files = readdirSync(dist, { recursive: true })
  .map((f) => join(dist, f))
  .filter((f) => statSync(f).isFile() && !f.endsWith('.map'))
const isClient = (f) => f.startsWith(join(dist, 'assets'))
const client = files.filter(isClient)
const server = files.filter((f) => !isClient(f))
const has = (list, text) => list.filter((f) => readFileSync(f, 'utf8').includes(text))

const problems = []
if (!client.length || !server.length) problems.push('没有找到完整的构建产物，先运行 npm run build')
if (!has(server, 'HOST_ALLOWLIST').length) problems.push('服务器产物里找不到白名单代码，检查脚本可能已失效')
for (const marker of ['DEV_LOGIN', '/auth/dev?'])
  for (const f of has(files, marker)) problems.push(`${f} 含有本地假登录`)
for (const marker of ['SESSION_SECRET', 'HOST_ALLOWLIST', 'already_picked'])
  for (const f of has(client, marker)) problems.push(`${f} 含有服务器代码（${marker}）`)

if (problems.length) {
  console.error(problems.join('\n'))
  process.exit(1)
}
const size = client.filter((f) => f.endsWith('.js')).reduce((n, f) => n + statSync(f).size, 0)
console.log(`产物检查通过，浏览器脚本共 ${(size / 1024).toFixed(0)} KB（未压缩）`)
