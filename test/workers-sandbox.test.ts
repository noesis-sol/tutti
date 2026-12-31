// workers.sandbox: Claude Code's sandbox for the workers' commands, from the settings file's JSON to
// the options of the sessions (tutti-eumj). Each test names the ticket's criterion it checks.
import { describe, expect, test } from "bun:test"
import { realpathSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join, normalize } from "node:path"
import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk"
import { Exit } from "effect"
import {
  interviewBuiltins,
  interviewOptions,
  probeOptions,
  type WorkerCallbacks,
  workerOptions,
} from "../src/agent/options.ts"
import { decodeConfig } from "../src/project/configFile.ts"
import { Settings } from "../src/project/settings.ts"
import type { TicketId } from "../src/services/Beads.ts"
import { appConfig } from "../src/testing/AppConfig.ts"

const file = ".tutti/settings.json"

const callbacks: WorkerCallbacks = {
  canUseTool: async () => ({ behavior: "allow" }),
  onElicitation: async () => ({ action: "decline" }),
  hooks: {},
  stderr: () => {},
}

const server = { type: "sdk", name: "tutti", instance: {} } as McpSdkServerConfigWithInstance

const session = { _tag: "New", sessionId: "s" } as const

const decode = (workers: unknown) => decodeConfig(Settings, file, { workers })

/** The options of each kind of session in the project at /repo whose settings file has `workers`. */
const optionsWith = (workers: unknown) => {
  const exit = decode(workers)
  if (Exit.isFailure(exit)) throw new Error(`expected settings, got ${exit.cause}`)
  const config = appConfig({ settings: exit.value }, "/repo")
  return {
    worker: workerOptions({
      config,
      ticket: "tutti-abc.1" as TicketId,
      worktree: "/worktrees/tutti-abc.1",
      prompt: { text: "You work on TICKET_ID.", file: null },
      servers: { servers: [], note: null },
      skills: false,
      callbacks,
      session,
    }),
    probe: probeOptions({ config }),
    interview: interviewOptions({
      config,
      setup: {
        prompt: "Talk it through.",
        server,
        builtins: interviewBuiltins,
        allowed: [],
        headless: false,
        effort: null,
        tools: [],
      },
      chrome: false,
      callbacks,
      session,
    }),
  }
}

/** The sessions whose options have the sandbox when it is on. */
const sandboxed = ["worker", "probe"] as const

const sandboxOf = (kind: (typeof sandboxed)[number], sandbox: unknown) =>
  optionsWith({ sandbox })[kind].sandbox

/** Paths with ~/ taken from the home folder and no trailing slash, so either spelling is the same. */
const places = (paths: ReadonlyArray<string> | undefined): ReadonlyArray<string> =>
  (paths ?? []).map((path) =>
    normalize(path.startsWith("~/") ? join(homedir(), path.slice(2)) : path).replace(/\/$/, ""),
  )

const real = (path: string): string => {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

const problemsWith = (workers: unknown) => {
  const exit = decode(workers)
  if (Exit.isSuccess(exit)) throw new Error("expected the settings to be refused")
  const reason = exit.cause.reasons.find((reason) => reason._tag === "Fail")
  if (reason === undefined) throw new Error(`expected a typed failure, got ${exit.cause}`)
  return reason.error.problems.map(({ path, message }) => ({ path, message }))
}

describe("workers.sandbox off", () => {
  test.each([
    ["left out", {}],
    ["null", { sandbox: null }],
  ])("criterion 1: %s, no session has a sandbox option", (_, workers) => {
    const { worker, probe, interview } = optionsWith(workers)
    expect("sandbox" in worker).toBe(false)
    expect("sandbox" in probe).toBe(false)
    expect("sandbox" in interview).toBe(false)
  })
})

describe.each([...sandboxed])("workers.sandbox on, the %s's options", (kind) => {
  test("criterion 2: {} turns it on, with no unsandboxed retry and local ports allowed", () => {
    const sandbox = sandboxOf(kind, {})
    expect(sandbox?.enabled).toBe(true)
    expect(sandbox?.allowUnsandboxedCommands).toBe(false)
    expect(sandbox?.network?.allowLocalBinding).toBe(true)
  })

  test("criterion 3: the main checkout's .beads may be written, but not its hooks", () => {
    const filesystem = sandboxOf(kind, {})?.filesystem
    expect(places(filesystem?.allowWrite)).toContain("/repo/.beads")
    expect(places(filesystem?.denyWrite)).toContain("/repo/.beads/hooks")
  })

  test("criterion 3: bd's lock file beside .beads may be written", () => {
    const filesystem = sandboxOf(kind, {})?.filesystem
    expect(places(filesystem?.allowWrite)).toContain("/repo/.beads.gate.lock")
  })

  test("criterion 3: the system's temporary folder may be written", () => {
    const allowed = places(sandboxOf(kind, {})?.filesystem?.allowWrite).map(real)
    expect(allowed).toContain(real(tmpdir()))
  })

  test("criterion 4: the folders of keys and cloud logins may not be read", () => {
    const denied = places(sandboxOf(kind, {})?.filesystem?.denyRead)
    for (const folder of [".ssh", ".aws", ".config/gcloud", ".azure", ".gnupg"]) {
      expect(denied).toContain(join(homedir(), folder))
    }
  })

  test("criterion 5: an absolute path or one from ~/ is added as written", () => {
    const sandbox = sandboxOf(kind, { allow_write: ["/opt/cache", "~/.bun/install"] })
    const allowed = sandbox?.filesystem?.allowWrite ?? []
    expect(allowed).toContain("/opt/cache")
    expect(allowed).toContain("~/.bun/install")
  })

  test("criterion 5: any other path is taken from the main checkout's top", () => {
    const sandbox = sandboxOf(kind, { allow_write: [".cache", "build/out", "~cache"] })
    const allowed = sandbox?.filesystem?.allowWrite ?? []
    expect(allowed).toContain("/repo/.cache")
    expect(allowed).toContain("/repo/build/out")
    // It starts with ~, not with ~/.
    expect(allowed).toContain("/repo/~cache")
    for (const written of [".cache", "build/out", "~cache"]) expect(allowed).not.toContain(written)
  })

  test("criterion 5: allow_write's paths are beside criterion 3's, not in their place", () => {
    const filesystem = sandboxOf(kind, { allow_write: [".cache"] })?.filesystem
    const allowed = places(filesystem?.allowWrite)
    expect(allowed).toContain("/repo/.cache")
    expect(allowed).toContain("/repo/.beads")
    expect(allowed.map(real)).toContain(real(tmpdir()))
    expect(places(filesystem?.denyWrite)).toContain("/repo/.beads/hooks")
  })

  test("criterion 6: allowed_domains and excluded_commands are passed as written", () => {
    const sandbox = sandboxOf(kind, {
      allowed_domains: ["registry.npmjs.org", "*.example.com"],
      excluded_commands: ["docker *", "gh pr view"],
    })
    expect(sandbox?.network?.allowedDomains).toEqual(["registry.npmjs.org", "*.example.com"])
    expect(sandbox?.excludedCommands).toEqual(["docker *", "gh pr view"])
    // Criterion 2's stay as they are beside them.
    expect(sandbox?.enabled).toBe(true)
    expect(sandbox?.network?.allowLocalBinding).toBe(true)
  })
})

describe("workers.sandbox on, the interview's options", () => {
  test("have none: its built-in tools run no command", () => {
    expect(interviewBuiltins).not.toContain("Bash")
    expect("sandbox" in optionsWith({ sandbox: {} }).interview).toBe(false)
  })
})

describe("workers.sandbox refused as the settings are read", () => {
  test("criterion 5, failure: an empty string in allow_write", () => {
    const problems = problemsWith({ sandbox: { allow_write: [".cache", ""] } })
    expect(problems).toHaveLength(1)
    expect(problems[0]?.path).toStartWith("workers.sandbox.allow_write")
  })

  test("criterion 6, failure: an unknown key", () => {
    expect(problemsWith({ sandbox: { allow_read: ["/opt"] } })).toEqual([
      { path: "workers.sandbox.allow_read", message: `unknown key "allow_read"` },
    ])
  })
})
