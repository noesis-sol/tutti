// The test writer's Agent call (src/agent/hooks.ts, AgentHost.ts): the foreground hook puts it in
// the foreground as it does the verifier's, and its hooks show it as a test_writer record, began at
// its PreToolUse and ended at its PostToolUse or PostToolUseFailure, with the outcome its answer
// starts with. It starts no early check and counts as no verifier round.
import { describe, expect, test } from "bun:test"
import { mkdtempSync, realpathSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { HookInput } from "@anthropic-ai/claude-agent-sdk"
import { Effect, Fiber, Layer, Stream } from "effect"
import fc from "fast-check"
import { schemaText } from "../scripts/gen-schemas.ts"
import { makeWorkers } from "../src/agent/AgentHost.ts"
import {
  foregroundAgent,
  outcomeOf,
  TestWriterEvent,
  testWriterAgent,
  testWriterEvent,
  verifierEvent,
} from "../src/agent/hooks.ts"
import { WorkerEvent } from "../src/agent/WorkerState.ts"
import { run } from "../src/run/run.ts"
import type { TicketId } from "../src/services/Beads.ts"
import type { EventRecord } from "../src/services/events.ts"
import { Git } from "../src/services/Git.ts"
import { bash, emit, hook, type Step, run as step, turn } from "../src/testing/AgentHost.ts"
import { layer as attentionLayer, waitForTest } from "../src/testing/Attention.ts"
import { Captured, layer as eventsLayer } from "../src/testing/EventStream.ts"
import { layer as logLayer } from "../src/testing/Log.ts"
import { layer as transcriptsLayer } from "../src/testing/Transcripts.ts"
import { backlog, expectExitCode, expectPhases, scenario, type World } from "./harness.ts"

const testWriterCall = {
  description: "Write the criteria's tests",
  prompt: "Write tests for tutti-abc.1's acceptance criteria",
  subagent_type: testWriterAgent,
}

/** A hook input of `event` for an Agent call `call` with `input`, its answer `answer`. */
const agentHook = (event: string, call: string, input: unknown, answer?: unknown): HookInput =>
  ({
    hook_event_name: event,
    session_id: "s-1",
    transcript_path: "/t",
    cwd: "/w",
    tool_name: "Agent",
    tool_input: input,
    tool_use_id: call,
    ...(event === "PostToolUse" ? { tool_response: answer ?? { content: [] } } : {}),
    ...(event === "PostToolUseFailure" ? { error: "interrupted" } : {}),
  }) as HookInput

/** The SDK's AgentOutput with `text` as its answer. */
const answered = (text: string) => ({ status: "completed", content: [{ type: "text", text }] })

describe("the foreground hook", () => {
  test("gives the test writer's Agent call run_in_background: false, whatever it asked", () => {
    for (const asked of [{}, { run_in_background: true }, { run_in_background: false }]) {
      expect(
        foregroundAgent(agentHook("PreToolUse", "toolu_1", { ...testWriterCall, ...asked })),
      ).toEqual({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          updatedInput: { ...testWriterCall, run_in_background: false },
        },
      })
    }
  })

  test("leaves a call to another subagent as it is, and a name only like the test writer's", () => {
    for (const subagent of ["Explore", "Test-Writer", "test-writer ", "test_writer", "tests"]) {
      expect(
        foregroundAgent(
          agentHook("PreToolUse", "toolu_1", { ...testWriterCall, subagent_type: subagent }),
        ),
      ).toEqual({})
    }
  })
})

describe("a test writer's call, as its hooks show it", () => {
  test("begins at its PreToolUse", () => {
    expect(testWriterEvent(agentHook("PreToolUse", "toolu_1", testWriterCall))).toEqual(
      TestWriterEvent.Began({ call: "toolu_1" }),
    )
  })

  test("ends at its PostToolUse with the outcome its answer starts with", () => {
    const outcome = (text: string) =>
      testWriterEvent(agentHook("PostToolUse", "toolu_1", testWriterCall, answered(text)))
    expect(outcome("TESTS: 4 tests in test/foo.test.ts, failing")).toEqual(
      TestWriterEvent.Ended({ call: "toolu_1", outcome: "tests" }),
    )
    expect(outcome("**NO TESTS** — the criteria name no behaviour")).toEqual(
      TestWriterEvent.Ended({ call: "toolu_1", outcome: "no_tests" }),
    )
    expect(outcome("## STANDS\n\nThe disputed test holds.")).toEqual(
      TestWriterEvent.Ended({ call: "toolu_1", outcome: "stands" }),
    )
  })

  test("ends with no outcome where its answer starts with none, or the call failed", () => {
    for (const text of ["TESTSUITE written", "Wrote TESTS", "", "NOTESTS", "STANDSTILL", "tests"]) {
      expect(
        testWriterEvent(agentHook("PostToolUse", "toolu_1", testWriterCall, answered(text))),
      ).toEqual(TestWriterEvent.Ended({ call: "toolu_1" }))
    }
    expect(testWriterEvent(agentHook("PostToolUseFailure", "toolu_1", testWriterCall))).toEqual(
      TestWriterEvent.Ended({ call: "toolu_1" }),
    )
  })

  test("reads the answer as text or as the SDK's AgentOutput", () => {
    expect(outcomeOf("TESTS")).toBe("tests")
    expect(outcomeOf({ content: [{ type: "text", text: "> NO\tTESTS: nothing to test" }] })).toBe(
      "no_tests",
    )
    expect(outcomeOf({ content: "TESTS" })).toBeUndefined()
    expect(outcomeOf(null)).toBeUndefined()
  })

  test("a word that only begins with one of them is none of them", () => {
    const keyword = fc.constantFrom("TESTS", "NO TESTS", "STANDS")
    const rest = fc.stringMatching(/^[A-Za-z0-9_][A-Za-z0-9_ ]*$/)
    fc.assert(
      fc.property(keyword, rest, (word, more) => {
        expect(outcomeOf(`${word}${more}`)).toBeUndefined()
      }),
    )
  })

  test("is no verifier round, and the verifier's call is no test writer's", () => {
    for (const event of ["PreToolUse", "PostToolUse", "PostToolUseFailure"]) {
      expect(verifierEvent(agentHook(event, "toolu_1", testWriterCall))).toBeUndefined()
      const verifierCall = { ...testWriterCall, subagent_type: "verifier" }
      expect(testWriterEvent(agentHook(event, "toolu_1", verifierCall))).toBeUndefined()
    }
  })

  test("any input gives a call only for the test writer, and never throws", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("PreToolUse", "PostToolUse", "PostToolUseFailure", "SubagentStart"),
        fc.constantFrom("Agent", "Bash"),
        fc.oneof(
          fc.jsonValue(),
          fc.record({
            subagent_type: fc.oneof(fc.constant(testWriterAgent), fc.string()),
          }),
        ),
        fc.jsonValue(),
        (event, tool, toolInput, answer) => {
          const input = { ...agentHook(event, "toolu_1", toolInput, answer), tool_name: tool }
          const found = testWriterEvent(input as HookInput)
          const writer =
            event !== "SubagentStart" &&
            tool === "Agent" &&
            typeof toolInput === "object" &&
            toolInput !== null &&
            !Array.isArray(toolInput) &&
            (toolInput as { subagent_type?: unknown }).subagent_type === testWriterAgent
          expect(found !== undefined).toBe(writer)
        },
      ),
    )
  })
})

const t1 = "t-1" as TicketId

/** Lets the fibers forked run as far as they go. */
const settle = Effect.gen(function* () {
  for (let turns = 0; turns < 200; turns++) yield* Effect.yieldNow
})

describe("the host", () => {
  test("records each call's begin and end once, and gives the early check no call", async () => {
    const fold = (event: string, call: string, answer?: unknown) =>
      WorkerEvent.Hook({ session: "s-1", input: agentHook(event, call, testWriterCall, answer) })
    const calls: Array<unknown> = []
    const { records, rounds } = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const workers = yield* makeWorkers()
          yield* Effect.forkChild(
            Stream.runForEach(workers.verifierCalls, (call) => Effect.sync(() => calls.push(call))),
          )
          yield* settle
          const entry = yield* workers.open(t1, { session: "s-1", resumed: false })
          yield* workers.fold(entry, fold("PreToolUse", "toolu_1"))
          // The same call again begins nothing; an end of a call never begun ends nothing.
          yield* workers.fold(entry, fold("PreToolUse", "toolu_1"))
          yield* workers.fold(entry, fold("PostToolUse", "toolu_9", answered("TESTS")))
          yield* workers.fold(entry, fold("PostToolUse", "toolu_1", answered("TESTS: 3 tests")))
          yield* workers.fold(entry, fold("PostToolUse", "toolu_1", answered("TESTS: 3 tests")))
          yield* workers.fold(entry, fold("PreToolUse", "toolu_2"))
          yield* workers.fold(entry, fold("PostToolUseFailure", "toolu_2"))
          yield* settle
          return {
            records: yield* (yield* Captured).records,
            rounds: yield* workers.verifierRounds(t1),
          }
        }),
      ).pipe(
        Effect.provide(Layer.mergeAll(attentionLayer(waitForTest), transcriptsLayer())),
        Effect.provide(Layer.mergeAll(logLayer(), eventsLayer())),
      ),
    )
    expect(
      records.map(({ v: _, time: __, run: ___, ...rest }) => rest as Partial<EventRecord>),
    ).toEqual([
      { kind: "test_writer", ticket: t1, detail: "began" },
      { kind: "test_writer", ticket: t1, detail: "ended", outcome: "tests" },
      { kind: "test_writer", ticket: t1, detail: "began" },
      { kind: "test_writer", ticket: t1, detail: "ended" },
    ])
    expect(calls).toEqual([])
    expect(rounds.rounds).toEqual([])
  })
})

interface JsonSchema {
  readonly properties?: Record<string, JsonSchema>
  readonly anyOf?: ReadonlyArray<JsonSchema>
  readonly required?: ReadonlyArray<string>
  readonly enum?: ReadonlyArray<unknown>
  readonly type?: string
  readonly additionalProperties?: boolean
}

/** schema/events.json's record of the test_writer kind. */
const testWriterSchema = (): JsonSchema => {
  const records = (JSON.parse(schemaText("events.json")) as JsonSchema).anyOf ?? []
  const found = records.find((record) => record.properties?.kind?.enum?.[0] === "test_writer")
  if (found === undefined) throw new Error("schema/events.json has no test_writer record")
  return found
}

/** Whether `record` fits `schema` in the ways a test_writer record's schema says. */
const fits = (schema: JsonSchema, record: Record<string, unknown>): boolean =>
  (schema.required ?? []).every((key) => key in record) &&
  Object.entries(record).every(([key, value]) => {
    const field = schema.properties?.[key]
    if (field === undefined) return schema.additionalProperties !== false
    return field.enum === undefined || field.enum.includes(value)
  })

describe("the test_writer record's schema", () => {
  test("lists its fields: ticket, detail began or ended, and outcome", () => {
    const schema = testWriterSchema()
    expect(schema.required).toEqual(expect.arrayContaining(["ticket", "detail"]))
    expect(schema.required).not.toContain("outcome")
    expect(schema.properties?.detail?.enum).toEqual(["began", "ended"])
    expect(schema.properties?.outcome?.enum).toEqual(["tests", "no_tests", "stands"])
  })
})

const folder = (name: string) =>
  realpathSync(mkdtempSync(join(tmpdir(), `tutti-test-writer-${name}-`)))

const orDie = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<void> =>
  Effect.asVoid(Effect.orDie(effect))

let calls = 0

/** A call to `subagent` that answers `answer`: its hooks, its tool_use and its tool_result. */
const agentCall = (subagent: string, answer: string): ReadonlyArray<Step> => {
  const id = `toolu_w${++calls}`
  const input = { description: "Go", prompt: `Over to you, ${subagent}`, subagent_type: subagent }
  return [
    hook({ hook_event_name: "PreToolUse", tool_name: "Agent", tool_input: input, tool_use_id: id }),
    emit({
      type: "assistant",
      message: { role: "assistant", content: [{ type: "tool_use", id, name: "Agent", input }] },
      parent_tool_use_id: null,
    }),
    emit({
      type: "user",
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "" }] },
      parent_tool_use_id: null,
    }),
    hook({
      hook_event_name: "PostToolUse",
      tool_name: "Agent",
      tool_input: input,
      tool_use_id: id,
      tool_response: answered(answer),
    }),
  ]
}

/** A pause in real time, for the run's fibers to catch up with the worker. */
const pause = Effect.promise(() => Bun.sleep(200))

/**
 * A whole run of t-1, whose worker claims it, commits, makes `calls` and closes it; the run's
 * records.
 */
const wholeRun = async (calls: ReadonlyArray<ReadonlyArray<Step>>) => {
  const repo = folder("repo")
  const root = folder("worktrees")
  const ran = await scenario(
    {
      config: { repo },
      backlog: backlog().ticket("t-1").seeds,
      git: { dir: repo },
      worktrees: { root },
      scripts: (world: World) => ({
        "t-1": [
          turn([
            ...bash("bd update t-1 --claim", orDie(world.beads.update(t1, { claim: true }))),
            ...bash(
              'git commit -m "Change (t-1)"',
              orDie(world.repository.commit(join(root, t1), "Change (t-1)", { "t.txt": "x\n" })),
            ),
            // The run saves the session, and each call and what it starts runs its course, before
            // the next step: an early check's reads of the repository take real time.
            step(pause),
            ...calls.flatMap((call) => [...call, step(pause)]),
            ...bash("bd close t-1", orDie(world.beads.close(t1, "done"))),
          ]),
        ],
      }),
    },
    Effect.gen(function* () {
      const git = yield* Git
      yield* git.addWorktree(repo, join(root, t1), { branch: "tutti/t-1", base: "main" })
      const fiber = yield* Effect.forkChild(run({ version: "0.1.0-test", base: "main" }))
      return yield* Fiber.join(fiber)
    }),
  )
  expectExitCode(ran, 0)
  expectPhases(ran, { "t-1": "Done" })
  return ran.events
}

/** The records of `kinds`, as their kind and detail. */
const shown = (records: ReadonlyArray<EventRecord>, kinds: ReadonlyArray<string>) =>
  records.flatMap((record) =>
    kinds.includes(record.kind) && "detail" in record ? [`${record.kind} ${record.detail}`] : [],
  )

/** The verifier rounds the ticket's last score counts. */
const roundsScored = (records: ReadonlyArray<EventRecord>) => {
  const score = records.findLast((record) => record.kind === "score")
  return score?.kind === "score" ? score.verifier.rounds : undefined
}

describe("a whole run", () => {
  test("a worker calls the test writer, then the verifier: their records in order, and it merges", async () => {
    const records = await wholeRun([
      agentCall(testWriterAgent, "TESTS: 2 tests in test/t.test.ts"),
      agentCall("verifier", "PASS"),
    ])
    expect(shown(records, ["test_writer", "verifier"])).toEqual([
      "test_writer began",
      "test_writer ended",
      "verifier began",
      "verifier ended",
    ])
    expect(
      records.find((record) => record.kind === "test_writer" && record.detail === "ended"),
    ).toMatchObject({ ticket: t1, outcome: "tests" })
    for (const record of records.filter((each) => each.kind === "test_writer")) {
      expect(fits(testWriterSchema(), record)).toBe(true)
    }
    // The verifier's call starts the early check, which the merge takes; one round is counted.
    expect(shown(records, ["early_check"])).toEqual([
      "early_check started",
      "early_check passed",
      "early_check hit",
    ])
    expect(roundsScored(records)).toBe(1)
  })

  test("the test writer's call alone starts no early check and counts as no verifier round", async () => {
    const records = await wholeRun([agentCall(testWriterAgent, "NO TESTS: nothing to test")])
    expect(shown(records, ["test_writer", "verifier"])).toEqual([
      "test_writer began",
      "test_writer ended",
    ])
    expect(shown(records, ["early_check"])).toEqual([])
    expect(roundsScored(records)).toBe(0)
  })
})
