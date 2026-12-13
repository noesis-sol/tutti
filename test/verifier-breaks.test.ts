// The verifier traces a change's tests to the ticket's criteria and breaks the change (§ 4.11, the
// epic tutti-jfcm's D7, tutti-jfcm.7): its template's checks (a) to (e) and break procedure, its
// answer, the worker prompt's Verify section that checks the worktree after it, the templates'
// versions and `tutti init --update`, and the docs that describe them.
import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { BunServices } from "@effect/platform-bun"
import { Effect } from "effect"
import { verdictOf } from "../src/agent/hooks.ts"
import { verifierText } from "../src/init/checks.ts"
import { updateTemplates } from "../src/init/update.ts"
import { readConfigFile } from "../src/project/configFile.ts"
import { builtInWorkerPrompt } from "../src/project/prompt.ts"
import { Settings } from "../src/project/settings.ts"
import { testsSection, verifierPath, verifierSection } from "../src/project/templateFiles.ts"
import verifierTemplate from "../src/project/templates/verifier.md" with { type: "text" }
import {
  currentTemplates,
  latestVersion,
  promptChanges,
  sections,
  templateNotes,
  verifierChanges,
  verifyHeading,
} from "../src/project/templateVersions.ts"

/**
 * Each of `words` is in `text`, said per word so that a failure names the one missing; a line break
 * and its indent in `text` read as a space, as the templates wrap at 100 columns.
 */
const says = (text: string, words: ReadonlyArray<string>, rule: string) => {
  const flat = text.replace(/\n\s*/g, " ")
  for (const each of words) {
    expect({ rule, each, there: flat.includes(each) }).toEqual({ rule, each, there: true })
  }
}

/** The template's section titled `title`; "" where it has none. */
const sectionOf = (text: string, title: string): string =>
  sections(text).find((each) => each.title === title)?.text ?? ""

const checks = sectionOf(verifierTemplate, "The checks")
const rules = sectionOf(verifierTemplate, "Rules")

/** The template's check `letter`, from its `(letter)` bullet up to the next check's. */
const check = (letter: string): string => {
  const start = checks.indexOf(`- (${letter}) `)
  expect({ letter, start: start >= 0 }).toEqual({ letter, start: true })
  const next = checks.indexOf("\n- (", start + 1)
  return checks.slice(start, next < 0 ? undefined : next)
}

describe("the verifier's checks", () => {
  // Criterion 1: each of D7's checks, (a) to (e), by its marker words.
  const d7 = [
    {
      letter: "a",
      rule: "the ticket's class is noted and the diff fits it",
      words: ["`Tests:`", "`Tests: behaviour (<why>)`", "`Tests: refactor (<why>)`", "the diff"],
    },
    {
      letter: "b",
      rule: "each criterion and failure case has a test that names it",
      words: ["each acceptance criterion", "failure cases", "names it"],
    },
    {
      letter: "c",
      rule: "no commit but a Criteria tests one changed the files those commits added",
      words: ["`Criteria tests (<ID>)`", "no other commit changed those files"],
    },
    {
      letter: "d",
      rule: "each changed expectation of an existing test names a criterion that asks for it",
      words: ["expected value", "names a criterion", "that asks for it"],
    },
    {
      letter: "e",
      rule: "it breaks the change, and the criterion's tests must fail",
      words: ["break the code", "in place", "They must fail"],
    },
  ]

  for (const { letter, rule, words } of d7) {
    test(`criterion 1: it states (${letter}): ${rule}`, () => {
      says(check(letter), words, rule)
    })
  }

  test("criterion 1: How to verify sends it through the checks, in their order", () => {
    says(sectionOf(verifierTemplate, "How to verify"), ["(a) to (e)"], "How to verify")
    const at = ["a", "b", "c", "d", "e"].map((letter) => checks.indexOf(`- (${letter}) `))
    expect(at.every((each) => each >= 0)).toBe(true)
    expect(at.toSorted((x, y) => x - y)).toEqual(at)
  })
})

describe("the verifier's breaks", () => {
  const breaks = () => check("e")

  // Criterion 2.
  test("criterion 2: one break at a time, in the code that implements the criterion", () => {
    says(breaks(), ["One break at a time", "the code that implements the criterion"], "a break")
  })

  // Criterion 2.
  test("criterion 2: that criterion's tests alone, as the project's checks run them on part of it", () => {
    says(breaks(), ["Run that criterion's tests alone", "on part of the project"], "its tests")
  })

  // Criterion 2.
  test("criterion 2: the file is restored with git after each break, before the next", () => {
    says(breaks(), ["Restore the file with git", "after each break, before the next"], "restore")
  })

  // Criterion 2.
  test("criterion 2: it ends with the tree's status and HEAD quoted, clean and where it was", () => {
    const text = breaks()
    says(
      text,
      ["At the end", "`git status --porcelain`", "`git rev-parse HEAD`", "quote both"],
      "end",
    )
    says(text, ["the first nothing", "the commit the worker gave you"], "end")
    // The end comes after the breaks and their restores.
    expect(text.indexOf("At the end")).toBeGreaterThan(text.indexOf("Restore the file with git"))
  })

  // Criterion 2: the verifier needs a tool to make a break.
  test("criterion 2: its frontmatter gives it Edit", () => {
    const tools = /\ntools: ([^\n]*)\n/.exec(verifierTemplate)?.[1] ?? ""
    expect(tools.split(",").map((each) => each.trim())).toContain("Edit")
  })

  // Criterion 2, failure: a test that passes with its criterion's code broken.
  test("criterion 2, failure: a test that still passes with its code broken is a gap under FAIL", () => {
    says(
      breaks(),
      ["A test that still passes with its criterion's code broken is a gap", "under FAIL"],
      "a test that misses its break",
    )
  })

  // Criterion 2, failure: a criterion no code of the change implements.
  test("criterion 2, failure: a criterion no code of the change implements is said to have no break", () => {
    says(
      breaks(),
      ["A criterion no code of the change implements", "has no break: say so"],
      "a criterion without a break",
    )
  })

  // Criterion 2: everything else stays unchanged.
  test("criterion 2: Change nothing keeps everything but the breaks", () => {
    says(
      rules,
      ["Change nothing", "no commits", "no `bd` updates", "none outlives its break"],
      "Change nothing",
    )
  })
})

describe("a ticket without a Criteria tests commit", () => {
  // Criterion 3.
  test("criterion 3: the verifier says (c) has nothing to check, and goes on", () => {
    says(
      check("c"),
      ["Without a `Criteria tests (<ID>)` commit", "(c) has nothing to check", "go on"],
      "no Criteria tests commit",
    )
  })
})

describe("the verifier's answer", () => {
  // Criterion 4.
  test("criterion 4: it starts with PASS or FAIL, which tutti reads", () => {
    says(rules, ["Start your answer with PASS or FAIL", "tutti reads its first word"], "verdict")
    const answer = "FAIL\n\n- test/a.test.ts:3 passes with its break\n\n(a) Tests: behaviour"
    expect(verdictOf(answer)).toBe("fail")
    expect(verdictOf(answer.replace("FAIL", "PASS"))).toBe("pass")
  })

  // Criterion 4, failure: the new parts come after the verdict, never before it.
  test("criterion 4, failure: the checks' report comes after the verdict, never before", () => {
    const verdict = rules.indexOf("Start your answer with PASS or FAIL")
    const report = rules.indexOf("After the verdict and its gaps, never before them")
    expect(verdict).toBeGreaterThanOrEqual(0)
    expect(report).toBeGreaterThan(verdict)
    for (const part of ["(a) the class", "(c) has nothing to check", "(e) each break"]) {
      expect({ part, after: rules.indexOf(part) > report }).toEqual({ part, after: true })
    }
  })
})

describe("the worker after the verifier's answer", () => {
  // Criterion 5.
  test("criterion 5: the Verify section has it check its worktree, and restore it with git", () => {
    says(
      verifierSection,
      [
        "Once it has answered, before anything else, check that your worktree is as you gave it",
        "`git status --porcelain` prints nothing",
        "`git rev-parse HEAD` is the commit you gave it",
        "restore it with git",
      ],
      "the worktree after the verifier",
    )
    // It comes after the call and before the gaps are fixed.
    const check = verifierSection.indexOf("Once it has answered")
    expect(check).toBeGreaterThan(verifierSection.indexOf("wait for its answer"))
    expect(check).toBeLessThan(verifierSection.indexOf("Fix each gap"))
  })
})

const fixture = (name: string): string =>
  readFileSync(join(import.meta.dir, "fixtures", "templates", name), "utf8")

const write = (repo: string, path: string, text: string) => {
  mkdirSync(dirname(join(repo, path)), { recursive: true })
  writeFileSync(join(repo, path), text)
}

const run = <A, E>(effect: Effect.Effect<A, E, BunServices.BunServices>) =>
  Effect.runPromise(effect.pipe(Effect.provide(BunServices.layer)))

describe("the templates' versions", () => {
  /** This ticket's changes to `changes`, by their markers. */
  const ours = (changes: typeof verifierChanges, markers: ReadonlyArray<string>) =>
    changes.filter((change) => markers.includes(change.marker))

  const verifierMarkers = [
    "tools: Read, Grep, Glob, Bash, Edit",
    "Tell it by the checks below, (a) to (e)",
    "(c) The criteria tests as written",
    "(e) Breaking the change",
    "none outlives its break",
  ]
  const promptMarkers = ["check that your worktree is as you gave it"]

  // Criterion 6.
  test("criterion 6: each is one more than before, each change listed with its marker", () => {
    for (const [changes, markers, now] of [
      [verifierChanges, verifierMarkers, currentTemplates.verifier],
      [promptChanges, promptMarkers, currentTemplates.worker_prompt],
    ] as const) {
      const added = ours(changes, markers)
      expect(added.map((change) => change.marker).toSorted()).toEqual([...markers].toSorted())
      const version = added[0]?.version ?? 0
      expect(added.every((change) => change.version === version)).toBe(true)
      const before = latestVersion(changes.filter((change) => change.version < version))
      expect(version).toBe(before + 1)
      expect(now).toBeGreaterThanOrEqual(version)
    }
    const filled = verifierText(["TypeScript"], ["bun test"], [])
    for (const change of ours(verifierChanges, verifierMarkers)) {
      expect({ change, there: sectionOf(filled, change.section).includes(change.marker) }).toEqual({
        change,
        there: true,
      })
    }
    for (const change of ours(promptChanges, promptMarkers)) {
      expect(change.section).toBe(verifyHeading)
      expect(verifierSection).toContain(change.marker)
    }
  })

  /** A project at the versions before: the verifier and Verify section of version 3 and 15. */
  const projectBefore = () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), "tutti-verifier-breaks-")))
    mkdirSync(join(repo, ".git"))
    write(
      repo,
      ".tutti/worker-prompt.md",
      `${builtInWorkerPrompt}${testsSection}${fixture("verify-section-2026-12-13.md")}`,
    )
    write(repo, verifierPath, fixture("verifier-2026-12-13.md"))
    const verifier = latestVersion(ours(verifierChanges, verifierMarkers)) - 1
    const prompt = latestVersion(ours(promptChanges, promptMarkers)) - 1
    write(
      repo,
      ".tutti/settings.json",
      JSON.stringify({ templates: { worker_prompt: prompt, verifier, test_writer: 1 } }),
    )
    return repo
  }

  // Criterion 6.
  test("criterion 6: init --update brings a project at the versions before to them", async () => {
    const repo = projectBefore()
    const settings = await run(readConfigFile(Settings, join(repo, ".tutti", "settings.json")))
    const notes = await run(templateNotes(repo, settings.templates, true))
    expect(notes.join("\n")).toContain(`${verifierPath} is older than tutti's verifier template`)
    expect(notes.join("\n")).toContain(".tutti/worker-prompt.md is older than")

    await run(updateTemplates(repo))
    const verifier = readFileSync(join(repo, verifierPath), "utf8")
    for (const marker of verifierMarkers) expect(verifier).toContain(marker)
    const prompt = readFileSync(join(repo, ".tutti", "worker-prompt.md"), "utf8")
    for (const marker of promptMarkers) expect(prompt).toContain(marker)
    expect(prompt.endsWith(verifierSection)).toBe(true)
    const after = await run(readConfigFile(Settings, join(repo, ".tutti", "settings.json")))
    expect(after.templates.verifier).toBe(currentTemplates.verifier)
    expect(after.templates.worker_prompt).toBe(currentTemplates.worker_prompt)
    expect(await run(templateNotes(repo, after.templates, true))).toEqual([])
  })

  // Criterion 6, failure: what init filled in for the project's stack and checks is kept.
  test("criterion 6, failure: the verifier's stack and checks, as init filled them, are kept", async () => {
    const repo = projectBefore()
    const before = fixture("verifier-2026-12-13.md")
    await run(updateTemplates(repo))
    const verifier = readFileSync(join(repo, verifierPath), "utf8")
    for (const title of ["The project", "Its checks"]) {
      expect(sectionOf(verifier, title)).toBe(sectionOf(before, title))
    }
    expect(verifier).toContain("## The project\n\n- TypeScript\n- vitest\n")
    expect(verifier).toContain("  - `pnpm lint`\n")
  })
})

describe("the docs", () => {
  const read = (path: string) => readFileSync(join(import.meta.dir, "..", path), "utf8")

  /** The text of `doc` from the heading `heading` up to the next heading of its level or above. */
  const part = (doc: string, heading: string): string => {
    const start = doc.indexOf(`\n${heading}\n`)
    expect({ heading, start: start >= 0 }).toEqual({ heading, start: true })
    const level = heading.split(" ")[0] ?? ""
    const next = doc
      .slice(start + heading.length + 2)
      .search(new RegExp(`\\n#{1,${level.length}} `))
    return next < 0 ? doc.slice(start) : doc.slice(start, start + heading.length + 2 + next)
  }

  const words = [
    "`Tests:`",
    "`Criteria tests (<ID>)`",
    "names a criterion",
    "one break at a time",
    "restores the file with git",
    "`git status --porcelain`",
    "`git rev-parse HEAD`",
  ]

  // Criterion 7.
  test("criterion 7: the spec's § 4.11 describes the checks and the breaks", () => {
    says(part(read("docs/spec/tutti-spec.md"), "### 4.11 The worker prompt"), words, "§ 4.11")
  })

  // Criterion 7.
  test("criterion 7: docs/setup.md's The verifier describes the checks and the breaks", () => {
    says(part(read("docs/setup.md"), "## The verifier"), words, "docs/setup.md")
  })
})
