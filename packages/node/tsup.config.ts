import { defineConfig } from 'tsup'

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  // inline the private core types so the published .d.ts never mentions it
  dts: {
    resolve: [/^@atalvik\/core/],
    compilerOptions: { baseUrl: '.', paths: { '@atalvik/core': ['../core/src/index.ts'] } },
  },
  noExternal: ['@atalvik/core'],
  clean: true,
  platform: 'node',
  target: 'node20',
})
