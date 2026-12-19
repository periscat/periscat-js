// replaced at build time with the version in package.json (tsup `define`, vitest `define`)
declare const __SDK_VERSION__: string

export const SDK = { name: '@atalvik/web', version: __SDK_VERSION__ }
