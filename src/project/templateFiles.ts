// The files init writes from tutti's templates (§ 8.3), which init (src/init/checks.ts), the
// templates' versions (./templateVersions.ts) and so the run read: the create-check-suite skill,
// the verifier and test-writer subagents, and the worker prompt's sections and line about them.
import { join } from "node:path"
import skillTemplate from "./templates/create-check-suite.md" with { type: "text" }

/** The skill's folder, from the project's top: Claude Code's project skills. */
export const skillDir = join(".claude", "skills", "create-check-suite")

/** The skill's one file. */
export const skillPath = join(skillDir, "SKILL.md")

/** The skill as tutti carries it. */
export const skillText: string = skillTemplate

/** The verifier subagent, from the project's top: committed, as a worktree has only that. */
export const verifierPath = join(".claude", "agents", "verifier.md")

/** The test-writer subagent, from the project's top: beside the verifier. */
export const testWriterPath = join(".claude", "agents", "test-writer.md")

/**
 * The worker prompt's section that has workers have the test writer write a ticket's criteria
 * tests: TICKET_ID filled in per ticket. It comes before the Verify section.
 */
export const testsSection = `
## Tests
- A behaviour ticket's criteria tests are written by the test-writer subagent (${testWriterPath}),
  not by you: it reads the ticket in a fresh context, so that a misreading of yours is not in both
  the tests and the code. Once the criteria are settled, and before you call it, commit the seam:
  the names its tests need that don't exist yet (a function, a flag, a line's text), with no
  behaviour: signatures, types, stubs that fail when called.
- Call it in the foreground with the ticket's ID, TICKET_ID, and nothing of your plan or reasoning,
  and wait for its answer. Change nothing while it runs: it shares your worktree and must not see
  the implementation. An answer that starts \`NO TESTS:\` sends you back to the criteria: settle
  them in the ticket, as under Criteria, and call it again.
- An answer that starts \`TESTS <commit>\` gives each criterion's tests:
  implement until its tests pass.
  Never edit, delete, skip or weaken a test a \`Criteria tests (TICKET_ID)\` commit added; add tests
  of your own in other files where you want more.
- A criteria test you believe wrong goes back to it: call it again with
  the criterion's number, the test's output and what the criterion says. It changes the test in a
  new \`Criteria tests (TICKET_ID)\` commit, or answers \`STANDS:\` and why.
  A second disagreement on the same test is a question to the maintainer, as under Close.
- When the seam changes once you have begun the implementation (a name renamed, a signature
  changed), commit the new seam and call it again, telling it the implementation has begun and to
  read signatures only.
`

/** The worker prompt's section that has workers run the verifier: TICKET_ID filled in per ticket. */
export const verifierSection = `
## Verify
- Before you close the ticket, once your checks pass after your last commit, have the verifier
  subagent (${verifierPath}) check your change: give it the ticket's ID, TICKET_ID, the
  commit at which your checks passed (\`git rev-parse HEAD\`), the commands you ran there, and the
  file their output is in where you kept one, so that it needn't run them again; nothing of your
  reasoning. Run it in the foreground and wait for its answer.
- Once it has answered, before anything else, check that your worktree is as you gave it, as it
  breaks your change in place to see its tests fail: that \`git status --porcelain\` prints nothing
  and \`git rev-parse HEAD\` is the commit you gave it.
  Where either differs, restore it with git: \`git checkout -- <file>\` for a file it changed,
  \`git reset --hard <that commit>\` where HEAD moved, and remove by its literal path a file it
  added.
- Fix each gap it reports that affects correctness or the ticket's requirements, commit, run your
  checks again, and ask it again with the new commit and commands. Run the slower suites again only
  where the fix touches what they cover; where you don't, give it too the commit at which they last
  passed. The rest is optional: note on the ticket any you leave.
- From the second round on, give it the earlier rounds' findings too: each round's verdict and the
  gaps it raised, as it gave them, still nothing of your reasoning, so that it weighs them rather
  than start blind. When it disagrees with an earlier round (a line that starts DISAGREES WITH
  ROUND), don't go round again to settle it: note both rounds' findings on the ticket and ask the
  maintainer which holds, as a question, as under Close.
- After three rounds that still end in FAIL, note its findings on the ticket. Close the ticket only
  when you judge them outside the ticket's requirements; otherwise defer it, as under Close. A fix
  you committed after the last round isn't lost: the run takes the ticket back once, for one more
  round on it.
`

/** The worker prompt's line before its bullets on running each suite on part of the project. */
export const suitesIntro = "  The suites, and how to run each on part of the project:\n"

/** Whether a worker prompt has workers have the test writer write their criteria tests. */
export const usesTestWriter = (prompt: string): boolean => prompt.includes(testWriterPath)

/** Whether a worker prompt has workers run the verifier. */
export const usesVerifier = (prompt: string): boolean => prompt.includes(verifierPath)
