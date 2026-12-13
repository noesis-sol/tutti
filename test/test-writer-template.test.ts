// The test-writer subagent's template and the worker prompt's Tests section that has workers use it
// (§ 4.11, § 8.3, tutti-jfcm.5): what the template and the section say, when a prompt is taken to
// use the test writer, the setting that records the template's version, and the notes and
// `tutti init --update` that bring a project's copies up to date.
import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { BunServices } from "@effect/platform-bun"
import { Effect, Exit } from "effect"
import { testWriterText } from "../src/init/checks.ts"
import { currentPrompt } from "../src/init/templates.ts"
import { updateTemplates } from "../src/init/update.ts"
import { readConfigFile } from "../src/project/configFile.ts"
import { builtInWorkerPrompt } from "../src/project/prompt.ts"
import { readSettings, Settings } from "../src/project/settings.ts"
import {
  testsSection,
  testWriterPath,
  usesTestWriter,
  usesVerifier,
  verifierSection,
} from "../src/project/templateFiles.ts"
import testWriterTemplate from "../src/project/templates/test-writer.md" with { type: "text" }
import verifierTemplate from "../src/project/templates/verifier.md" with { type: "text" }
import {
  currentTemplates,
  latestVersion,
  promptChanges,
  sections,
  templateNotes,
  testsHeading,
  testWriterChanges,
} from "../src/project/templateVersions.ts"

const write = (repo: string, path: string, text: string) => {
  mkdirSync(dirname(join(repo, path)), { recursive: true })
  writeFileSync(join(repo, path), text)
}

const run = <A, E>(effect: Effect.Effect<A, E, BunServices.BunServices>) =>
  Effect.runPromise(effect.pipe(Effect.provide(BunServices.layer)))

/** Each of `words` is in `text`, said per word so that a failure names the one missing. */
const says = (text: string, words: ReadonlyArray<string>, rule: string) => {
  for (const each of words) {
    expect({ rule, each, there: text.includes(each) }).toEqual({ rule, each, there: true })
  }
}

/** The template's frontmatter's lines, by key. */
const frontmatter = (text: string): Record<string, string> => {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text)
  const fields: Record<string, string> = {}
  for (const line of match?.[1]?.split("\n") ?? []) {
    const at = line.indexOf(": ")
    if (at > 0) fields[line.slice(0, at)] = line.slice(at + 2)
  }
  return fields
}

/** The placeholders `text` has: `{{stack}}` and the like. */
const placeholders = (text: string): ReadonlySet<string> =>
  new Set(text.match(/\{\{\w+\}\}/g) ?? [])

describe("the test writer's template", () => {
  // Criterion 1.
  test("criterion 1: its frontmatter names it test-writer, with tools to write files and commit", () => {
    const fields = frontmatter(testWriterTemplate)
    expect(fields.name).toBe("test-writer")
    const tools = (fields.tools ?? "").split(",").map((each) => each.trim())
    for (const tool of ["Read", "Write", "Edit", "Bash"]) expect(tools).toContain(tool)
    // Its description says what to give it, as the verifier's does.
    expect(fields.description).toContain("ticket's ID")
  })

  // Criterion 1.
  test("criterion 1: it has the verifier's placeholders for the stack and the checks", () => {
    const verifiers = placeholders(verifierTemplate)
    expect(verifiers.size).toBeGreaterThan(0)
    expect(placeholders(testWriterTemplate)).toEqual(verifiers)
    const filled = testWriterText(["TypeScript on Bun"], ["bun test"], ["bun test --slow"])
    expect(filled).not.toContain("{{")
    says(filled, ["TypeScript on Bun", "`bun test`", "`bun test --slow`"], "filled in")
  })

  // Criterion 2: each of D4's and D5's rules for the test writer, by its marker words.
  const rules = [
    {
      rule: "D4: it is given the ticket's ID and nothing of the worker's plan",
      words: ["the ticket's ID and nothing of"],
    },
    {
      rule: "D4: it reads the ticket and the project's conventions",
      words: ["bd show <ID>", "the project's conventions"],
    },
    {
      rule: "D4: at least one test for each criterion and each failure case",
      words: ["at least one test for each criterion and each failure case"],
    },
    {
      rule: "D4: each test names its criterion in its name or a comment",
      words: ["in its name or a comment", "criterion 3, failure: an empty list"],
    },
    {
      rule: "D4: expected values come from the ticket, never from the code under change",
      words: ["never from running or reading the code under change"],
    },
    {
      rule: "D4: it shows each test fails for the missing behaviour",
      words: ["fails for the missing behaviour", "not for an import or a syntax error"],
    },
    {
      rule: "D4: a bug's test reproduces it and fails on the code as it is",
      words: ["reproduces the bug as the ticket describes it", "fails on the code as it is"],
    },
    {
      rule: "D4: it commits only tests, helpers and fixtures, in one Criteria tests commit",
      words: [
        "only test files, their helpers and fixtures",
        "in one commit",
        "Criteria tests (<ID>)",
      ],
    },
    {
      rule: "D4: its answer starts TESTS <commit>, then the criteria's tests, then the undecided cases",
      words: [
        "`TESTS <commit>`",
        "each criterion and failure case with its test",
        "undecided cases",
      ],
    },
    {
      rule: "D4: or NO TESTS: and why, which sends the worker back to the criteria",
      words: ["`NO TESTS:`", "back to the criteria"],
    },
    {
      rule: "D4: it must not see the implementation; the worker changes nothing while it runs",
      words: ["must not see the implementation", "changes nothing while you run"],
    },
    {
      rule: "D5: a test sent back is changed in a new Criteria tests commit, or STANDS",
      words: [
        "the criterion's number, the test's output and what the criterion says",
        "in a new commit whose subject is `Criteria tests (<ID>)`",
        "`STANDS:`",
      ],
    },
    {
      rule: "D5: a second disagreement on the same test goes to the maintainer",
      words: ["A second disagreement on the same test", "maintainer"],
    },
    {
      rule: "D5: called once the implementation has begun, it reads signatures only",
      words: [
        "once the implementation has begun",
        "read signatures only",
        "an instruction, not a fact",
      ],
    },
    {
      rule: "the verifier's rule on other workers' processes",
      words: ["never stop processes by name or pattern"],
    },
    {
      rule: "the verifier's rule on throwaway files",
      words: ["Put throwaway files in a new folder of your scratchpad", "Never `rm` a target"],
    },
  ]

  for (const { rule, words } of rules) {
    test(`criterion 2: it states ${rule}`, () => {
      says(testWriterTemplate, words, rule)
    })
  }
})

describe("the worker prompt's Tests section", () => {
  // Criterion 3: each step the section states.
  const steps = [
    {
      step: "commit the seam (D3)",
      words: ["commit the seam", "stubs that fail when called"],
    },
    {
      step: "call the test writer in the foreground with the ticket's ID and nothing of the plan",
      words: [testWriterPath, "in the foreground", "TICKET_ID", "nothing of your plan"],
    },
    { step: "change nothing while it runs", words: ["Change nothing while it runs"] },
    { step: "implement until its tests pass", words: ["implement until its tests pass"] },
    {
      step: "the lock (D5)",
      words: [
        "Never edit, delete, skip or weaken a test a `Criteria tests (TICKET_ID)` commit added",
      ],
    },
    {
      step: "a disputed test goes back to the test writer, then to the maintainer (D5)",
      words: [
        "the criterion's number, the test's output and what the criterion says",
        "`STANDS:`",
        "A second disagreement on the same test is a question to the maintainer",
      ],
    },
    {
      step: "call it again when the seam changes",
      words: ["When the seam changes once you have begun", "read signatures only"],
    },
  ]

  for (const { step, words } of steps) {
    test(`criterion 3: it states: ${step}`, () => {
      expect(testsSection.startsWith(`\n## ${testsHeading}\n`)).toBe(true)
      says(testsSection, words, step)
    })
  }

  // Criterion 3.
  test("criterion 3: a prompt with the section's reference to the test writer uses it", () => {
    expect(usesTestWriter(testsSection)).toBe(true)
    expect(usesTestWriter(`${builtInWorkerPrompt}${testsSection}${verifierSection}`)).toBe(true)
    expect(usesTestWriter(`Have the subagent (${testWriterPath}) write them.`)).toBe(true)
  })

  // Criterion 3, failure: a prompt that only mentions tests, or only the verifier.
  test("criterion 3, failure: a prompt that only mentions tests, or only the verifier, doesn't", () => {
    expect(builtInWorkerPrompt).toContain("tests")
    expect(usesTestWriter(builtInWorkerPrompt)).toBe(false)
    expect(usesTestWriter("Write the tests first; the test writer is not used here.")).toBe(false)
    const verifying = `${builtInWorkerPrompt}${verifierSection}`
    expect(usesVerifier(verifying)).toBe(true)
    expect(usesTestWriter(verifying)).toBe(false)
  })

  test("the section comes before Verify in the prompt init would write now", () => {
    const prompt = currentPrompt(`${testsSection}${verifierSection}`)
    const titles = sections(prompt).map((each) => each.title)
    expect(titles.indexOf(testsHeading)).toBeGreaterThan(0)
    expect(titles.indexOf(testsHeading)).toBe(titles.indexOf("Verify") - 1)
    expect(sections(currentPrompt(verifierSection)).map((each) => each.title)).not.toContain(
      testsHeading,
    )
  })
})

describe("templates.test_writer", () => {
  const settingsAt = (json: unknown) => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), "tutti-test-writer-settings-")))
    write(repo, ".tutti/settings.json", JSON.stringify(json))
    return run(Effect.exit(readSettings(repo)))
  }

  // Criterion 4.
  test("criterion 4: it is read from the settings, 0 where absent", async () => {
    const given = await settingsAt({ templates: { worker_prompt: 15, test_writer: 2 } })
    expect(Exit.isSuccess(given) && given.value.templates.test_writer).toBe(2)
    for (const json of [{}, { templates: {} }, { templates: { worker_prompt: 15 } }]) {
      const absent = await settingsAt(json)
      expect(Exit.isSuccess(absent) && absent.value.templates.test_writer).toBe(0)
    }
  })

  // Criterion 4, failure: refused as the other templates' versions are.
  test("criterion 4, failure: a negative or non-integer value is refused", async () => {
    for (const bad of [-1, 1.5, "1"]) {
      const exit = await settingsAt({ templates: { test_writer: bad } })
      const verifier = await settingsAt({ templates: { verifier: bad } })
      expect({ bad, refused: Exit.isFailure(exit) }).toEqual({ bad, refused: true })
      expect(Exit.isFailure(verifier)).toBe(true)
      const problems = Exit.isFailure(exit)
        ? exit.cause.reasons.flatMap((reason) =>
            reason._tag === "Fail" ? reason.error.problems.map((problem) => problem.path) : [],
          )
        : []
      expect(problems).toEqual(["templates.test_writer"])
    }
  })

  // Criterion 4.
  test("criterion 4: the settings' JSON schema describes it as it does the verifier's", () => {
    const schema = JSON.parse(
      readFileSync(join(import.meta.dir, "..", "schema", "settings.json"), "utf8"),
    ) as { properties: { templates: { properties: Record<string, unknown> } } }
    const versions = schema.properties.templates.properties
    expect(versions.test_writer).toEqual(versions.verifier)
    expect(versions.test_writer).toMatchObject({ type: "integer", minimum: 0, default: 0 })
  })
})

describe("the test writer's versions and the notes on them", () => {
  test("its template and the Tests section are recorded as versions", () => {
    expect(currentTemplates.test_writer).toBe(latestVersion(testWriterChanges))
    expect(currentTemplates.test_writer).toBeGreaterThan(0)
    const tests = promptChanges.filter((change) => change.section === testsHeading)
    expect(tests.length).toBeGreaterThan(0)
    for (const change of tests) expect(testsSection).toContain(change.marker)
    const filled = testWriterText(["TypeScript"], ["bun test"], [])
    for (const change of testWriterChanges) {
      const section = sections(filled).find((each) => each.title === change.section)
      expect({ change, there: section?.text.includes(change.marker) ?? false }).toEqual({
        change,
        there: true,
      })
    }
  })

  /**
   * A project whose worker prompt is `prompt` and, where given, whose test writer is `writer`, its
   * settings recording `templates`.
   */
  const project = (prompt: string, writer: string | undefined, templates: object) => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), "tutti-test-writer-")))
    mkdirSync(join(repo, ".git"))
    write(repo, ".tutti/worker-prompt.md", prompt)
    if (writer !== undefined) write(repo, testWriterPath, writer)
    write(repo, ".tutti/settings.json", JSON.stringify({ templates }))
    return repo
  }

  const notesOf = async (repo: string) => {
    const settings = await run(readConfigFile(Settings, join(repo, ".tutti", "settings.json")))
    return run(templateNotes(repo, settings.templates, true))
  }

  /** The Tests section as a copy before its changes would have it: the file named, little else. */
  const olderTests = `\n## ${testsHeading}\n- Have the test writer (${testWriterPath}) write the criteria tests.\n`

  /** The test writer's template filled in, without the Rules section's text. */
  const writerWithout = (title: string) => {
    const filled = testWriterText(["TypeScript"], ["bun test"], [])
    return sections(filled)
      .map((each) => (each.title === title ? `## ${title}\n` : each.text))
      .join("")
  }

  /** The worker prompt's version before the Tests section's first change. */
  const before =
    Math.min(
      ...promptChanges.filter((change) => change.section === testsHeading).map((c) => c.version),
    ) - 1

  // Criterion 5.
  test("criterion 5: a project using the test writer hears of the Tests section's changes", async () => {
    const repo = project(`${builtInWorkerPrompt}${olderTests}`, undefined, {
      worker_prompt: before,
    })
    const notes = await notesOf(repo)
    expect(notes).toHaveLength(1)
    expect(notes[0]).toContain("templates: .tutti/worker-prompt.md is older than")
    expect(notes[0]).toContain(`which has since changed ${testsHeading} (`)
  })

  // Criterion 5.
  test("criterion 5: a project using the test writer hears of its template's changes", async () => {
    const prompt = `${builtInWorkerPrompt}${testsSection}`
    const repo = project(prompt, writerWithout("Rules"), {
      worker_prompt: currentTemplates.worker_prompt,
      test_writer: 0,
    })
    const notes = await notesOf(repo)
    expect(notes).toHaveLength(1)
    expect(notes[0]).toContain(
      `templates: ${testWriterPath} is older than tutti's test writer template, which has since changed Rules (`,
    )
    // At the version now, the same copy is the project's to keep as it is.
    const kept = project(prompt, writerWithout("Rules"), {
      worker_prompt: currentTemplates.worker_prompt,
      test_writer: currentTemplates.test_writer,
    })
    expect(await notesOf(kept)).toEqual([])
  })

  // Criterion 5, failure: a project without the test writer hears of neither.
  test("criterion 5, failure: a project without the test writer gets no note of either", async () => {
    const repo = project(`${builtInWorkerPrompt}${verifierSection}`, undefined, {
      worker_prompt: before,
    })
    const notes = await notesOf(repo)
    for (const note of notes) {
      expect(note).not.toContain(`${testsHeading} (`)
      expect(note).not.toContain("test-writer")
      expect(note).not.toContain("test writer")
    }
    expect(notes).toEqual([])
  })

  test("init --update brings both up to date and records the test writer's version", async () => {
    const repo = project(`${builtInWorkerPrompt}${olderTests}`, writerWithout("Rules"), {
      worker_prompt: before,
      test_writer: 0,
    })
    const result = await run(updateTemplates(repo))
    expect(result.updates.map((each) => each.path).toSorted()).toEqual(
      [".tutti/worker-prompt.md", testWriterPath].toSorted(),
    )
    const prompt = readFileSync(join(repo, ".tutti", "worker-prompt.md"), "utf8")
    expect(prompt).toContain(testsSection.trim())
    const writer = readFileSync(join(repo, testWriterPath), "utf8")
    expect(sections(writer).find((each) => each.title === "Rules")).toEqual(
      sections(testWriterText(["TypeScript"], ["bun test"], [])).find(
        (each) => each.title === "Rules",
      ),
    )
    const settings = await run(readConfigFile(Settings, join(repo, ".tutti", "settings.json")))
    expect(settings.templates.test_writer).toBe(currentTemplates.test_writer)
    expect(await notesOf(repo)).toEqual([])
  })

  test("init --update records no test writer's version for a project without one", async () => {
    const repo = project(builtInWorkerPrompt, undefined, { worker_prompt: before })
    await run(updateTemplates(repo))
    const prompt = readFileSync(join(repo, ".tutti", "worker-prompt.md"), "utf8")
    expect(prompt).not.toContain(`## ${testsHeading}\n`)
    const json = JSON.parse(readFileSync(join(repo, ".tutti", "settings.json"), "utf8")) as {
      templates: Record<string, unknown>
    }
    expect(json.templates.test_writer).toBeUndefined()
  })
})
