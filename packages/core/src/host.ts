/** The destination host: default applied, trailing slashes removed. */
export const normalizeHost = (host: unknown): string =>
  (typeof host === 'string' ? host : 'https://in.periscat.com').replace(/\/+$/, '')
