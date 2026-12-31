// A ticket's label can limit the files its worker edits (tutti-6gj5): workers.label_paths, from a
// label to globs, and the PreToolUse hook a worker so labelled gets, as its options and the live
// host give it. Its limit over a run, resumes and later runs: test/edit-limit-resume.test.ts.

import { beforeAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, posix } from "node:path"
import type { HookInput, HookJSONOutput, Options } from "@anthropic-ai/claude-agent-sdk"
import { BunServices } from "@effect/platform-bun"
import { Effect, Exit, FileSystem, Layer } from "effect"
import fc from "fast-check"
import { AgentHost } from "../src/agent/AgentHost.ts"
import { layer as liveLayer } from "../src/agent/AgentHostLive.ts"
import { type ChosenServers, noServersNote } from "../src/agent/mcp.ts"
import { type WorkerCallbacks, workerOptions } from "../src/agent/options.ts"
import type { AppConfigValue } from "../src/core/AppConfig.ts"
import type { ConfigFileInvalid } from "../src/project/configFile.ts"
import { readSettings, settingsPath } from "../src/project/settings.ts"
import type { TicketId } from "../src/services/Beads.ts"
import { appConfig, layer as configLayer } from "../src/testing/AppConfig.ts"
import { allowAll, layer as attentionLayer } from "../src/testing/Attention.ts"
import { layer as claudeCodeLayer } from "../src/testing/ClaudeCode.ts"
import { layer as eventsLayer } from "../src/testing/EventStream.ts"
import { layer as logLayer } from "../src/testing/Log.ts"
import { layer as transcriptsLayer } from "../src/testing/Transcripts.ts"

type LabelPaths = Readonly<Record<string, ReadonlyArray<string>>>

const id = "t-1" as TicketId
const noServers: ChosenServers = { servers: [], note: noServersNote }

/** The tools that change a file, each with the field of its input that names the file. */
const editTools = [
  ["Edit", "file_path"],
  ["Write", "file_path"],
  ["MultiEdit", "file_path"],
  ["NotebookEdit", "notebook_path"],
] as const

/** A main checkout, a ticket's worktree and a scratch folder, each with docs/ and src/, and links. */
const layout = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tutti-edit-limit-")))
  const repo = join(root, "repo")
  const worktree = join(root, "worktree")
  const scratch = join(root, "scratch")
  for (const dir of [repo, worktree, scratch, `${worktree}-other`]) {
    for (const part of ["docs", "src"]) mkdirSync(join(dir, part), { recursive: true })
    writeFileSync(join(dir, "docs/a.md"), "a\n")
    writeFileSync(join(dir, "src/a.ts"), "export const a = 1\n")
  }
  // In the worktree's docs/, a folder and a file that are src/'s; in the scratch folder too.
  symlinkSync("../src", join(worktree, "docs/linked"))
  symlinkSync("../src/a.ts", join(worktree, "docs/linked.ts"))
  // A link to a file of src/ not there yet, which a Write through it makes.
  symlinkSync("../src/unwritten.ts", join(worktree, "docs/unwritten.ts"))
  symlinkSync(join(worktree, "src"), join(scratch, "linked"))
  // The worktree by another name.
  symlinkSync(worktree, join(root, "alias"))
  return { root, repo, worktree, scratch, alias: join(root, "alias") }
}

let at: ReturnType<typeof layout>
beforeAll(() => {
  at = layout()
})

const callbacks: WorkerCallbacks = {
  canUseTool: async () => ({ behavior: "allow" }),
  onElicitation: async () => ({ action: "decline" }),
  hooks: {},
  stderr: () => {},
}

const configWith = (label_paths: LabelPaths, repo: string): AppConfigValue => {
  const base = appConfig({}, repo)
  return {
    ...base,
    settings: { ...base.settings, workers: { ...base.settings.workers, label_paths } },
  }
}

interface Worker {
  readonly labelPaths?: LabelPaths
  readonly labels?: ReadonlyArray<string>
  readonly worktree?: string
  readonly repo?: string
}

/** The options of the ticket's worker: by default labelled docs, with {"docs": ["docs/"]}. */
const optionsOf = (worker: Worker = {}): Options =>
  workerOptions({
    config: configWith(worker.labelPaths ?? { docs: ["docs/"] }, worker.repo ?? at.repo),
    ticket: id,
    worktree: worker.worktree ?? at.worktree,
    prompt: null,
    servers: noServers,
    skills: false,
    labels: worker.labels ?? ["docs"],
    callbacks,
    session: { _tag: "New", sessionId: "11111111-1111-4111-8111-111111111111" },
  })

/** What the PreToolUse hooks of `options` answer a call of `tool`, those whose matcher takes it. */
const answers = async (
  options: Pick<Options, "hooks">,
  tool: string,
  input: unknown,
  extra: object = {},
): Promise<ReadonlyArray<HookJSONOutput>> => {
  const call = {
    hook_event_name: "PreToolUse",
    session_id: "s-1",
    transcript_path: "/transcript.jsonl",
    cwd: at.worktree,
    tool_name: tool,
    tool_input: input,
    tool_use_id: "toolu_1",
    ...extra,
  } as HookInput
  const given: Array<HookJSONOutput> = []
  for (const { matcher, hooks } of options.hooks?.PreToolUse ?? []) {
    const takes =
      matcher === undefined ||
      matcher === "" ||
      matcher === "*" ||
      new RegExp(`^(?:${matcher})$`).test(tool)
    if (!takes) continue
    for (const hook of hooks) {
      given.push(await hook(call, "toolu_1", { signal: new AbortController().signal }))
    }
  }
  return given
}

/** The hooks' decision on a call: "let be" where each answers {}, else the denial's reason. */
const decision = async (
  options: Pick<Options, "hooks">,
  tool: string,
  input: unknown,
  extra: object = {},
): Promise<{ readonly denied: string } | "let be"> => {
  const said = (await answers(options, tool, input, extra)).filter(
    (answer) => Object.keys(answer).length > 0,
  )
  if (said.length === 0) return "let be"
  expect(said).toEqual([
    {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: expect.any(String),
      },
    },
  ])
  const [answer] = said as unknown as ReadonlyArray<{
    readonly hookSpecificOutput: { readonly permissionDecisionReason: string }
  }>
  return { denied: answer?.hookSpecificOutput.permissionDecisionReason ?? "" }
}

const denied = { denied: expect.any(String) }

/** The decision on an Edit of `path` by `worker`. */
const editing = (path: string, worker: Worker = {}) =>
  decision(optionsOf(worker), "Edit", { file_path: path, old_string: "a", new_string: "b" })

describe("a worker whose ticket's label is in label_paths", () => {
  for (const [tool, field] of editTools) {
    test(`criterion 1: ${tool} of src/a.ts is denied, of docs/a.md and docs/deep/b.md let be`, async () => {
      const options = optionsOf()
      const of = (path: string) =>
        decision(options, tool, { [field]: join(at.worktree, path), content: "b" })
      expect(await of("src/a.ts")).toEqual(denied)
      expect(await of("docs/a.md")).toBe("let be")
      expect(await of("docs/deep/b.md")).toBe("let be")
    })

    test(`criterion 1, failure: ${tool} with its path missing or not a string is denied`, async () => {
      const options = optionsOf()
      expect(await decision(options, tool, {})).toEqual(denied)
      for (const path of [undefined, null, 3, true, ["docs/a.md"], { path: "docs/a.md" }]) {
        expect(await decision(options, tool, { [field]: path })).toEqual(denied)
      }
    })
  }

  test("criterion 1, failure: a path in another tool's field is a missing one", async () => {
    const path = join(at.worktree, "docs/a.md")
    expect(await decision(optionsOf(), "NotebookEdit", { file_path: path })).toEqual(denied)
    expect(await decision(optionsOf(), "Edit", { notebook_path: path })).toEqual(denied)
  })

  test("criterion 1: the reason names the file, the label and the globs", async () => {
    const said = await editing(join(at.worktree, "src/a.ts"), {
      labels: ["handbook"],
      labelPaths: { handbook: ["guide/", "*.mdx"], web: ["site/"] },
    })
    expect(said).toEqual(denied)
    const reason = said === "let be" ? "" : said.denied
    for (const named of ["src/a.ts", "handbook", "guide/", "*.mdx"]) {
      expect(reason).toContain(named)
    }
  })

  test("criterion 1: a subagent's call is held to it too", async () => {
    const subagent = { agent_id: "agent-1", agent_type: "general-purpose" }
    const of = (path: string) =>
      decision(optionsOf(), "Write", { file_path: join(at.worktree, path) }, subagent)
    expect(await of("src/a.ts")).toEqual(denied)
    expect(await of("docs/a.md")).toBe("let be")
  })

  test("criterion 1: a glob with a slash is from the top, one without a name in any folder", async () => {
    const top = (path: string) => editing(join(at.worktree, path))
    expect(await top("src/docs/a.md")).toEqual(denied)
    expect(await top("docs-old/a.md")).toEqual(denied)
    const named = (path: string) =>
      editing(join(at.worktree, path), { labelPaths: { docs: ["*.md", "site/*.html"] } })
    expect(await named("README.md")).toBe("let be")
    expect(await named("src/deep/notes.md")).toBe("let be")
    expect(await named("site/index.html")).toBe("let be")
    expect(await named("src/site/index.html")).toEqual(denied)
    expect(await named("src/a.ts")).toEqual(denied)
  })

  test("criterion 1: the live host gives it the hook, started and resumed", async () => {
    const launched: Array<Options> = []
    const claudeCode = claudeCodeLayer({
      next: (launch) =>
        Effect.sync(() => {
          launched.push(launch.options as Options)
          return { ticket: id, steps: [] }
        }),
      record: () => Effect.void,
      draw: Effect.succeed(1),
    })
    const host = liveLayer({
      prompt: { text: "Work on TICKET_ID.", file: null },
      servers: noServers,
      account: { billing: { _tag: "Subscription", keyUnused: false } },
    }).pipe(
      Layer.provide(
        Layer.mergeAll(
          claudeCode,
          attentionLayer(allowAll),
          transcriptsLayer(),
          FileSystem.layerNoop({ exists: () => Effect.succeed(true) }),
        ),
      ),
      Layer.provide(
        Layer.mergeAll(
          configLayer(configWith({ docs: ["docs/"] }, at.repo)),
          logLayer(),
          eventsLayer(),
        ),
      ),
    )
    const session = { sessionId: "s-1", cwd: at.worktree, labels: ["docs"] }
    await Effect.runPromise(
      Effect.gen(function* () {
        const agents = yield* AgentHost
        yield* agents.start(id, session)
        yield* agents.close(id)
        yield* agents.resume(id, session, { text: "Carry on.", from: "clientComposed" })
        yield* agents.end(id)
      }).pipe(Effect.provide(host), Effect.scoped),
    )
    expect(launched).toHaveLength(2)
    // The PreToolUse hooks of the host's own (the activity's) make no decision on an Edit.
    for (const options of launched) {
      const of = (path: string) => decision(options, "Edit", { file_path: join(at.worktree, path) })
      expect(await of("src/a.ts")).toEqual(denied)
      expect(await of("docs/a.md")).toBe("let be")
    }
  })
})

describe("the labels of a ticket", () => {
  const labelPaths = { docs: ["docs/"], web: ["site/"] }

  test("criterion 2: none of them in label_paths, no limit", async () => {
    const src = join(at.worktree, "src/a.ts")
    expect(await editing(src, { labelPaths, labels: [] })).toBe("let be")
    expect(await editing(src, { labelPaths, labels: ["solo", "doc"] })).toBe("let be")
    expect(await editing(src, { labelPaths: {}, labels: ["docs"] })).toBe("let be")
    // Names every object has are labels like others, not in label_paths.
    expect(await editing(src, { labelPaths, labels: ["constructor", "toString"] })).toBe("let be")
    const pathless = await decision(optionsOf({ labelPaths, labels: ["solo"] }), "Edit", {})
    expect(pathless).toBe("let be")
  })

  test("criterion 2: several of them, what any of them allows", async () => {
    const both = (path: string) =>
      editing(join(at.worktree, path), { labelPaths, labels: ["solo", "docs", "web"] })
    expect(await both("docs/a.md")).toBe("let be")
    expect(await both("site/index.html")).toBe("let be")
    expect(await both("src/a.ts")).toEqual(denied)
  })

  test("criterion 3: one with an empty list lets no file of the worktree change", async () => {
    const none = { labelPaths: { ...labelPaths, "read-only": [] }, labels: ["read-only"] }
    for (const path of ["docs/a.md", "src/a.ts", "README.md", "site/new/index.html"]) {
      expect(await editing(join(at.worktree, path), none)).toEqual(denied)
    }
  })

  test("criteria 2 and 3: beside one with an empty list, another allows what it does", async () => {
    const beside = {
      labelPaths: { ...labelPaths, "read-only": [] },
      labels: ["read-only", "docs"],
    }
    expect(await editing(join(at.worktree, "docs/a.md"), beside)).toBe("let be")
    expect(await editing(join(at.worktree, "src/a.ts"), beside)).toEqual(denied)
  })
})

describe("the path a call names", () => {
  test("criterion 4: is judged with its .. resolved", async () => {
    expect(await editing(`${at.worktree}/docs/../src/a.ts`)).toEqual(denied)
    expect(await editing(`${at.worktree}/src/../docs/a.md`)).toBe("let be")
  })

  test("criterion 4: is judged as the file a symlink leads to", async () => {
    // docs/linked is src/, docs/linked.ts src/a.ts; new.ts isn't there yet.
    expect(await editing(join(at.worktree, "docs/linked/a.ts"))).toEqual(denied)
    expect(await editing(join(at.worktree, "docs/linked/new.ts"))).toEqual(denied)
    expect(await editing(join(at.worktree, "docs/linked.ts"))).toEqual(denied)
    // From outside the worktree into it.
    expect(await editing(join(at.scratch, "linked/a.ts"))).toEqual(denied)
  })

  test("criterion 4: is judged as the file a symlink leads to, one not there yet too", async () => {
    // A Write of docs/unwritten.ts makes src/unwritten.ts.
    const path = join(at.worktree, "docs/unwritten.ts")
    expect(await decision(optionsOf(), "Write", { file_path: path, content: "b" })).toEqual(denied)
  })

  test("criterion 4: is judged alike where the worktree is named through a symlink", async () => {
    for (const worktree of [at.worktree, at.alias]) {
      for (const named of [at.worktree, at.alias]) {
        expect(await editing(join(named, "docs/a.md"), { worktree })).toBe("let be")
        expect(await editing(join(named, "src/a.ts"), { worktree })).toEqual(denied)
      }
    }
  })

  test("criterion 4: relative, is taken from the worktree", async () => {
    expect(await editing("docs/a.md")).toBe("let be")
    expect(await editing("./docs/deep/b.md")).toBe("let be")
    expect(await editing("src/a.ts")).toEqual(denied)
    expect(await editing("docs/../src/a.ts")).toEqual(denied)
    expect(await editing("docs/linked/a.ts")).toEqual(denied)
  })

  test("criterion 5: in the main checkout, is judged from its top", async () => {
    expect(await editing(join(at.repo, "src/a.ts"))).toEqual(denied)
    expect(await editing(join(at.repo, "docs/a.md"))).toBe("let be")
    expect(await editing("../repo/src/a.ts")).toEqual(denied)
  })

  test("criterion 5: outside the worktree and the main checkout, is let be", async () => {
    expect(await editing(join(at.scratch, "src/a.ts"))).toBe("let be")
    expect(await editing(join(at.scratch, "new/notes.txt"))).toBe("let be")
    // A folder whose name only starts as the worktree's does.
    expect(await editing(`${at.worktree}-other/src/a.ts`)).toBe("let be")
    const none = { labelPaths: { docs: [] } }
    expect(await editing(join(at.scratch, "src/a.ts"), none)).toBe("let be")
  })

  test("criteria 1 and 5: in a worktree inside the main checkout, is judged from the worktree's top", async () => {
    const worktree = join(at.repo, "trees/t-1")
    mkdirSync(join(worktree, "docs"), { recursive: true })
    expect(await editing(join(worktree, "docs/a.md"), { worktree })).toBe("let be")
    expect(await editing(join(worktree, "src/a.ts"), { worktree })).toEqual(denied)
  })

  test("criteria 1, 4 and 5: any relative path is let be only in docs/ or outside both", async () => {
    const options = optionsOf()
    const part = fc.constantFrom("docs", "src", "deep", ".", "..", "x.md")
    await fc.assert(
      fc.asyncProperty(fc.array(part, { minLength: 1, maxLength: 7 }), async (parts) => {
        const path = parts.join("/")
        // Where it leads from the worktree's top, which holds no other link on these names.
        const real = posix.normalize(path).replace(/\/$/, "")
        // The worktree itself and the folder docs aren't files a tool changes.
        fc.pre(real !== "." && real !== "docs")
        const free = real === ".." || real.startsWith("../") || real.startsWith("docs/")
        expect(await decision(options, "Write", { file_path: path })).toEqual(
          free ? "let be" : denied,
        )
      }),
    )
  })
})

describe("the other tools", () => {
  test("criterion 6: Read, Bash and any other are let be", async () => {
    const path = join(at.worktree, "src/a.ts")
    const calls: ReadonlyArray<readonly [string, unknown]> = [
      ["Read", { file_path: path }],
      ["Read", {}],
      ["Bash", { command: `echo b > ${path}` }],
      ["Grep", { pattern: "a", path }],
      ["mcp__files__Write", { file_path: path }],
    ]
    for (const labelPaths of [{ docs: ["docs/"] }, { docs: [] }]) {
      // The limit is there: it denies the same file's Edit.
      expect(await editing(path, { labelPaths })).toEqual(denied)
      for (const [tool, input] of calls) {
        expect(await decision(optionsOf({ labelPaths }), tool, input)).toBe("let be")
      }
    }
  })
})

/** What readSettings makes of a project's settings with these label_paths. */
const reading = (label_paths: unknown) => {
  const repo = mkdtempSync(join(tmpdir(), "tutti-label-paths-"))
  mkdirSync(join(repo, ".tutti"))
  writeFileSync(settingsPath(repo), JSON.stringify({ workers: { label_paths } }))
  return Effect.runPromise(Effect.exit(Effect.provide(readSettings(repo), BunServices.layer)))
}

/** The paths in the settings of the problems that refuse these label_paths. */
const refusedAt = async (label_paths: unknown): Promise<ReadonlyArray<string>> => {
  const exit: Exit.Exit<unknown, ConfigFileInvalid> = await reading(label_paths)
  if (Exit.isSuccess(exit)) throw new Error(`they were read: ${JSON.stringify(exit.value)}`)
  const reason = exit.cause.reasons.find((each) => each._tag === "Fail")
  if (reason === undefined) throw new Error(`expected a typed failure, got ${exit.cause}`)
  return reason.error.problems.map((problem) => problem.path)
}

describe("workers.label_paths in the settings", () => {
  test("criterion 8: labels with globs, or an empty list of them, are read as written", async () => {
    const label_paths = { docs: ["docs/", "*.md"], "read-only": [] }
    const exit = await reading(label_paths)
    if (Exit.isFailure(exit)) throw new Error(`they were refused: ${exit.cause}`)
    expect(exit.value.workers.label_paths).toEqual(label_paths)
  })

  test("criterion 8, failure: an empty label is refused", async () => {
    const paths = await refusedAt({ "": ["docs/"] })
    expect(paths).toHaveLength(1)
    expect(paths[0]).toStartWith("workers.label_paths")
  })

  test("criterion 8, failure: an empty glob is refused", async () => {
    const paths = await refusedAt({ docs: ["docs/", ""] })
    expect(paths).toHaveLength(1)
    expect(paths[0]).toStartWith("workers.label_paths")
  })
})
