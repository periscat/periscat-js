/// <reference types="node" />
// The release path, run for real with a stand-in `npm` on the PATH: nothing here talks to a registry.
import { execFileSync, execSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'

const root = fileURLToPath(new URL('..', import.meta.url))
const script = (name: string) => join(root, 'scripts', name).replaceAll('\\', '/')

// on Windows a plain "bash" can be the WSL launcher: use the one that comes with git
const bash =
  process.platform === 'win32' ? join(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), '../../../bin/bash.exe') : 'bash'

// npm's own parser of the arguments it receives, from the installed npm
const npmDir = [
  join(execSync('npm root -g', { encoding: 'utf8' }).trim(), 'npm'),
  join(dirname(process.execPath), 'node_modules/npm'),
  join(dirname(process.execPath), '../lib/node_modules/npm'),
].find((dir) => existsSync(join(dir, 'node_modules/npm-package-arg')))!
const npa = createRequire(import.meta.url)(join(npmDir, 'node_modules/npm-package-arg')) as (
  arg: string,
  where: string,
) => { type: string; fetchSpec: string | null }

const temps: string[] = []
afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true })
})
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'periscat-release-'))
  temps.push(dir)
  return dir
}

const TARBALLS = ['periscat-web-0.1.0.tgz', 'periscat-node-0.1.0.tgz']

/** A .tgz shaped like `npm pack` makes them, holding these files. */
function tarball(file: string, files: Record<string, string>) {
  const from = temp()
  mkdirSync(join(from, 'package'))
  for (const [name, text] of Object.entries(files)) writeFileSync(join(from, 'package', name), text)
  // relative paths only: GNU tar reads "C:..." as a remote host
  execFileSync(bash, ['-c', 'tar -czf out.tgz package'], { cwd: from })
  writeFileSync(file, readFileSync(join(from, 'out.tgz')))
}

/** A working directory with the downloaded artifact in release/ and an `npm` that only records what it gets. */
function artifact(extra: string[] = [], omit: string[] = [], inner: Record<string, object> = {}) {
  const dir = temp()
  mkdirSync(join(dir, 'release'))
  for (const name of TARBALLS.filter((n) => !omit.includes(n))) {
    const [, pkg] = name.split('-')
    tarball(join(dir, 'release', name), { 'package.json': JSON.stringify({ name: `@periscat/${pkg}`, version: '0.1.0', ...inner[pkg!] }) })
  }
  for (const name of extra) {
    if (name.endsWith('/')) mkdirSync(join(dir, 'release', name))
    else writeFileSync(join(dir, 'release', name), 'echo from the artifact')
  }
  mkdirSync(join(dir, 'stub'))
  writeFileSync(
    join(dir, 'stub', 'npm'),
    `#!/usr/bin/env bash
if [ "$1" = view ]; then echo view >> npm-calls; echo 'npm error code E404' >&2; exit 1; fi
echo "$1" >> npm-calls
echo "$2" >> npm-published
`,
    { mode: 0o755 },
  )
  return dir
}

function run(dir: string, name: string, ...args: string[]) {
  const env = { ...process.env }
  delete env.PUBLISH_CMD
  return spawnSync(bash, ['-c', 'PATH="$PWD/stub:$PATH"; exec bash "$@"', '_', script(name), ...args], { cwd: dir, env, encoding: 'utf8' })
}
const lines = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : [])

// the argument of `npm publish`, as npm itself reads it
function expectLocalFile(dir: string, arg: string, name: string) {
  const spec = npa(arg, dir)
  expect([arg, spec.type]).toEqual([arg, 'file'])
  expect(resolve(spec.fetchSpec!)).toBe(resolve(dir, 'release', name))
}

describe('publishing', { timeout: 60_000 }, () => {
  it('npm would read a relative path without ./ as a GitHub repository', () => {
    expect(npa(`release/${TARBALLS[0]}`, root).type).toBe('git')
  })

  it('publish-if-new.sh hands npm a local file even when given a bare relative path', () => {
    const dir = artifact()
    const out = run(dir, 'publish-if-new.sh', `release/${TARBALLS[0]}`)
    expect(out.status, out.stdout + out.stderr).toBe(0)
    const published = lines(join(dir, 'npm-published'))
    expect(published).toHaveLength(1)
    expectLocalFile(dir, published[0]!, TARBALLS[0]!)
  })

  it('publish-release.sh publishes the two expected tarballs', () => {
    const dir = artifact()
    const out = run(dir, 'publish-release.sh', 'release', '0.1.0')
    expect(out.status, out.stdout + out.stderr).toBe(0)
    const published = lines(join(dir, 'npm-published'))
    expect(published).toHaveLength(2)
    published.forEach((arg, i) => expectLocalFile(dir, arg, TARBALLS[i]!))
  })

  it.each([
    ['another tarball', ['evil-1.0.0.tgz'], []],
    ['another version', ['periscat-web-9.9.9.tgz'], []],
    ['a script', ['publish-if-new.sh'], []],
    ['a hidden file', ['.npmrc'], []],
    ['a folder', ['extra/'], []],
    ['a missing tarball', [], [TARBALLS[1]!]],
  ])('publish-release.sh publishes nothing with %s in the artifact', (_n, extra, omit) => {
    const dir = artifact(extra, omit)
    const out = run(dir, 'publish-release.sh', 'release', '0.1.0')
    expect(out.status, out.stdout + out.stderr).toBe(1)
    expect(out.stdout).toContain('::error::')
    expect(lines(join(dir, 'npm-calls'))).toEqual([])
  })
})

describe('publishing what is inside', { timeout: 60_000 }, () => {
  it.each([
    ['another package name', { web: { name: '@periscat/other' } }],
    ['the two names swapped', { web: { name: '@periscat/node' }, node: { name: '@periscat/web' } }],
    ['another version in the second one', { node: { version: '0.1.1' } }],
  ])('publish-release.sh publishes nothing with %s inside a tarball', (_n, inner) => {
    const dir = artifact([], [], inner)
    const out = run(dir, 'publish-release.sh', 'release', '0.1.0')
    expect(out.status, out.stdout + out.stderr).toBe(1)
    expect(out.stdout).toContain('::error::')
    expect(lines(join(dir, 'npm-calls'))).toEqual([])
  })
})

describe('release.yml', () => {
  const workflow = readFileSync(join(root, '.github/workflows/release.yml'), 'utf8').replaceAll('\r\n', '\n')
  const job = (name: string) => workflow.split(/\n(?=  [a-z][\w-]*:\n)/).find((part) => part.startsWith(`  ${name}:\n`))!

  it('the publish job runs the scripts of a checkout of the tag, never a file of the artifact', () => {
    const publish = job('publish')
    expect(publish).toMatch(/uses: actions\/checkout@[0-9a-f]{40}/)
    expect(publish).toContain('path: source')
    expect(publish).toContain('bash source/scripts/publish-release.sh release "${GITHUB_REF_NAME#v}"')
    expect(publish).not.toMatch(/(bash|sh|node|source) +\.?\/?release\//)
  })

  it('the build job checks the very tarballs it uploads', () => {
    const build = job('build')
    const pack = build.indexOf('npm pack')
    const check = build.indexOf('node scripts/check-package.mjs release')
    expect(pack).toBeGreaterThan(-1)
    expect(check).toBeGreaterThan(pack)
    expect(build.indexOf('actions/upload-artifact')).toBeGreaterThan(check)
    expect(build).not.toContain('pnpm check:package')
    expect(build).not.toContain('cp scripts')
  })
})

describe('check-package.mjs <folder>', { timeout: 60_000 }, () => {
  const check = (dir: string) => spawnSync(process.execPath, [script('check-package.mjs'), dir], { encoding: 'utf8' })
  const version = JSON.parse(readFileSync(join(root, 'packages/web/package.json'), 'utf8')).version

  it('inspects the tarballs in the folder, not a pack of its own', () => {
    const dir = temp()
    for (const pkg of ['web', 'node']) {
      tarball(join(dir, `periscat-${pkg}-${version}.tgz`), { 'package.json': '{}', 'planted.txt': 'x' })
    }
    writeFileSync(join(dir, 'stray.sh'), 'x')
    const out = check(dir)
    expect(out.status, out.stdout + out.stderr).toBe(1)
    expect(out.stderr).toContain('web: unexpected file in the package: planted.txt')
    expect(out.stderr).toContain('node: unexpected file in the package: planted.txt')
    expect(out.stderr).toContain('unexpected file next to the tarballs: stray.sh')
  })

  it('fails when a tarball is not there', () => {
    const out = check(temp())
    expect(out.status, out.stdout + out.stderr).toBe(1)
    expect(out.stderr).toContain(`web: no periscat-web-${version}.tgz`)
  })
})
