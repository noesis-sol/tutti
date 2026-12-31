// A worker's edit limit goes by the labels its ticket had when it was started (tutti-6gj5): the
// session the run starts carries them, and so does each resume of it, in the same run or a later
// one, whatever the ticket's labels are by then. What the labels limit: test/edit-limit.test.ts.

import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Fiber } from "effect"
import { overnightWhy } from "../src/run/overnightAside.ts"
import { run } from "../src/run/run.ts"
import { labelsKey } from "../src/run/sessions.ts"
import type { TicketId } from "../src/services/Beads.ts"
import { Git } from "../src/services/Git.ts"
import { type State, Store, type TicketRecord } from "../src/services/Store.ts"
import {
  canUseTool,
  gone,
  type SessionScript,
  sleep,
  run as step,
  turn,
} from "../src/testing/AgentHost.ts"
import { waitForTest } from "../src/testing/Attention.ts"
import {
  advance,
  backlog,
  expectExitCode,
  expectPhases,
  type Ran,
  type Scripts,
  type Setup,
  scenario,
  type World,
} from "./harness.ts"

const id = "t-1" as TicketId

const orDie = <A, E>(effect: Effect.Effect<A, E>) => Effect.asVoid(Effect.orDie(effect))

/** A session whose worker claims t-1, does `first`, and is gone without finishing its turn. */
const claimsAndGoes = (world: World, first: SessionScript = []): SessionScript => [
  ...turn([step(orDie(world.beads.update(id, { claim: true }))), ...first]).slice(0, -2),
  gone("exit 1"),
]

/** A session whose worker claims t-1, commits to its worktree where it has one, and closes it. */
const finishes = (world: World, worktree?: string): SessionScript =>
  turn([
    step(orDie(world.beads.update(id, { claim: true }))),
    ...(worktree === undefined
      ? []
      : [step(orDie(world.repository.commit(worktree, `Change (${id})`, { "t-1.txt": "x\n" })))]),
    step(orDie(world.beads.close(id, "done"))),
  ])

/** The folders a test's runs share: the main checkout and the worktrees'. */
const folders = () => {
  const make = (name: string) =>
    realpathSync(mkdtempSync(join(tmpdir(), `tutti-edit-limit-${name}-`)))
  return { repo: make("repo"), root: make("worktrees") }
}

interface Plan {
  /** The labels t-1 has in Beads as the run starts. */
  readonly labels: ReadonlyArray<string>
  readonly scripts: (world: World) => Scripts
  /** state.json's record of t-1 as an earlier run left it. */
  readonly saved?: TicketRecord
  /** Whether t-1's worktree and branch are there already: true when left out. */
  readonly worktree?: boolean
  readonly setup?: Setup
}

/** A whole run on t-1, and state.json as it left it. */
const running = async ({ repo, root }: ReturnType<typeof folders>, plan: Plan) => {
  let state: State | undefined
  const ran = await scenario(
    {
      ...plan.setup,
      config: { repo, ...plan.setup?.config },
      backlog: backlog().ticket(id, { labels: plan.labels }).seeds,
      git: { dir: repo },
      worktrees: { root },
      state: { version: 1, tickets: plan.saved === undefined ? {} : { [id]: plan.saved } },
      scripts: plan.scripts,
    },
    Effect.gen(function* () {
      if (plan.worktree !== false) {
        mkdirSync(join(root, id), { recursive: true })
        const git = yield* Git
        yield* git.addWorktree(repo, join(root, id), { branch: `tutti/${id}`, base: "main" })
      }
      const fiber = yield* Effect.forkChild(
        Effect.scoped(run({ version: "0.1.0-test", base: "main" })),
      )
      for (let i = 0; i < 15; i++) {
        yield* advance("1 minute")
        yield* Effect.promise(() => Bun.sleep(3))
      }
      const outcome = yield* Fiber.join(fiber)
      state = yield* (yield* Store).state
      return outcome
    }),
  )
  return { ran, record: state?.tickets[id] }
}

/** t-1's sessions as they were started and resumed, each with the labels it was given. */
const sessionsOf = (ran: Ran<unknown>) =>
  ran.sent.flatMap((sent) =>
    sent._tag === "Started" || sent._tag === "Resumed"
      ? [[sent._tag, sent.session.labels ?? []] as const]
      : [],
  )

describe("the labels a worker's session is given", () => {
  test("criterion 7: resumed in the same run, those its ticket had as it was started", async () => {
    const at = folders()
    const { ran } = await running(at, {
      labels: ["docs", "solo"],
      scripts: (world) => ({
        [id]: [
          claimsAndGoes(world, [
            step(orDie(world.beads.removeLabel(id, "docs"))),
            step(orDie(world.beads.addLabel(id, "web"))),
          ]),
          finishes(world, join(at.root, id)),
        ],
      }),
    })
    expectExitCode(ran, 0)
    expectPhases(ran, { [id]: "Done" })
    // The ticket was labelled anew before its worker was resumed.
    expect(ran.issues.find((issue) => issue.id === id)?.labels).toEqual(["solo", "web"])
    expect(sessionsOf(ran)).toEqual([
      ["Started", ["docs", "solo"]],
      ["Resumed", ["docs", "solo"]],
    ])
  }, 30_000)

  test("criterion 7: resumed in a later run, those its ticket had as it was started", async () => {
    const at = folders()
    // An overnight run sets t-1 aside, blocked on a permission request, its session kept.
    const first = await running(at, {
      labels: ["docs"],
      scripts: () => ({
        [id]: [turn([canUseTool("Bash", { command: "rm -rf build" }), sleep("2 hours")])],
      }),
      setup: { config: { overnight: true }, policy: waitForTest },
    })
    expect(sessionsOf(first.ran)).toEqual([["Started", ["docs"]]])
    expect(first.record).toMatchObject({
      suspended: overnightWhy("BLOCKED"),
      metadata: { [labelsKey]: ["docs"] },
    })
    // A later one, the ticket open again with other labels.
    const later = await running(at, {
      labels: ["web"],
      saved: first.record as TicketRecord,
      scripts: (world) => ({ [id]: [finishes(world, join(at.root, id))] }),
    })
    expectPhases(later.ran, { [id]: "Done" })
    expect(sessionsOf(later.ran)).toEqual([["Resumed", ["docs"]]])
  }, 30_000)

  test("criterion 7: started with none, resumed with none though labelled since", async () => {
    const at = folders()
    const { ran } = await running(at, {
      labels: [],
      scripts: (world) => ({
        [id]: [
          claimsAndGoes(world, [step(orDie(world.beads.addLabel(id, "docs")))]),
          finishes(world, join(at.root, id)),
        ],
      }),
    })
    expectPhases(ran, { [id]: "Done" })
    expect(sessionsOf(ran)).toEqual([
      ["Started", []],
      ["Resumed", []],
    ])
  }, 30_000)

  for (const labels of [["web"], []]) {
    test(`criterion 7: started anew labelled [${labels}], not an earlier start's labels`, async () => {
      const at = folders()
      // The earlier session's worktree and branch are gone, so t-1 starts in a new session.
      const { ran } = await running(at, {
        labels,
        worktree: false,
        saved: {
          session: "session-earlier",
          worktree: join(at.root, id),
          branch: `tutti/${id}`,
          suspended: overnightWhy("BLOCKED"),
          phase: "Deferred",
          resumes: 0,
          metadata: { [labelsKey]: ["docs"] },
        },
        scripts: (world) => ({ [id]: [claimsAndGoes(world), finishes(world)] }),
      })
      expect(sessionsOf(ran)).toEqual([
        ["Started", labels],
        ["Resumed", labels],
      ])
    }, 30_000)
  }
})
