// 检查 docs/architecture.md 里的依赖规则。有违反就报错退出。
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const src = join(root, 'src')
const files = readdirSync(src, { recursive: true })
  .filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f) && f !== 'engine/testkit.ts')
  .map((f) => f.replaceAll('\\', '/'))
const gameIds = readdirSync(join(src, 'games'), { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)

/** 文件属于哪一层 */
function layerOf(file) {
  const [top, second, third] = file.split('/')
  if (top === 'games') {
    if (!third) return `games/${second.replace(/\.ts$/, '')}`
    return third === 'board' ? `game:${second}:board` : `game:${second}:${third.replace(/\.ts$/, '')}`
  }
  if (file === 'worker/runners/types.ts') return 'runner-types'
  if (top === 'worker') return third ? `worker/${second}` : 'worker'
  if (top === 'client') return second === 'ui' ? 'client/ui' : 'client'
  return top
}

/** 每一层允许引用的层和 npm 包；同层互相引用总是允许 */
function allowed(layer) {
  const game = /^game:([^:]+):(.+)$/.exec(layer)
  if (game) {
    const [, id, part] = game
    if (part === 'board') return ['engine', 'client/ui', `game:${id}:rules`, `game:${id}:meta`, 'npm:react']
    // 规则可以拆成几个文件，互相引用，但不能引用牌桌
    return ['engine', `game:${id}:*`]
  }
  return {
    engine: [],
    protocol: ['engine', 'npm:zod/mini'],
    'games/catalog': ['engine', ...gameIds.map((id) => `game:${id}:meta`)],
    'games/rules': ['engine', ...gameIds.map((id) => `game:${id}:rules`)],
    'games/boards': ['engine', ...gameIds.map((id) => `game:${id}:board`), 'npm:react'],
    'runner-types': ['engine', 'protocol'],
    'worker/auth': ['protocol'],
    'worker/room': ['engine', 'protocol', 'games/catalog', 'runner-types', 'npm:cloudflare:workers'],
    'worker/runners': ['engine', 'protocol', 'games/rules', 'runner-types'],
    // 组装和路由，可以引用 worker 下的一切
    worker: [
      'protocol',
      'games/catalog',
      'games/rules',
      'runner-types',
      'worker/auth',
      'worker/room',
      'worker/runners',
      'npm:cloudflare:workers',
    ],
    'client/ui': ['npm:react'],
    client: ['protocol', 'games/boards', 'games/catalog', 'client/ui', 'npm:react', 'npm:react-dom/client'],
  }[layer]
}

const problems = []
for (const file of files) {
  const text = readFileSync(join(src, file), 'utf8')
  const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '')
  const layer = layerOf(file)
  const rules = allowed(layer)
  if (!rules) {
    problems.push(`${file}：不属于任何已定义的层`)
    continue
  }
  for (const [, specifier] of code.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"]([^'"]+)['"]/g)) {
    if (specifier.endsWith('.css')) continue
    const target = specifier.startsWith('.')
      ? layerOf(relative(src, join(src, dirname(file), specifier)).replaceAll('\\', '/'))
      : `npm:${specifier}`
    const sameGame = /^(game:[^:]+:)(?!board$)/.exec(target)?.[1]
    if (target !== layer && !rules.includes(target) && !rules.includes(`${sameGame}*`))
      problems.push(`${file}：${layer} 不能引用 ${target}（${specifier}）`)
  }
  // 只导入类型，规则代码才不会打包给浏览器；要共用的常量放 meta.ts
  if (layer.endsWith(':board') && /import\s+(?!type\b)[^'"]*['"][^'"]*\/rules\.ts['"]/.test(code))
    problems.push(`${file}：牌桌只能用 import type 引用 rules.ts`)
  if (/^(worker|client|runner)/.test(layer))
    for (const id of gameIds)
      if (new RegExp(`\\b${id}\\b`, 'i').test(code)) problems.push(`${file}：不应出现具体游戏的名字 “${id}”`)
  if (
    layer.startsWith('game:') &&
    !layer.endsWith(':board') &&
    /\b(Date\.now|new Date|Math\.random|crypto|fetch|setTimeout|setInterval)\b/.test(code)
  )
    problems.push(`${file}：规则里不能用时钟、随机源或网络，请用 ctx`)
}

// 每个游戏都要有规则和测试，并跑通用测试套件。
// 还没登记到目录里的游戏玩家看不到，可以先合并规则，牌桌之后再补。
const catalog = readFileSync(join(src, 'games/catalog.ts'), 'utf8')
for (const id of gameIds) {
  const dir = join(src, 'games', id)
  if (!/^[a-z][a-z0-9-]*$/.test(id)) problems.push(`games/${id}：目录名只能用小写字母、数字和连字符`)
  const required = ['meta.ts', 'rules.ts', 'rules.test.ts']
  if (catalog.includes(`'./${id}/meta.ts'`)) required.push('board/board.tsx')
  for (const name of required) if (!existsSync(join(dir, name))) problems.push(`games/${id}：缺少 ${name}`)
  const test = join(dir, 'rules.test.ts')
  if (existsSync(test) && !readFileSync(test, 'utf8').includes('testGameContract('))
    problems.push(`games/${id}/rules.test.ts：没有调用 testGameContract`)
}

if (problems.length) {
  console.error(`依赖规则有 ${problems.length} 处违反：\n${problems.map((p) => `  ${p}`).join('\n')}`)
  process.exit(1)
}
console.log(`依赖规则检查通过（${files.length} 个文件）`)
