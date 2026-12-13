// The planning prompt's rule on a ticket's acceptance criteria (§ 4.14, tutti-jfcm.3), in each of
// its renderings: a spec's breakdown headless or with the user, new or an update, and a feature's.
import { describe, expect, test } from "bun:test"
import { breakdownPrompt, featurePrompt } from "../src/run/breakdown.ts"

const renderings: ReadonlyArray<{
  readonly name: string
  readonly asks: boolean
  readonly prompt: string
}> = [
  { name: "headless", asks: false, prompt: breakdownPrompt({ refine: false, update: false }) },
  {
    name: "headless update",
    asks: false,
    prompt: breakdownPrompt({ refine: false, update: true }),
  },
  { name: "refined", asks: true, prompt: breakdownPrompt({ refine: true, update: false }) },
  { name: "refined update", asks: true, prompt: breakdownPrompt({ refine: true, update: true }) },
  { name: "feature", asks: true, prompt: featurePrompt },
]

/** The prompt's `## Acceptance criteria` section, up to the next heading. */
const section = (prompt: string): string => {
  const start = prompt.indexOf("## Acceptance criteria\n")
  if (start < 0) return ""
  const end = prompt.indexOf("\n## ", start + 1)
  return prompt.slice(start, end < 0 ? undefined : end)
}

describe("the planning prompt's acceptance criteria", () => {
  for (const { name, asks, prompt } of renderings) {
    describe(name, () => {
      const criteria = section(prompt)

      test("criterion 1: numbered, observable, with expected values and failure cases", () => {
        expect(criteria).not.toBe("")
        expect(criteria).toContain("- **Numbered**")
        expect(criteria).toContain("- **Observable** from outside the code that implements it")
        expect(criteria).toContain("- **With its expected values**")
        expect(criteria).toContain("- **With its failure cases**")
        expect(criteria).toContain("`Failure cases: none.`")
        expect(prompt).toContain("written as Acceptance criteria says")
        expect(criteria).not.toContain("{{")
      })

      test("criterion 2: a value the spec doesn't give is asked for, or named as a gap", () => {
        if (asks) {
          expect(criteria).toContain("ask the user for it")
          expect(criteria).not.toContain("`Gap:`")
        } else {
          expect(criteria).toContain("Write the\ncriterion without the value")
          expect(criteria).toContain("`Gap:`")
          expect(criteria).toContain("its worker asks the maintainer for it")
          expect(criteria).not.toContain("ask the user")
        }
      })

      test("criterion 3: no behaviour change says so, and criteria name no files", () => {
        expect(criteria).toContain("`No behaviour changes: the existing tests pass unchanged.`")
        expect(criteria).toContain("- **Behaviour, never files**")
      })

      test("criterion 4: tests stay part of the ticket whose code they test, in a new file", () => {
        expect(prompt).toContain("Tests are part of the ticket whose code they test")
        expect(prompt).toContain("tests in a new test file named after its part")
      })
    })
  }
})
