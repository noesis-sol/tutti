// The checks init lists in the verifier and the test writer (tutti-tt2p): a hand-edited
// scripts/check-fast.sh with a shell block, an if/fi around an exec as tutti's own has, lists the
// block as one entry or leaves it out, never its lines as checks of their own; a runner of plain
// lines lists them as before.
import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BunServices } from "@effect/platform-bun"
import { Effect } from "effect"
import { testWriterFor, verifierFor } from "../src/init/checks.ts"

/** A temp repository whose scripts/check-fast.sh is `script`. */
const projectWith = (script: string) => {
  const repo = join(realpathSync(mkdtempSync(join(tmpdir(), "tutti-runner-blocks-"))), "repo")
  mkdirSync(join(repo, ".git"), { recursive: true })
  mkdirSync(join(repo, "scripts"))
  writeFileSync(join(repo, "scripts", "check-fast.sh"), script, { mode: 0o755 })
  return repo
}

/** A check-fast.sh with an if/fi block around an exec, as tutti's own, before two plain lines. */
const blockRunner = `#!/bin/sh
set -e
cd "$(dirname "$0")/.."

# the whole check, for a commit rather than a change
if [ "\${TUTTI_CHECK_WHOLE-}" = 1 ]; then
  echo "check-fast: TUTTI_CHECK_WHOLE=1: running scripts/check.sh whole"
  exec scripts/check.sh
fi

npm run lint
npm test
`

/** The block's lines, each of which would be a check of its own were the block taken line by line. */
const blockLines = [
  // biome-ignore lint/suspicious/noTemplateCurlyInString: the line quotes a shell expansion.
  'if [ "${TUTTI_CHECK_WHOLE-}" = 1 ]; then',
  'echo "check-fast: TUTTI_CHECK_WHOLE=1: running scripts/check.sh whole"',
  "exec scripts/check.sh",
  "fi",
]

/** A check-fast.sh of plain lines. */
const plainRunner = `#!/bin/sh
set -e
cd "$(dirname "$0")/.."
npm run lint
npm test
`

/**
 * The commands the subagent's Its checks section lists under scripts/check-fast.sh: the first code
 * span of each of the bullet's entries.
 */
const fastEntries = (text: string): ReadonlyArray<string> => {
  const start = text.indexOf("## Its checks")
  expect(start).toBeGreaterThanOrEqual(0)
  const after = text.slice(start)
  const end = after.indexOf("\n## ", 1)
  const section = end < 0 ? after : after.slice(0, end)
  const lines = section.split("\n")
  const top = lines.findIndex((line) => line.startsWith("- `scripts/check-fast.sh`"))
  expect(top).toBeGreaterThanOrEqual(0)
  const below: Array<string> = []
  for (const line of lines.slice(top + 1)) {
    if (line.startsWith("- ") || line.trim() === "") break
    below.push(line)
  }
  const entries = below
    .join("\n")
    .split(/^ {2}- /m)
    .slice(1)
    .map((entry) => /^`([^`]*)`/.exec(entry)?.[1])
  return entries.filter((entry): entry is string => entry !== undefined)
}

const subagents = [
  ["verifierFor", verifierFor],
  ["testWriterFor", testWriterFor],
] as const

const textFor = (fill: typeof verifierFor, repo: string) =>
  Effect.runPromise(fill(repo, []).pipe(Effect.provide(BunServices.layer)))

describe("a check-fast.sh's shell block in the subagents' checks", () => {
  for (const [name, fill] of subagents) {
    test(`criterion 1: ${name} lists none of an if/fi block's lines as a check of its own`, async () => {
      const entries = fastEntries(await textFor(fill, projectWith(blockRunner)))
      for (const line of blockLines) expect(entries).not.toContain(line)
      // No entry is a bare piece of the block's syntax either.
      for (const entry of entries) {
        expect(entry.trim()).not.toBe("fi")
        expect(entry.trim()).not.toMatch(/^if .*; then$/)
      }
    })

    test(`criterion 1: ${name} lists the block as one entry or none, and the plain lines after it`, async () => {
      const entries = fastEntries(await textFor(fill, projectWith(blockRunner)))
      // The block's entries: those naming its test or its exec; one at most.
      const ofBlock = entries.filter(
        (entry) => entry.includes("TUTTI_CHECK_WHOLE") || entry.includes("exec scripts/check.sh"),
      )
      expect(ofBlock.length).toBeLessThanOrEqual(1)
      expect(entries.filter((entry) => !ofBlock.includes(entry))).toEqual([
        "npm run lint",
        "npm test",
      ])
    })

    test(`criterion 1, failure: ${name} lists a runner of plain lines a line each, as before`, async () => {
      const text = await textFor(fill, projectWith(plainRunner))
      expect(fastEntries(text)).toEqual(["npm run lint", "npm test"])
      expect(text).toContain("runs:\n  - `npm run lint`\n  - `npm test`\n")
    })
  }
})
