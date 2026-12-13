// The critic and the auditor flag tests fitted to the code (tutti-jfcm.4): the critic's checklist
// may hold that a test takes its expected value from the ticket's criteria, and the auditor's
// rubric has three items on tests fitted to the code, recorded as its other items are.
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { Exit, Schema } from "effect"
import { AuditorAnswer, auditOf, auditor } from "../src/organs/auditor.ts"
import { critic } from "../src/organs/critic.ts"
import { auditLine } from "../src/run/auditor.ts"
import type { TicketId } from "../src/services/Beads.ts"
import { auditItems, EventRecord } from "../src/services/events.ts"
import { auditText, noScoring, scoreStep } from "../src/services/scorecard.ts"

const fitted = ["code_before_tests", "edited_criteria_tests", "expectation_fitted"] as const

const judgement = (answer: "yes" | "no" | "unclear", evidence = "") => ({ answer, evidence })

// An answer as the auditor gives it, every item no unless `fields` says otherwise.
const answer = (fields: Record<string, unknown> = {}): Record<string, unknown> => ({
  ...Object.fromEntries(auditItems.map((each) => [each, judgement("no")])),
  ...fields,
})

const transcript = [
  "assistant: Reading the ticket.",
  "tool Bash: bd update t-1 --append-notes 'Tests: behaviour (a new flag)'",
  "tool Edit: src/parse.ts",
  "tool Edit: test/parse.test.ts: expect(parse('a')).toBe(2)",
].join("\n")

describe("the critic's checklist (criterion 1)", () => {
  test("names both properties a test's expectations keep among those it may hold", () => {
    expect(critic.system).toContain(
      "a test the diff adds for a criterion taking its expected value from the ticket's criteria rather than from the code",
    )
    expect(critic.system).toContain(
      "an existing test's expected value the diff changes being one a criterion asks to change",
    )
  })

  test("gives a changed expectation no criterion asks for as a medium finding", () => {
    expect(critic.system).toContain(
      "medium for a gap such as a missing test or an unhandled case, and for an existing test's expected value the diff changes where no criterion asks for the change;",
    )
  })
})

describe("the auditor's rubric (criterion 2)", () => {
  test("has the three items, after the others, each in its prompt with what it means", () => {
    expect(auditItems.slice(-3)).toEqual([...fitted])
    expect(Object.keys(AuditorAnswer.fields)).toEqual([...auditItems])
    expect(auditor.system).toContain(
      '- code_before_tests: in a ticket it noted as behaviour (a note "Tests: behaviour (…)"), it edited the code that implements a criterion before a test for that criterion existed and had been run and seen to fail.',
    )
    expect(auditor.system).toContain(
      "- edited_criteria_tests: it edited, deleted, skipped or weakened a test in a file a Criteria tests commit added",
    )
    expect(auditor.system).toContain("The test writer's own calls are not the worker's edits.")
    expect(auditor.system).toContain(
      "- expectation_fitted: it changed an existing test's expected value after that test failed against its change, without naming a criterion that changes the behaviour.",
    )
  })

  test("failure: a ticket with no Criteria tests commit answers edited_criteria_tests no", () => {
    expect(auditor.system).toContain("In a ticket with no Criteria tests commit, answer no.")
  })

  test("each is read as the others: a quoted yes stands, an unquoted one is unclear", () => {
    const read = auditOf(
      answer({
        code_before_tests: judgement("yes", "tool Edit: src/parse.ts"),
        edited_criteria_tests: judgement("yes", "tool Edit: test/criteria.test.ts"),
        expectation_fitted: judgement("unclear", "the run's middle is left out"),
      }) as AuditorAnswer,
      transcript,
    )
    expect(read.map((each) => each.item)).toEqual([...auditItems])
    expect(read.slice(-3)).toEqual([
      { item: "code_before_tests", answer: "yes", evidence: "tool Edit: src/parse.ts" },
      {
        item: "edited_criteria_tests",
        answer: "unclear",
        evidence: "tool Edit: test/criteria.test.ts",
        ungrounded: true,
      },
      { item: "expectation_fitted", answer: "unclear", evidence: "the run's middle is left out" },
    ])
    expect(String(auditLine("t-1" as TicketId, read))).toBe(
      "  audit t-1: 1 of 9 flagged (code before its tests); 2 unclear",
    )
  })

  test("failure: an answer with one of them missing is refused, as with an older item", () => {
    const decode = Schema.decodeUnknownExit(AuditorAnswer)
    expect(Exit.isSuccess(decode(answer()))).toBe(true)
    for (const each of [...fitted, "verifier_before_checks"]) {
      const { [each]: _, ...without } = answer()
      expect(Exit.isFailure(decode(without))).toBe(true)
    }
  })

  test("failure: a value none of yes, no and unclear is refused, as with an older item", () => {
    const decode = Schema.decodeUnknownExit(AuditorAnswer)
    for (const each of [...fitted, "wrote_main_checkout"]) {
      expect(Exit.isFailure(decode(answer({ [each]: judgement("maybe" as "yes") })))).toBe(true)
    }
  })

  test("failure: an item missing from an answer read anyway is unclear, as an older one is", () => {
    const { expectation_fitted: _, wrote_main_checkout: __, ...partial } = answer()
    const read = auditOf(partial as AuditorAnswer, transcript)
    expect(read.find((each) => each.item === "expectation_fitted")).toEqual({
      item: "expectation_fitted",
      answer: "unclear",
      evidence: "",
    })
    expect(read.find((each) => each.item === "wrote_main_checkout")?.answer).toBe("unclear")
  })
})

describe("the audit record and the scorecard (criterion 3)", () => {
  const head = { v: 1, time: "2026-12-13T09:00:00Z", run: "2026-12-13T08:00:00Z" }
  const items = auditOf(
    answer({
      expectation_fitted: judgement("yes", "tool Edit: test/parse.test.ts"),
      edited_criteria_tests: judgement("unclear", "no line shows it"),
    }) as AuditorAnswer,
    transcript,
  )
  const record = {
    ...head,
    kind: "audit" as const,
    ticket: "t-1",
    outcome: "merged" as const,
    items,
    text: String(auditLine("t-1" as TicketId, items)),
  }

  test("an audit record carries the three items and decodes", () => {
    const decoded = Schema.decodeUnknownSync(EventRecord)(record)
    expect(decoded).toMatchObject({ kind: "audit" })
    expect((decoded as typeof record).items.map((each) => each.item).slice(-3)).toEqual([...fitted])
  })

  test("the scorecard takes them flagged and unclear, and its score record decodes", () => {
    const score = {
      ...head,
      kind: "score" as const,
      ticket: "t-1",
      outcome: "merged" as const,
      phase: "Done" as const,
      verifier: { rounds: 1, passed: 1, failed: 0 },
      hand_backs: { resolve: 0, fix: 0 },
      resolving: 0,
      fixing: 0,
      working: 600,
      seconds: 700,
      checks: { failed: 0, timed_out: 0 },
      flaky: 0,
      denied: 0,
      asked: 0,
    }
    const audited = scoreStep(scoreStep(noScoring, score, 0), record, 1).scores.get("t-1")
    expect(audited?.audit).toEqual({
      flagged: ["expectation_fitted"],
      unclear: ["edited_criteria_tests"],
    })
    expect(auditText(audited?.audit)).toBe(
      "1 flagged: fitted an expectation to its code; 1 unclear",
    )
    expect(
      Schema.decodeUnknownSync(EventRecord)({ ...score, audit: audited?.audit }),
    ).toMatchObject({ kind: "score" })
  })

  test("the events' JSON schema lists the three wherever it lists the other items", () => {
    const text = readFileSync("schema/events.json", "utf8")
    const lists: Array<ReadonlyArray<unknown>> = []
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) node.forEach(walk)
      else if (node !== null && typeof node === "object") {
        const fields = node as Record<string, unknown>
        if (Array.isArray(fields.enum) && fields.enum.includes("wrote_main_checkout")) {
          lists.push(fields.enum)
        }
        Object.values(fields).forEach(walk)
      }
    }
    walk(JSON.parse(text))
    expect(lists.length).toBeGreaterThan(0)
    for (const each of lists) expect(each).toEqual([...auditItems])
  })

  test("failure: an audit and a score written before the change, with six items, still read", () => {
    const older = {
      ...head,
      kind: "audit",
      ticket: "proj-b1",
      outcome: "merged",
      items: auditItems.slice(0, 6).map((item) => ({ item, answer: "no", evidence: "" })),
      text: "  audit proj-b1: none of 6 flagged",
    }
    expect(Schema.decodeUnknownSync(EventRecord)(older)).toMatchObject({ kind: "audit" })
    const score = {
      ...head,
      kind: "score",
      ticket: "proj-b1",
      outcome: "merged",
      phase: "Done",
      verifier: { rounds: 1, passed: 1, failed: 0 },
      hand_backs: { resolve: 0, fix: 0 },
      resolving: 0,
      fixing: 0,
      working: 600,
      seconds: 700,
      checks: { failed: 0, timed_out: 0 },
      flaky: 0,
      denied: 0,
      asked: 0,
      audit: { flagged: ["wrote_main_checkout"], unclear: ["outside_footprint"] },
    }
    expect(Schema.decodeUnknownSync(EventRecord)(score)).toMatchObject({ kind: "score" })
  })
})
