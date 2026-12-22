// Runs at the end of each package build: every published package ships its own copy of the root LICENSE.
// The copies are git-ignored, so the root file stays the single source and cannot drift.
import { copyFileSync } from 'node:fs'

copyFileSync(new URL('../LICENSE', import.meta.url), 'LICENSE') // cwd is the package directory
