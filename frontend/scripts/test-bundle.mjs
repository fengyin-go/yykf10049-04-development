// 用 esbuild 把带 @ 路径别名的 TS 源码打成 ESM，供 node:test 直接加载。
// 测试只读这份打包产物，不在业务源码目录里放任何测试夹具。
// 多个测试文件都会 import 本模块，构建只执行一次。
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')

const entryOut = [
  [resolve(root, 'src/domain/verification.ts'), resolve(root, 'scripts/bundled/verification.mjs')],
  [resolve(root, 'src/api/local-service.ts'), resolve(root, 'scripts/bundled/local-service.mjs')],
]

globalThis.__TEST_BUNDLE_PROMISE__ ??= Promise.all(
  entryOut.map(([entryPoints, outfile]) =>
    build({
      entryPoints: [entryPoints],
      outfile,
      bundle: true,
      format: 'esm',
      platform: 'node',
      alias: { '@': resolve(root, 'src') },
    }),
  ),
)
await globalThis.__TEST_BUNDLE_PROMISE__

// localStorage 垫片：在导入 local-service 之前装好，模拟浏览器持久层。
const memory = new Map()
globalThis.window = {
  localStorage: {
    getItem: (key) => (memory.has(key) ? memory.get(key) : null),
    setItem: (key, value) => memory.set(key, String(value)),
    removeItem: (key) => memory.delete(key),
    clear: () => memory.clear(),
  },
}
globalThis.localStorage = globalThis.window.localStorage

export { memory }
