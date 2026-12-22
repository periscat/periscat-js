// Checks what would be published: packs each package and inspects the tarball, then installs it
// (scripts disabled) in a throwaway project and compiles it as ESM and CJS.
// With a folder argument it packs nothing and checks the tarballs already in that folder (the ones a release uploads),
// which must hold nothing else: `node scripts/check-package.mjs release`.
// Run after `pnpm build`. Works on Windows and Linux; uses the OS temp folder and removes it.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'

const root = fileURLToPath(new URL('..', import.meta.url))
const require = createRequire(import.meta.url)
const tsc = join(require.resolve('typescript/package.json', { paths: [root] }), '..', 'bin', 'tsc')
const win = process.platform === 'win32'

const ALLOWED = ['package.json', 'README.md', 'LICENSE']
const REQUIRED_DIST = ['dist/index.js', 'dist/index.cjs', 'dist/index.d.ts', 'dist/index.d.cts']
const SECRET = /psc_(?:pub|sec)_[A-Za-z0-9_-]{13,}/
const RUNTIME_DEPS = ['dependencies', 'optionalDependencies', 'peerDependencies']
const INSTALL_SCRIPTS = ['preinstall', 'install', 'postinstall']

// npm is npm.cmd on Windows, which needs a shell (its arguments are quoted for it); everything else,
// including node itself, runs without one so a path with spaces such as "C:\\Program Files" works
const run = (cmd, args, cwd) => {
  const shell = win && cmd === 'npm'
  return execFileSync(shell ? 'npm.cmd' : cmd, shell ? args.map((a) => `"${a}"`) : args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    shell,
  })
}

// the files of a .tgz as { path (without the leading "package/"), data }
function readTarball(file) {
  const tar = gunzipSync(readFileSync(file))
  const files = []
  let next // path from a pax header, applies to the following entry
  for (let off = 0; off + 512 <= tar.length; ) {
    const head = tar.subarray(off, off + 512)
    if (head.every((b) => b === 0)) break
    const text = (from, len) => head.toString('utf8', from, from + len).replace(/\0.*$/s, '')
    const size = parseInt(text(124, 12).trim() || '0', 8)
    const type = text(156, 1) || '0'
    const prefix = text(345, 155)
    const data = tar.subarray(off + 512, off + 512 + size)
    off += 512 + Math.ceil(size / 512) * 512
    if (type === 'x') {
      next = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(data.toString('utf8'))?.[1]
    } else if (type === '0') {
      const path = next ?? (prefix ? `${prefix}/` : '') + text(0, 100)
      next = undefined
      files.push({ path: path.replace(/^package\//, ''), data })
    }
  }
  return files
}

function inspect(name, files, rootLicense) {
  const problems = []
  const paths = files.map((f) => f.path)
  for (const p of paths) {
    if (!p.startsWith('dist/') && !ALLOWED.includes(p)) problems.push(`unexpected file in the package: ${p}`)
  }
  for (const p of [...ALLOWED, ...REQUIRED_DIST]) if (!paths.includes(p)) problems.push(`missing from the package: ${p}`)

  const get = (p) => files.find((f) => f.path === p)?.data.toString('utf8')
  const license = get('LICENSE')
  if (license !== undefined && license !== rootLicense) problems.push('LICENSE differs from the root LICENSE (run the build)')

  const manifestText = get('package.json')
  const manifest = manifestText ? JSON.parse(manifestText) : {}
  for (const field of RUNTIME_DEPS) {
    const deps = Object.keys(manifest[field] ?? {})
    if (deps.length) problems.push(`declares ${field}: ${deps.join(', ')}`)
  }
  for (const s of INSTALL_SCRIPTS) if (manifest.scripts?.[s]) problems.push(`declares the ${s} script`)

  // the SDK names itself in every request: the bundle must carry the version the manifest publishes
  const sdkName = `@periscat/${name}`
  for (const p of ['dist/index.js', 'dist/index.cjs']) {
    const code = get(p)
    if (code === undefined) continue
    if (code.includes('__SDK_VERSION__')) problems.push(`${p} still contains the __SDK_VERSION__ placeholder`)
    const carried = new RegExp(`name\\s*:\\s*${JSON.stringify(sdkName)}\\s*,\\s*version\\s*:\\s*${JSON.stringify(manifest.version)}`)
    if (!carried.test(code)) problems.push(`${p} does not carry ${sdkName} version ${manifest.version} (rebuild after changing the version)`)
  }

  for (const f of files) {
    const text = f.data.toString('utf8')
    if (text.includes('@periscat/core')) problems.push(`${f.path} references @periscat/core`)
    const secret = SECRET.exec(text)
    if (secret) problems.push(`${f.path} contains something that looks like a key (${secret[0].slice(0, 12)}...)`)
  }
  return { problems: problems.map((p) => `${name}: ${p}`), manifest }
}

// what a customer writes; "exact" settings are the strictest a consumer may use
const consumer = {
  web: {
    libs: [['ES2022', 'DOM']],
    esm: `import { createPeriscat, type PeriscatWeb, type WebOptions } from '@periscat/web'
declare const env: Record<string, string | undefined>
const options: WebOptions = { key: env.PERISCAT_KEY, site: 'app', routePattern: () => undefined }
const periscat: PeriscatWeb = createPeriscat(options)
periscat.identify('usr_1')
periscat.track('plan_changed', { plan: 'pro', seats: 3, trial: false })
const done: Promise<void> = periscat.flush()
export { done }
`,
    cjs: `import periscat = require('@periscat/web')
const client = periscat.createPeriscat({ key: 'psc_pub_check' })
client.setAccount('acc_1', 'Acme')
client.reset()
`,
  },
  node: {
    libs: [['ES2022', 'DOM'], ['ES2022']],
    esm: `import { createPeriscat, type PeriscatNode, type NodeOptions, type SendResult } from '@periscat/node'
declare const env: Record<string, string | undefined>
const options: NodeOptions = { key: env.PERISCAT_SECRET_KEY, timeoutMs: 2000 }
const periscat: PeriscatNode = createPeriscat(options)
periscat.track({ name: 'invoice_paid', userId: 'usr_1', ts: new Date(), props: { total: 10 } })
const sent: Promise<SendResult> = periscat.flush()
export { sent }
`,
    cjs: `import periscat = require('@periscat/node')
const client = periscat.createPeriscat({ key: 'psc_sec_check' })
client.track({ name: 'a_b' })
void client.flush().then((r: { accepted: number; rejected: number; failed: number }) => r.failed)
`,
  },
}

function compile(dir, label, lib, files) {
  const config = {
    compilerOptions: {
      strict: true,
      exactOptionalPropertyTypes: true,
      noUncheckedIndexedAccess: true,
      module: 'NodeNext',
      moduleResolution: 'NodeNext',
      target: 'ES2022',
      lib,
      types: [],
      noEmit: true,
      skipLibCheck: false,
    },
    files,
  }
  writeFileSync(join(dir, `tsconfig.${label}.json`), JSON.stringify(config))
  try {
    run(process.execPath, [tsc, '-p', `tsconfig.${label}.json`], dir)
    return []
  } catch (e) {
    return [`does not compile\n${String(e.stdout ?? e.message).trim()}`]
  }
}

function install(name, tarball, tmp) {
  const dir = mkdtempSync(join(tmp, `consumer-${name}-`))
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: `consumer-${name}`, private: true, type: 'module' }))
  try {
    run('npm', ['install', tarball, '--ignore-scripts', '--no-audit', '--no-fund', '--no-package-lock'], dir)
  } catch (e) {
    return { dir, problems: [`${name}: install failed\n${String(e.stderr ?? e.message).trim()}`] }
  }
  return { dir, problems: [] }
}

// the tarball of a package: the one already in `given`, or a fresh pack
function tarballOf(name, given, tmp) {
  const pkgDir = join(root, 'packages', name)
  if (given) {
    const { version } = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'))
    return join(given, `periscat-${name}-${version}.tgz`)
  }
  const packed = join(tmp, name)
  mkdirSync(packed)
  const [{ filename }] = JSON.parse(run('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', packed], pkgDir))
  return join(packed, filename)
}

function main() {
  const rootLicense = readFileSync(join(root, 'LICENSE'), 'utf8')
  const tmp = mkdtempSync(join(tmpdir(), 'periscat-check-'))
  const problems = []
  const given = process.argv[2] === undefined ? undefined : resolve(process.argv[2])
  const expected = []
  try {
    for (const name of ['web', 'node']) {
      const tarball = tarballOf(name, given, tmp)
      expected.push(basename(tarball))
      if (!existsSync(tarball)) {
        problems.push(`${name}: no ${basename(tarball)} in ${given}`)
        continue
      }
      const found = inspect(name, readTarball(tarball), rootLicense)
      problems.push(...found.problems)
      if (found.problems.length) continue // do not install a package that is already wrong

      const { dir, problems: failed } = install(name, tarball, tmp)
      problems.push(...failed)
      if (failed.length) continue
      writeFileSync(join(dir, 'esm.mts'), consumer[name].esm)
      writeFileSync(join(dir, 'cjs.cts'), consumer[name].cjs)
      consumer[name].libs.forEach((lib, i) => {
        const where = `${name} (${lib.includes('DOM') ? 'with' : 'without'} the DOM lib)`
        problems.push(...compile(dir, `${i}-esm`, lib, ['esm.mts']).map((p) => `${where} as ESM: ${p}`))
        problems.push(...compile(dir, `${i}-cjs`, lib, ['cjs.cts']).map((p) => `${where} as CJS: ${p}`))
      })
      console.log(`${name}: ${found.manifest.name}@${found.manifest.version} checked`)
    }
    for (const file of given ? readdirSync(given) : []) {
      if (!expected.includes(file)) problems.push(`unexpected file next to the tarballs: ${file}`)
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
  if (problems.length) {
    console.error(`\ncheck-package FAILED\n${problems.map((p) => `  - ${p}`).join('\n')}`)
    process.exit(1)
  }
  console.log('check-package: ok')
}

main()
