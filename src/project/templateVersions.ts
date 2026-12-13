// The versions of tutti's templates (§ 8.3): init writes the
// worker prompt, the verifier, the test writer and the create-check-suite skill from tutti's templates, and from then
// on they are the project's, kept as they are. So that a project still hears of what tutti changes
// in its templates later, .tutti/settings.json records the version of each template its copy came
// from (`templates`), and the changes below say, section by section, what each later version
// changed. A run says under its START line which sections a project's copy lacks (templateNotes),
// init says it of the files it keeps, and `tutti init --update` rewrites those sections from the
// templates, keeping the rest of each file (src/init/update.ts, with src/init/templates.ts). It is
// below the run, which reads the notes without init's flow.
//
// A change to worker-prompt.md, testsSection, verifierSection, verifier.md, test-writer.md or
// create-check-suite.md is recorded
// here, as a new version of its template: the test that pins the templates
// (test/template-versions.test.ts) fails until it is.
import { join } from "node:path"
import { Effect, FileSystem, Option } from "effect"
import { joinAnd } from "../text/joinAnd.ts"
import { builtInWorkerPrompt, requiresRule } from "./prompt.ts"
import type { Settings } from "./settings.ts"
import {
  skillPath,
  skillText,
  testsSection,
  testWriterPath,
  usesTestWriter,
  usesVerifier,
  verifierPath,
  verifierSection,
} from "./templateFiles.ts"
import testWriterTemplate from "./templates/test-writer.md" with { type: "text" }
import verifierTemplate from "./templates/verifier.md" with { type: "text" }

/** One change to a template, made by one of its versions. */
export interface TemplateChange {
  /** The template's version that made it, counting from 1. */
  readonly version: number
  /** The heading of the section it changed (its "## " line's text), "" for the opening. */
  readonly section: string
  /** What changed, as the notice says it. */
  readonly what: string
  /**
   * Words only the changed text has, on one line of it: a project's copy that has them has the
   * change, though it records an older version (copied by hand) or none (written before versions
   * were recorded, or imported from orchestra). Where orchestra's template words the change as
   * tutti's does but for the name, the marker leaves the name out, so that a prompt imported from
   * orchestra with the change has it.
   */
  readonly marker: string
}

/** The heading of the worker prompt's section that runs the verifier. */
export const verifyHeading = "Verify"

/** The heading of the worker prompt's section that has the test writer write the criteria tests. */
export const testsHeading = "Tests"

/** The heading of the worker prompt's section on a ticket's criteria and its tests. */
export const criteriaHeading = "Criteria"

/** The changes to the worker prompt's template, worker-prompt.md with testsSection and verifierSection. */
export const promptChanges: ReadonlyArray<TemplateChange> = [
  {
    version: 1,
    section: "",
    what: "a removal Claude Code's safety check holds is refused outright in auto mode",
    marker: "in auto mode refuses it outright",
  },
  {
    version: 2,
    section: verifyHeading,
    what: "the worker gives the verifier the commit at which its checks passed and the commands it ran there, so that it needn't run them again",
    marker: "commit at which your checks passed",
  },
  {
    version: 2,
    section: verifyHeading,
    what: "a later round is given the earlier rounds' findings, and a disagreement between rounds goes to the maintainer rather than round again",
    marker: "earlier rounds' findings",
  },
  {
    version: 3,
    section: "",
    what: "a worker passes Bash no timeout of its own, as tutti raises Bash's default to the merge check's limit",
    marker: "Bash no timeout of your own",
  },
  {
    version: 4,
    section: "",
    what: "a worker checks its own change and leaves the whole suite to the merge check",
    marker: "Leave the whole suite to",
  },
  {
    version: 4,
    section: "Close",
    what: "a ticket closes once the worker's own checks pass",
    marker: "Close the ticket only when your checks pass",
  },
  {
    version: 4,
    section: verifyHeading,
    what: "the verifier runs once the worker's own checks pass",
    marker: "once your checks pass after your last commit",
  },
  {
    version: 5,
    section: "Working unattended",
    what: "no to-do checklist is asked for, which Beads' own guidance forbids",
    marker: "keep the ticket's notes current",
  },
  {
    version: 6,
    section: "",
    what: "what a ticket needs of the machine goes in the project's requires list, never installed by hand outside it",
    marker: requiresRule,
  },
  {
    version: 7,
    section: "Close",
    what: "a question gives its options and the recommended one in its metadata too",
    marker: `"recommended": <the recommended option's index, from 0>`,
  },
  {
    version: 7,
    section: "Close",
    what: "a question that asks the maintainer to act rather than choose is marked maintainer_only, never answered for them",
    marker: `"maintainer_only": true`,
  },
  {
    version: 8,
    section: "",
    what: "a check that runs the slower suites with the faster ones is run alone, not after the faster one",
    marker: "run it alone, not after the faster one",
  },
  {
    version: 9,
    section: "Close",
    what: "a decision only the maintainer can make about another ticket is a question blocking that ticket, never left in the final message",
    marker: "Your final message carries nothing for the maintainer",
  },
  {
    version: 10,
    section: verifyHeading,
    what: "a fix committed after the third round before deferring gets one more round from the run",
    marker: "the run takes the ticket back once",
  },
  {
    version: 11,
    section: "",
    what: "a worker leaves no dev server, watcher or other background command running as it ends its turn, as tutti stops them",
    marker: "Leave nothing running when you end your turn",
  },
  {
    version: 12,
    section: "Close",
    what: "a question is a stop of its own: the worker doesn't defer its ticket as well",
    marker: "A question is a stop of its own",
  },
  {
    version: 13,
    section: "",
    what: "a worker iterates with the faster checks and runs the slower suites once, after its last commit, and again only when a later change touches what they cover",
    marker: "Run the slower suites where they cover what you changed once",
  },
  {
    version: 13,
    section: verifyHeading,
    what: "after a fix the worker runs the slower suites again only where it touches what they cover, else gives the verifier the commit at which they last passed",
    marker: "give it too the commit at which they last",
  },
  {
    version: 14,
    section: criteriaHeading,
    what: "a worker classifies its ticket and notes the class on it before it changes any code",
    marker: "classify the ticket and note the class on it",
  },
  {
    version: 14,
    section: criteriaHeading,
    what: "a behaviour ticket's acceptance criteria are settled in it before any code changes, and a case none decides is a question or a note, never a guess",
    marker: "settle a behaviour ticket's acceptance criteria in the ticket",
  },
  {
    version: 14,
    section: criteriaHeading,
    what: "the names the tests need are committed first as a seam, and the tests are written from the criteria before the code and seen to fail first",
    marker: "as a seam with no behaviour",
  },
  {
    version: 14,
    section: criteriaHeading,
    what: "an existing expectation changes only where a criterion says the behaviour changes, a refactor changes none, and code a refactor moves without a test is pinned first",
    marker: "A refactor changes no expectation",
  },
  {
    version: 14,
    section: criteriaHeading,
    what: "a follow-up a worker files carries its acceptance criteria in the same form",
    marker: "A follow-up you file carries its acceptance criteria",
  },
  {
    version: 15,
    section: testsHeading,
    what: "the test writer writes a behaviour ticket's criteria tests, once the worker has committed the seam",
    marker: "commit the seam",
  },
  {
    version: 15,
    section: testsHeading,
    what: "the worker calls it in the foreground with the ticket's ID and nothing of its plan, and changes nothing while it runs",
    marker: "Change nothing while it runs",
  },
  {
    version: 15,
    section: testsHeading,
    what: "the worker implements until its tests pass, and never edits, deletes, skips or weakens one",
    marker: "implement until its tests pass",
  },
  {
    version: 15,
    section: testsHeading,
    what: "a criteria test the worker believes wrong goes back to the test writer, and a second disagreement to the maintainer",
    marker: "A second disagreement on the same test is a question to the maintainer",
  },
  {
    version: 15,
    section: testsHeading,
    what: "when the seam changes once the implementation has begun, the test writer is called again and reads signatures only",
    marker: "When the seam changes once you have begun",
  },
  {
    version: 16,
    section: verifyHeading,
    what: "once the verifier has answered, the worker checks that its worktree is clean and at the commit it gave, and restores it with git where it isn't, as the verifier breaks the change in place",
    marker: "check that your worktree is as you gave it",
  },
]

/** The heading of the verifier's section on the checks (a) to (e) of a change's tests. */
export const checksHeading = "The checks"

/** The changes to the verifier's template, verifier.md. */
export const verifierChanges: ReadonlyArray<TemplateChange> = [
  {
    version: 1,
    section: "",
    what: "its description asks for the commit at which the worker's checks passed and the commands it ran there",
    marker: "the commands you ran there",
  },
  {
    version: 1,
    section: "Its checks",
    what: "how to run each suite on what a change touches",
    marker: "on what a change touches where its tool allows it",
  },
  {
    version: 1,
    section: "How to verify",
    what: "it quotes the worker's passing checks at the same commit rather than run them again, and runs the suites only on what the change touches",
    marker: "Leave the whole suite to",
  },
  {
    version: 1,
    section: "How to verify",
    what: "it weighs the earlier rounds' findings and says where it disagrees with one, and why",
    marker: "DISAGREES WITH ROUND",
  },
  {
    version: 2,
    section: "Rules",
    what: "it passes Bash no timeout where Bash's default is as long as a check may take, as in a worker, and otherwise waits on a longer check in the background with short waits",
    marker: "Give a check its time",
  },
  {
    version: 3,
    section: "How to verify",
    what: "the slower suites' results at an earlier commit stand where nothing since touches what they cover, as the worker runs them once, after its last commit",
    marker: "where it gives an earlier commit at which",
  },
  {
    version: 4,
    section: "",
    what: "it has Edit, to break the change in place",
    marker: "tools: Read, Grep, Glob, Bash, Edit",
  },
  {
    version: 4,
    section: "How to verify",
    what: "it tells whether each criterion has a test that would fail without the change by the checks (a) to (e)",
    marker: "Tell it by the checks below, (a) to (e)",
  },
  {
    version: 4,
    section: checksHeading,
    what: "it checks the ticket's class, a test naming each criterion and failure case, the criteria tests unchanged since the test writer's commits, and each changed expectation's criterion",
    marker: "(c) The criteria tests as written",
  },
  {
    version: 4,
    section: checksHeading,
    what: "it breaks the code implementing each criterion in place, one break at a time, runs that criterion's tests alone, restores the file with git, and quotes the clean tree and HEAD at the end",
    marker: "(e) Breaking the change",
  },
  {
    version: 4,
    section: "Rules",
    what: "its only edits are the breaks, each restored with git, and its answer gives the checks after the verdict",
    marker: "none outlives its break",
  },
]

/** The changes to the test writer's template, test-writer.md. */
export const testWriterChanges: ReadonlyArray<TemplateChange> = [
  {
    version: 1,
    section: "",
    what: "it is given the ticket's ID and nothing of the worker's plan, and must not see the implementation",
    marker: "the ticket's ID and nothing of",
  },
  {
    version: 1,
    section: "Its checks",
    what: "how to run each suite on the tests it writes",
    marker: "run your tests alone, not the whole suite",
  },
  {
    version: 1,
    section: "How to write the tests",
    what: "a test for each criterion and failure case, its expected values from the ticket, each seen to fail for the missing behaviour, committed as Criteria tests",
    marker: "at least one test for each criterion and each failure case",
  },
  {
    version: 1,
    section: "When it is called again",
    what: "a test sent back is changed in a new commit or stands, and once the implementation has begun it reads signatures only",
    marker: "read signatures only",
  },
  {
    version: 1,
    section: "Rules",
    what: "its answer starts TESTS, NO TESTS: or STANDS:",
    marker: "`STANDS:` and why, for a test sent back",
  },
]

/** The heading of the skill's section that gets the runners passing. */
export const passingHeading = "4. Get the runners passing on main"

/** The changes to the create-check-suite skill's template, create-check-suite.md. */
export const skillChanges: ReadonlyArray<TemplateChange> = [
  {
    version: 1,
    section: passingHeading,
    what: "check-fast is run three times in all to catch a flaky test, and check-full once, at the end",
    marker: "Once check-fast passes, run it twice more",
  },
]

/** The versions of tutti's templates a project's files came from, as its settings record them. */
export type Templates = Settings["templates"]

/** The version of the last of `changes`. */
export const latestVersion = (changes: ReadonlyArray<TemplateChange>): number =>
  Math.max(0, ...changes.map((change) => change.version))

/** The versions of tutti's templates now. */
export const currentTemplates: Templates = {
  worker_prompt: latestVersion(promptChanges),
  verifier: latestVersion(verifierChanges),
  test_writer: latestVersion(testWriterChanges),
  check_suite_skill: latestVersion(skillChanges),
}

/**
 * A part of a template or of a project's copy of it: the opening, before the first "## " heading
 * (title ""), or a heading and what follows it up to the next.
 */
export interface Section {
  readonly title: string
  readonly text: string
}

/** `text` split at its "## " headings; joined again, the sections give `text` back. */
export const sections = (text: string): ReadonlyArray<Section> => {
  const all: Array<{ title: string; text: string }> = [{ title: "", text: "" }]
  for (const line of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    if (line.startsWith("## ")) all.push({ title: line.slice(3).trim(), text: "" })
    const last = all[all.length - 1] as { title: string; text: string }
    last.text += line
  }
  return all
}

export const indexOf = (all: ReadonlyArray<Section>, title: string): number =>
  all.findIndex((each) => each.title === title)

/** A file of the project's that init wrote from one of tutti's templates. */
interface TemplateFile {
  /** From the project's top. */
  readonly path: string
  /** The template's name, as the notice says it. */
  readonly template: string
  readonly changes: ReadonlyArray<TemplateChange>
  readonly recorded: (templates: Templates) => number
  /** The titles of the template's sections, in its order: the order the notice names them in. */
  readonly order: ReadonlyArray<string>
  /**
   * Whether a project's copy, `text`, may go without the section titled `title`: the worker
   * prompt's Verify where it doesn't run the verifier, and its Tests where it doesn't use the test
   * writer. A change to such a section isn't the copy's
   * to take.
   */
  readonly optional: (text: string, title: string) => boolean
  /**
   * Whether `text`, the file at the template's path, is the project's own rather than a copy of the
   * template: none of the template's changes are its to take.
   */
  readonly own: (text: string) => boolean
}

/** The worker prompt, from the project's top. */
const promptPath = join(".tutti", "worker-prompt.md")

const promptFile: TemplateFile = {
  path: promptPath,
  template: "worker prompt",
  changes: promptChanges,
  recorded: (templates) => templates.worker_prompt,
  order: sections(builtInWorkerPrompt + testsSection + verifierSection).map((each) => each.title),
  optional: (text, title) =>
    (title === verifyHeading && !usesVerifier(text)) ||
    (title === testsHeading && !usesTestWriter(text)),
  own: () => false,
}

/**
 * Words every version of the verifier's template opens with, orchestra's too: a verifier.md without
 * them, nor the template's sections of its own, is the project's own subagent of that name.
 */
export const verifierOpening = "You verify a change you did not write"

/** The headings of the verifier template's sections that a project's own verifier wouldn't have. */
const verifierHeadings = ["Its checks", "How to verify"]

const verifierFile: TemplateFile = {
  path: verifierPath,
  template: "verifier",
  changes: verifierChanges,
  recorded: (templates) => templates.verifier,
  order: sections(verifierTemplate).map((each) => each.title),
  optional: () => false,
  own: (text) =>
    !text.includes(verifierOpening) &&
    !sections(text).some((each) => verifierHeadings.includes(each.title)),
}

/** Whether `text`, the project's .claude/agents/verifier.md, is its own subagent, not tutti's. */
export const ownVerifier = (text: string): boolean => verifierFile.own(text)

/**
 * Words every version of the test writer's template opens with: a test-writer.md without them, nor
 * the template's sections of its own, is the project's own subagent of that name.
 */
export const testWriterOpening = "You write the tests of a Beads ticket's acceptance criteria"

/** The headings of the test writer template's sections that a project's own wouldn't have. */
const testWriterHeadings = ["How to write the tests", "When it is called again"]

const testWriterFile: TemplateFile = {
  path: testWriterPath,
  template: "test writer",
  changes: testWriterChanges,
  recorded: (templates) => templates.test_writer,
  order: sections(testWriterTemplate).map((each) => each.title),
  optional: () => false,
  own: (text) =>
    !text.includes(testWriterOpening) &&
    !sections(text).some((each) => testWriterHeadings.includes(each.title)),
}

/** Whether `text`, the project's .claude/agents/test-writer.md, is its own subagent, not tutti's. */
export const ownTestWriter = (text: string): boolean => testWriterFile.own(text)

const skillFile: TemplateFile = {
  path: skillPath,
  template: "create-check-suite skill",
  changes: skillChanges,
  recorded: (templates) => templates.check_suite_skill,
  order: sections(skillText).map((each) => each.title),
  // A copy without the section is the project's own skill, not tutti's to change.
  optional: () => true,
  own: () => false,
}

/**
 * The changes of `file`'s template that `text`, the project's copy, which came from version
 * `recorded` of it, lacks: those since that version, unless the copy has their marker; in the
 * order of the template's sections. None where `text` is the project's own file, not a copy.
 */
const missingChanges = (
  file: TemplateFile,
  text: string,
  recorded: number,
): ReadonlyArray<TemplateChange> => {
  if (file.own(text)) return []
  const have = sections(text)
  const place = (change: TemplateChange) => file.order.indexOf(change.section)
  return file.changes
    .filter(
      (change) =>
        change.version > recorded &&
        !text.includes(change.marker) &&
        !(indexOf(have, change.section) < 0 && file.optional(text, change.section)),
    )
    .toSorted((a, b) => place(a) - place(b))
}

/** How the notice names the section titled `title`. */
const sectionName = (title: string): string => (title === "" ? "the opening" : title)

/** The titles of the sections `changes` changed, in the order they first come. */
const changedTitles = (changes: ReadonlyArray<TemplateChange>): ReadonlyArray<string> => [
  ...new Set(changes.map((change) => change.section)),
]

/** The sections `changes` changed, as the notice names them: "the opening and Close". */
export const sectionNames = (changes: ReadonlyArray<TemplateChange>): string =>
  joinAnd(changedTitles(changes).map(sectionName))

/** The sections `changes` changed, each with what changed in it: "the opening (a; b) and Close (c)". */
export const changedSections = (changes: ReadonlyArray<TemplateChange>): string =>
  joinAnd(
    changedTitles(changes).map(
      (title) =>
        `${sectionName(title)} (${changes
          .filter((change) => change.section === title)
          .map((change) => change.what)
          .join("; ")})`,
    ),
  )

/**
 * A file of the project's that lacks changes tutti made to its template since the project's copy
 * was written.
 */
export interface OutdatedTemplate {
  /** From the project's top. */
  readonly path: string
  /** The template's name: "worker prompt", "verifier", "test writer", "create-check-suite skill". */
  readonly template: string
  /** The project's copy. */
  readonly text: string
  readonly missing: ReadonlyArray<TemplateChange>
}

/** What a run's start says of `outdated`, and how to take its changes. */
export const templateNote = (outdated: OutdatedTemplate): string =>
  `templates: ${outdated.path} is older than tutti's ${outdated.template} template, which has since changed ${changedSections(outdated.missing)}: tutti init --update rewrites those sections from the template, keeping the rest of the file, and shows the diff to commit`

/** What init says of `outdated`, a file it keeps as it is. */
export const keptNote = (outdated: OutdatedTemplate): string =>
  `${outdated.path} is older than tutti's ${outdated.template} template, which has since changed ${sectionNames(outdated.missing)}: tutti init --update takes those sections`

/**
 * The project's worker prompt, verifier, test writer and create-check-suite skill at `repo`, those it has, that
 * lack changes tutti made to their templates since the versions `recorded` names; the worker prompt
 * only where `prompt`. A file tutti can't read is left out: the run and init each say so where they
 * read it.
 */
export const outdatedTemplates = (repo: string, recorded: Templates, prompt = true) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const outdated: Array<OutdatedTemplate> = []
    const files = [verifierFile, testWriterFile, skillFile]
    for (const file of prompt ? [promptFile, ...files] : files) {
      const text = yield* fs.readFileString(join(repo, file.path)).pipe(Effect.option)
      if (Option.isNone(text)) continue
      const missing = missingChanges(file, text.value, file.recorded(recorded))
      if (missing.length > 0) {
        outdated.push({ path: file.path, template: file.template, text: text.value, missing })
      }
    }
    return outdated
  })

/**
 * What a run says at its start of the project's worker prompt, verifier, test writer and skill where they are
 * older than tutti's templates: a line each (templateNote). `prompt` is false where the run's worker
 * prompt is its own (--prompt), and the project's isn't used.
 */
export const templateNotes = (repo: string, recorded: Templates, prompt: boolean) =>
  Effect.map(outdatedTemplates(repo, recorded, prompt), (outdated) => outdated.map(templateNote))
