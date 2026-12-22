import { readFileSync } from 'node:fs'
import { defineConfig } from 'tsup'

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  // inline the private core types so the published .d.ts never mentions it
  dts: {
    resolve: [/^@periscat\/core/],
    compilerOptions: { baseUrl: '.', paths: { '@periscat/core': ['../core/src/index.ts'] } },
  },
  noExternal: ['@periscat/core'],
  // the SDK names its own version in every request, without bundling package.json
  define: { __SDK_VERSION__: JSON.stringify(version) },
  clean: true,
  platform: 'node',
  target: 'node20',
})
