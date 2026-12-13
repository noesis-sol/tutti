// tutti init offers the test writer (§ 8.3, tutti-jfcm.6): the Checks step's question after the
// verifier's, offered as yes, and --test-writer; where it is chosen init writes the test-writer
// subagent with the project's stack and checks, puts the Tests section in the worker prompt before
// Verify and records templates.test_writer, in the setup it writes as one; and tutti init --update
// brings a project's test writer and Tests section up to date, adding neither where it has none.
import { describe, expect, test } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { PassThrough } from "node:stream"
import { BunServices } from "@effect/platform-bun"
import { ConfigProvider, Effect, Exit, Layer, Option, Result } from "effect"
import { type InitFlagTexts, readInitFlags } from "../src/cli/commands.ts"
import { type ChecksAnswers, type ChecksQuestions, scoutSearch } from "../src/init/checks.ts"
import { type InitFlags, type InitForm, type InitSummary, init } from "../src/init/init.ts"
import { lineForm } from "../src/init/lineForm.ts"
import { type Machine, stepLine } from "../src/init/steps.ts"
import { updateTemplates } from "../src/init/update.ts"
import { Organs } from "../src/organs/Organs.ts"
import { builtInWorkerPrompt } from "../src/project/prompt.ts"
import { tuttiScheme } from "../src/project/scheme.ts"
import {
  testsSection,
  testWriterPath,
  verifierPath,
  verifierSection,
} from "../src/project/templateFiles.ts"
import { currentTemplates, sections } from "../src/project/templateVersions.ts"
import { RunLock } from "../src/services/RunLock.ts"
import * as TestAccount from "../src/testing/Account.ts"
import * as TestAppConfig from "../src/testing/AppConfig.ts"
import * as TestBeads from "../src/testing/Beads.ts"
import { layer as logLayer } from "../src/testing/Log.ts"
import { layer as cannedLayer } from "../src/testing/Organs.ts"
import { streamInput } from "../src/ui/plain/forms.ts"
import { FormCancelled } from "../src/ui/questions.ts"
import { makeTheme } from "../src/ui/theme.ts"

const promptPath = ".tutti/worker-prompt.md"

/** A temp repository (its top and git folder) and a home folder. */
const newProject = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tutti-init-test-writer-")))
  const repo = join(root, "repo")
  const commonDir = join(repo, ".git")
  const home = join(root, "home")
  mkdirSync(commonDir, { recursive: true })
  mkdirSync(home)
  return { repo, commonDir, home }
}

type Project = ReturnType<typeof newProject>

/** A machine with bd on the PATH, each command answered with "". */
const machine = (project: Project): Machine => ({
  run: () => Effect.succeed(""),
  which: (command) => (command === "bd" ? "/opt/bin/bd" : null),
  env: (name) => (name === "HOME" ? project.home : undefined),
  platform: "darwin",
  executable: () => false,
})

/** A scripted form answering the Checks step with `answers`, keeping the questions it was asked. */
const checksForm = (answers: ChecksAnswers) => {
  const asked: Array<ChecksQuestions> = []
  const form: InitForm = {
    workers: () => Effect.succeed({}),
    checks: (questions) =>
      Effect.sync(() => {
        asked.push(questions)
        return answers
      }),
    trust: () => Effect.succeed(false),
    import: () => Effect.succeed(false),
  }
  return { form, asked }
}

/** Runs init in `project` with `flags` and `form` (none: no terminal): its exit. */
const initExit = (project: Project, flags: InitFlags, form: InitForm | null = null) => {
  const organs = Organs.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(cannedLayer({}, []), TestAppConfig.layer(TestAppConfig.appConfig({}))).pipe(
        Layer.provideMerge(logLayer()),
      ),
    ),
  )
  return Effect.runPromise(
    Effect.exit(
      init({
        repo: project.repo,
        commonDir: project.commonDir,
        branch: "main",
        version: "0.1.0",
        flags,
        form,
        scout: scoutSearch(project.repo).pipe(Effect.provide(organs)),
        machine: machine(project),
        configure: Effect.succeed(TestAppConfig.appConfig({}, project.repo)),
        account: TestAccount.layer(),
        claudeConfig: join(project.home, ".claude.json"),
      }),
    ).pipe(
      Effect.provide(RunLock.layer),
      Effect.provide(TestBeads.layer([])),
      Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { HOME: project.home } }))),
      Effect.provide(BunServices.layer),
    ),
  )
}

/** Runs init as initExit does, and gives its summary. */
const runInit = async (
  project: Project,
  flags: InitFlags,
  form: InitForm | null = null,
): Promise<InitSummary> => {
  const exit = await initExit(project, flags, form)
  if (Exit.isFailure(exit)) throw new Error(`init failed: ${String(exit.cause)}`)
  return exit.value
}

const lines = (summary: InitSummary) => summary.steps.map(stepLine)

/** The files every step of `summary` names to commit. */
const committed = (summary: InitSummary) => summary.steps.flatMap((each) => each.commit ?? [])

const read = (project: Project, path: string) => readFileSync(join(project.repo, path), "utf8")

const write = (repo: string, path: string, text: string) => {
  mkdirSync(dirname(join(repo, path)), { recursive: true })
  writeFileSync(join(repo, path), text)
}

const settingsOf = (project: Project) =>
  JSON.parse(read(project, ".tutti/settings.json")) as {
    readonly templates?: Record<string, unknown>
  }

/** How many times `text` has the Tests section's heading. */
const testsHeadings = (text: string) => text.split("\n## Tests\n").length - 1

/** The flags that give the runners their commands, so that the test writer is told them. */
const checksGiven: InitFlags = {
  force: false,
  checkFast: "npm test",
  checkFull: "npx playwright test",
}

describe("tutti init --test-writer", () => {
  test("writes the test writer with the stack and checks, the Tests section and its version", async () => {
    const project = newProject()
    const { form, asked } = checksForm({
      stack: ["TypeScript 5.9", "Playwright"],
      verifier: false,
    })
    const summary = await runInit(project, { ...checksGiven, testWriter: true }, form)

    expect(asked[0]?.testWriter).toBe(false)
    const writer = read(project, testWriterPath)
    expect(writer).toStartWith("---\nname: test-writer\n")
    expect(writer).toContain("- TypeScript 5.9\n- Playwright\n")
    expect(writer).toContain("before it merges it, runs:\n  - `npm test`\n")
    expect(writer).toContain("`scripts/check-fast.sh`, then:\n  - `npx playwright test`\n")
    expect(writer).not.toContain("{{")
    expect(read(project, promptPath)).toEndWith(testsSection)
    expect(settingsOf(project).templates?.test_writer).toBe(currentTemplates.test_writer)
    expect(lines(summary)).toContain(
      "✓ test writer  wrote .claude/agents/test-writer.md; the worker prompt has workers call it for a ticket's tests before they write the code",
    )
    // In the one setup init writes: the files to commit name the test writer and the prompt.
    expect(committed(summary)).toContain(testWriterPath)
    expect(summary.next.join("\n")).toContain(testWriterPath)
  })

  test("beside --verifier, the Tests section comes before Verify", async () => {
    const project = newProject()
    await runInit(project, { force: false, verifier: true, testWriter: true })
    const prompt = read(project, promptPath)
    expect(prompt).toEndWith(`${testsSection}${verifierSection}`)
    expect(existsSync(join(project.repo, verifierPath))).toBe(true)
    expect(existsSync(join(project.repo, testWriterPath))).toBe(true)
  })

  test("in a prompt that runs the verifier already, the section goes before Verify", async () => {
    const project = newProject()
    await runInit(project, { force: false, verifier: true, testWriter: false })
    write(project.repo, promptPath, `${read(project, promptPath)}\n## Ours\n- Our own rule.\n`)
    await runInit(project, { force: false, testWriter: true })
    const prompt = read(project, promptPath)
    expect(prompt.indexOf("\n## Tests\n")).toBeGreaterThan(0)
    expect(prompt.indexOf("\n## Tests\n")).toBeLessThan(prompt.indexOf("\n## Verify\n"))
    expect(prompt).toContain(`${testsSection}${verifierSection}`)
    expect(prompt).toEndWith("\n## Ours\n- Our own rule.\n")
  })

  test("--test-writer=false writes neither the file, the section nor the version", async () => {
    const project = newProject()
    const summary = await runInit(project, { force: false, testWriter: false })
    expect(existsSync(join(project.repo, testWriterPath))).toBe(false)
    expect(testsHeadings(read(project, promptPath))).toBe(0)
    expect(settingsOf(project).templates?.test_writer).toBeUndefined()
    expect(lines(summary).some((line) => line.includes("test writer"))).toBe(false)
  })

  test("a test-writer file already there is left as it is", async () => {
    const project = newProject()
    write(project.repo, testWriterPath, "---\nname: test-writer\n---\nOurs.\n")
    const summary = await runInit(project, { force: false, testWriter: true })
    expect(read(project, testWriterPath)).toBe("---\nname: test-writer\n---\nOurs.\n")
    expect(committed(summary)).not.toContain(testWriterPath)
    expect(settingsOf(project).templates?.test_writer).toBeUndefined()
    expect(lines(summary)).toContain(
      "✓ test writer  .claude/agents/test-writer.md is there; left as it is; the worker prompt has workers call it for a ticket's tests before they write the code",
    )
  })

  test("a second init doesn't add the section twice", async () => {
    const project = newProject()
    await runInit(project, { force: false, testWriter: true })
    const summary = await runInit(project, { force: false, testWriter: true })
    expect(testsHeadings(read(project, promptPath))).toBe(1)
    expect(lines(summary)).toContain(
      "• test writer  .claude/agents/test-writer.md is there; left as it is; the worker prompt calls it already",
    )
  })

  test("with --force, the template's prompt calls the test writer in use again", async () => {
    const project = newProject()
    await runInit(project, { force: false, testWriter: true })
    await runInit(project, { force: true })
    expect(testsHeadings(read(project, promptPath))).toBe(1)
  })
})

describe("the test writer's question", () => {
  test("the form asks it, and the answer writes the test writer", async () => {
    const project = newProject()
    const { form, asked } = checksForm({ testWriter: true })
    await runInit(project, { force: false }, form)
    expect(asked[0]?.testWriter).toBe(true)
    expect(existsSync(join(project.repo, testWriterPath))).toBe(true)
    expect(testsHeadings(read(project, promptPath))).toBe(1)
  })

  test("declined, nothing of it is written", async () => {
    const project = newProject()
    const { form } = checksForm({ testWriter: false })
    await runInit(project, { force: false }, form)
    expect(existsSync(join(project.repo, testWriterPath))).toBe(false)
    expect(testsHeadings(read(project, promptPath))).toBe(0)
  })

  test("it isn't asked where the file is there and the prompt calls it", async () => {
    const project = newProject()
    await runInit(project, { force: false, testWriter: true })
    const { form, asked } = checksForm({})
    await runInit(project, { force: false }, form)
    expect(asked[0]?.testWriter).toBe(false)
    expect(testsHeadings(read(project, promptPath))).toBe(1)
  })

  test("it is asked where the file is there but the prompt doesn't call it", async () => {
    const project = newProject()
    write(project.repo, testWriterPath, "---\nname: test-writer\n---\nOurs.\n")
    const { form, asked } = checksForm({ testWriter: false })
    await runInit(project, { force: false }, form)
    expect(asked[0]?.testWriter).toBe(true)
  })

  test("without a terminal or a flag, nothing is written and the line names --test-writer", async () => {
    const project = newProject()
    const summary = await runInit(project, { force: false })
    expect(existsSync(join(project.repo, testWriterPath))).toBe(false)
    expect(testsHeadings(read(project, promptPath))).toBe(0)
    expect(lines(summary)).toContain(
      "• test writer  not asked (no terminal): --test-writer writes .claude/agents/test-writer.md, a subagent that writes each ticket's tests from its criteria before the worker writes the code",
    )
  })

  test("Esc in the Checks step leaves the project as it was", async () => {
    const project = newProject()
    const form: InitForm = {
      ...checksForm({}).form,
      checks: () => Effect.fail(new FormCancelled()),
    }
    const exit = await initExit(project, { force: false, testWriter: true }, form)
    expect(Exit.isFailure(exit)).toBe(true)
    expect(existsSync(join(project.repo, ".tutti"))).toBe(false)
    expect(existsSync(join(project.repo, testWriterPath))).toBe(false)
  })
})

describe("the question in the line form", () => {
  /** The line form's Checks step over `input`, which then ends: its answers and what it wrote. */
  const answer = async (input: string, questions: ChecksQuestions) => {
    const stream = new PassThrough()
    stream.write(input)
    stream.end()
    let output = ""
    const exit = await Effect.runPromiseExit(
      Effect.scoped(
        Effect.gen(function* () {
          const form = lineForm({
            input: yield* streamInput(stream),
            write: (text) => {
              output += text
            },
            theme: makeTheme(tuttiScheme, {
              appearance: "dark",
              depth: "truecolor",
              noColor: true,
            }),
          })
          return yield* form.checks(questions)
        }),
      ),
    )
    return { answers: Exit.isSuccess(exit) ? exit.value : String(exit), output }
  }

  const questions: ChecksQuestions = {
    checks: null,
    setup: null,
    prefix: null,
    verifier: true,
    testWriter: true,
  }

  test("comes after the verifier's, with yes offered", async () => {
    // The verifier declined; Enter for the test writer.
    const { answers, output } = await answer("n\n\n", questions)
    expect(answers).toEqual({ verifier: false, testWriter: true })
    const verifier = output.indexOf("Add a verification step for workers?")
    const writer = output.indexOf("Have a separate agent write each ticket's tests")
    expect(verifier).toBeGreaterThanOrEqual(0)
    expect(writer).toBeGreaterThan(verifier)
    expect(output).toContain("before the worker writes the code")
  })

  test("declined with n", async () => {
    const { answers } = await answer("n\n", { ...questions, verifier: false })
    expect(answers).toEqual({ testWriter: false })
  })
})

describe("--test-writer's text", () => {
  const none = Option.none<string>()
  const texts: InitFlagTexts = {
    checkFast: none,
    checkFull: none,
    checkFastTimeout: none,
    checkFullTimeout: none,
    setup: none,
    concurrent: none,
    workerModel: none,
    workerEffort: none,
    mcp: none,
    changelogUnion: none,
    installBeads: none,
    verifier: none,
    testWriter: none,
    prefix: none,
    noMouse: none,
    noChecks: none,
    force: false,
  }

  test("given alone it is on, =false off, and anything else a problem", () => {
    expect(readInitFlags({ ...texts, testWriter: Option.some("true") })).toEqual(
      Result.succeed({ testWriter: true, force: false }),
    )
    expect(readInitFlags({ ...texts, testWriter: Option.some("false") })).toEqual(
      Result.succeed({ testWriter: false, force: false }),
    )
    const wrong = readInitFlags({ ...texts, testWriter: Option.some("maybe") })
    expect(Result.isFailure(wrong) ? wrong.failure[0] : "").toStartWith("--test-writer ")
  })
})

describe("tutti init --update and the test writer", () => {
  const run = <A, E>(effect: Effect.Effect<A, E, BunServices.BunServices>) =>
    Effect.runPromise(effect.pipe(Effect.provide(BunServices.layer)))

  test("rewrites the sections the template changed, keeping the project's edits in the others", async () => {
    const project = newProject()
    await runInit(project, { force: false, testWriter: true })
    // A copy written before the Rules section had its words, with a line of the project's own in
    // a section that has every change; the Tests section as an older copy had it.
    const writer = sections(read(project, testWriterPath))
      .map((each) =>
        each.title === "Rules"
          ? "## Rules\n- Our old rule.\n"
          : each.title === "Its checks"
            ? `${each.text}- Our own note on the checks.\n`
            : each.text,
      )
      .join("")
    write(project.repo, testWriterPath, writer)
    const prompt = read(project, promptPath).replace(
      testsSection,
      `\n## Tests\n- Have the test writer (${testWriterPath}) write the criteria tests.\n`,
    )
    write(project.repo, promptPath, prompt)
    write(
      project.repo,
      ".tutti/settings.json",
      JSON.stringify({ templates: { worker_prompt: 1, test_writer: 0 } }),
    )

    const result = await run(updateTemplates(project.repo))
    expect(result.updates.map((each) => each.path).toSorted()).toEqual(
      [promptPath, testWriterPath].toSorted(),
    )
    const after = read(project, testWriterPath)
    expect(after).not.toContain("- Our old rule.\n")
    expect(after).toContain("`STANDS:` and why")
    expect(after).toContain("- Our own note on the checks.\n")
    expect(read(project, promptPath)).toContain(testsSection.trim())
    expect(settingsOf(project).templates?.test_writer).toBe(currentTemplates.test_writer)
  })

  test("adds neither the file nor the section to a project without the test writer", async () => {
    const project = newProject()
    await runInit(project, { force: false, testWriter: false })
    write(project.repo, ".tutti/settings.json", JSON.stringify({ templates: { worker_prompt: 1 } }))
    await run(updateTemplates(project.repo))
    expect(existsSync(join(project.repo, testWriterPath))).toBe(false)
    expect(testsHeadings(read(project, promptPath))).toBe(0)
    expect(read(project, promptPath)).toStartWith(builtInWorkerPrompt.slice(0, 40))
  })
})
