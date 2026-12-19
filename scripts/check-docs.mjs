// Every ```ts / ```tsx block in the READMEs must be identical to a file in examples/ (or a region of one),
// so the code in the docs is the code the type-check compiles. Other fences may only be `sh`, and indented code blocks are not allowed.
// A block is tied to its source by a comment on the line before it:
//   <!-- example: examples/web.ts -->            the whole file
//   <!-- example: examples/web.ts#identify -->   the lines between "// #region identify" and "// #endregion"
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const READMES = ['README.md', 'README.en.md', 'packages/web/README.md', 'packages/node/README.md']

const lines = (text) => text.replace(/\r\n/g, '\n').split('\n').map((l) => l.trimEnd())
const normalize = (arr) => arr.join('\n').trim()

function source(ref) {
  const [file, region] = ref.split('#')
  let all
  try {
    all = lines(readFileSync(join(root, file), 'utf8'))
  } catch {
    return { error: `${file} does not exist` }
  }
  if (!region) return { text: normalize(all) }
  const start = all.findIndex((l) => l.trim() === `// #region ${region}`)
  if (start < 0) return { error: `${file} has no region "${region}"` }
  const end = all.findIndex((l, i) => i > start && l.trim() === '// #endregion')
  if (end < 0) return { error: `region "${region}" in ${file} is not closed` }
  return { text: normalize(all.slice(start + 1, end)) }
}

const PLAIN = ['sh'] // fences that are not compiled; anything else must be ts or tsx tied to an example
const FENCE = /^ {0,3}(```+|~~~+)\s*([^\s`]*)/

const problems = []
for (const readme of READMES) {
  const doc = lines(readFileSync(join(root, readme), 'utf8'))
  for (let i = 0; i < doc.length; i++) {
    const at = `${readme}:${i + 1}`
    const open = FENCE.exec(doc[i])
    if (!open) {
      // an indented block after a blank line is a code block in Markdown
      if (/^( {4}|\t)\S/.test(doc[i]) && (i === 0 || doc[i - 1] === '')) problems.push(`${at}: indented code block; use a fenced block`)
      continue
    }
    const [, marks, lang] = open
    const end = doc.findIndex((l, j) => j > i && l.trim().startsWith(marks) && l.trim().replace(/[`~]/g, '') === '')
    if (end < 0) {
      problems.push(`${at}: the code block is not closed`)
      break
    }
    if (lang === 'ts' || lang === 'tsx') {
      const ref = /^<!-- example: (\S+) -->$/.exec(doc[i - 1] ?? '')?.[1]
      if (!ref) {
        problems.push(`${at}: the ${lang} block has no "<!-- example: path -->" comment before it`)
      } else {
        const src = source(ref)
        if (src.error) problems.push(`${at}: ${src.error}`)
        else if (src.text !== normalize(doc.slice(i + 1, end))) problems.push(`${at}: differs from ${ref}`)
      }
    } else if (!PLAIN.includes(lang)) {
      problems.push(`${at}: code fence "${lang || '(no language)'}" is not ts, tsx or sh`)
    }
    i = end
  }
}

if (problems.length) {
  console.error(`check-docs FAILED\n${problems.map((p) => `  - ${p}`).join('\n')}`)
  process.exit(1)
}
console.log(`check-docs: ok (${READMES.length} files)`)
