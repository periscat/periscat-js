import { readFileSync } from 'node:fs'
import { defineConfig } from 'vitest/config'

const version = (pkg: string): string => JSON.parse(readFileSync(new URL(`./packages/${pkg}/package.json`, import.meta.url), 'utf8')).version
if (version('web') !== version('node')) throw new Error('web and node must have the same version')

export default defineConfig({
  define: { __SDK_VERSION__: JSON.stringify(version('web')) },
  test: { include: ['packages/*/src/**/*.test.ts', 'scripts/**/*.test.ts'] },
})
