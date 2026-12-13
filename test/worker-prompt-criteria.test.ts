// The worker prompt's rules on a ticket's criteria and its tests (§ 4.11, tutti-jfcm.1): the
// ticket classified and its criteria settled before any code, the tests written from them first,
// existing expectations changed only where a criterion says so, and follow-ups with criteria; and
// the template's version that brings them to a project's copy.
import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { BunServices } from "@effect/platform-bun"
import { Effect } from "effect"
import { updateTemplates } from "../src/init/update.ts"
import { readConfigFile } from "../src/project/configFile.ts"
import { builtInWorkerPrompt } from "../src/project/prompt.ts"
import { Settings } from "../src/project/settings.ts"
import {
  currentTemplates,
  latestVersion,
  promptChanges,
  sections,
  templateNotes,
} from "../src/project/templateVersions.ts"

/** The worker prompt's template as its version 13 had it, the last before these rules. */
const before = readFileSync(
  join(import.meta.dir, "fixtures", "templates", "worker-prompt-2026-12-13.md"),
  "utf8",
)

/** The section the rules are in. */
const criteriaHeading = "Criteria"

/** Each rule, with words of it the template must say. */
const rules = [
  {
    rule: "the ticket is classified before any code changes, and the class noted on it (D1)",
    words: [
      "Before you change any code, classify the ticket and note the class on it",
      "Tests: behaviour (<why>)",
      "Tests: refactor (<why>)",
      "Tests: none (<why>)",
    ],
  },
  {
    rule: "a behaviour ticket's criteria are settled before any code, an undecided case never guessed (D2)",
    words: [
      "settle a behaviour ticket's acceptance criteria in the ticket",
      "--acceptance",
      "Failure cases: none.",
      "Undecided: <the case>",
      "Never guess it.",
    ],
  },
  {
    rule: "the seam first, the tests from the criteria before the code, seen to fail first (D3, D8)",
    words: [
      "as a seam with no behaviour",
      "from its criteria, before the code that makes them pass",
      "see each fail",
      "never comes from running or reading the code under change",
    ],
  },
  {
    rule: "an existing expectation changes only where a criterion says so; a refactor pins first (D6)",
    words: [
      "changes only where a criterion says the behaviour changes",
      "A refactor changes no expectation.",
      "pinning tests before the move",
    ],
  },
  {
    rule: "a follow-up carries its acceptance criteria in the same form",
    words: ["A follow-up you file carries its acceptance criteria in the same form"],
  },
]

const criteriaSection = (text: string): string =>
  sections(text).find((each) => each.title === criteriaHeading)?.text ?? ""

const write = (repo: string, path: string, text: string) => {
  mkdirSync(dirname(join(repo, path)), { recursive: true })
  writeFileSync(join(repo, path), text)
}

const run = <A, E>(effect: Effect.Effect<A, E, BunServices.BunServices>) =>
  Effect.runPromise(effect.pipe(Effect.provide(BunServices.layer)))

/** A project whose worker prompt is `prompt`, its settings recording worker prompt `version`. */
const project = (prompt: string, version: number) => {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "tutti-criteria-")))
  mkdirSync(join(repo, ".git"))
  write(repo, ".tutti/worker-prompt.md", prompt)
  write(repo, ".tutti/settings.json", JSON.stringify({ templates: { worker_prompt: version } }))
  return repo
}

const notesOf = async (repo: string) => {
  const settings = await run(readConfigFile(Settings, join(repo, ".tutti", "settings.json")))
  return run(templateNotes(repo, settings.templates, true))
}

/** The changes the version after 13 made. */
const changes = promptChanges.filter((change) => change.version === 14)

describe("the worker prompt's rules on criteria and tests", () => {
  // Criterion 1.
  test("the built-in prompt states each rule, in its Criteria section", () => {
    const section = criteriaSection(builtInWorkerPrompt)
    for (const { rule, words } of rules) {
      for (const each of words) {
        expect({ rule, each, there: section.includes(each) }).toEqual({ rule, each, there: true })
      }
    }
    // The rules on where new tests go and against a new framework stay as they were.
    for (const kept of [
      "put new tests in a new test file named after the feature",
      "Never add a new test framework",
    ]) {
      expect(builtInWorkerPrompt).toContain(kept)
    }
    // The section is the template's for every project: it names no test writer.
    expect(section).not.toContain("test-writer")
    expect(section).not.toContain("test writer")
  })

  // Criterion 2.
  test("they are the template's next version, a change a rule, each with a marker it has", () => {
    expect(latestVersion(promptChanges.filter((change) => change.version < 14))).toBe(13)
    expect(currentTemplates.worker_prompt).toBeGreaterThanOrEqual(14)
    expect(changes).toHaveLength(rules.length)
    const section = criteriaSection(builtInWorkerPrompt)
    for (const change of changes) {
      expect(change.section).toBe(criteriaHeading)
      expect(section).toContain(change.marker)
      expect(before).not.toContain(change.marker)
    }
    expect(new Set(changes.map((change) => change.marker)).size).toBe(rules.length)
  })

  // Criterion 2, failure: a copy without a rule's marker lacks that change.
  test("a copy without a rule's marker is reported as lacking that change", async () => {
    for (const change of changes) {
      const without = builtInWorkerPrompt.replace(change.marker, "")
      const notes = await notesOf(project(without, 13))
      expect(notes).toHaveLength(1)
      expect(notes[0]).toContain(`${criteriaHeading} (${change.what})`)
      for (const other of changes.filter((each) => each !== change)) {
        expect(notes[0]).not.toContain(other.what)
      }
    }
    const notes = await notesOf(project(before, 13))
    expect(notes).toHaveLength(1)
    expect(notes[0]).toContain(
      `which has since changed ${criteriaHeading} (${changes.map((change) => change.what).join("; ")})`,
    )
  })

  // Criterion 2, failure: a copy with the markers at an older version is up to date.
  test("a copy with every marker that records an older version is not reported", async () => {
    expect(await notesOf(project(builtInWorkerPrompt, 13))).toEqual([])
    expect(await notesOf(project(builtInWorkerPrompt, 0))).toEqual([])
  })

  // Criterion 3, and its failure case: the sections version 14 didn't change keep their edits.
  test("init --update adds the Criteria section to a copy at version 13, keeping the rest", async () => {
    const edited = before
      .replace("## Close\n", "## Close\n- Ask in English.\n")
      .replace("## Working unattended\n", "## Working unattended\n- Be brief.\n")
      .replace("Commit only the files", "Commit only and always the files")
    const repo = project(edited, 13)
    const result = await run(updateTemplates(repo))
    expect(result.updates.map((each) => each.path)).toEqual([".tutti/worker-prompt.md"])
    const after = readFileSync(join(repo, ".tutti", "worker-prompt.md"), "utf8")
    expect(criteriaSection(after)).toBe(criteriaSection(builtInWorkerPrompt))
    const titles = sections(after).map((each) => each.title)
    expect(titles).toEqual(["", criteriaHeading, "Close", "Working unattended"])
    for (const title of ["", "Close", "Working unattended"]) {
      expect(sections(after).find((each) => each.title === title)).toEqual(
        sections(edited).find((each) => each.title === title),
      )
    }
    expect(await notesOf(repo)).toEqual([])
  })
})
