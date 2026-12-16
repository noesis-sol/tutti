// A case block's items as runnerCommands joins them (tutti-kbli): a space only directly after a
// pattern's ) and before ;;, a ; between an item's commands and after esac, so that the block on
// one line runs as its lines did (the criterion: "a block or continued command joined on one line
// runs as its lines did").
import { describe, expect, test } from "bun:test"
import { runnerCommands } from "../src/project/runners.ts"

const runner = (body: string): string => `#!/bin/sh\nset -e\ncd "$(dirname "$0")/.."\n${body}`

/** What `sh -c` prints for `script` with M set to `mode`, and its exit status. */
const run = (script: string, mode: string) => {
  const proc = Bun.spawnSync(["/bin/sh", "-c", script], { env: { M: mode }, stderr: "pipe" })
  return { out: proc.stdout.toString(), status: proc.exitCode }
}

/** The body's lines and its one joined command print the same and end the same, for each mode. */
const runsAsItsLines = (body: string, modes: ReadonlyArray<string>) => {
  const commands = runnerCommands(runner(body))
  expect(commands).toHaveLength(1)
  const joined = commands[0] ?? ""
  for (const mode of modes) expect(run(joined, mode)).toEqual(run(body, mode))
}

describe("runnerCommands' case items", () => {
  // The description's first example: a case item of foo then bar became `a) foo bar ;;`.
  test("criterion: an item's two commands, each on a line of its own, are joined by ;", () => {
    const script = runner(`case "$M" in
  a)
    echo foo
    echo bar
    ;;
esac
`)
    expect(runnerCommands(script)).toEqual(['case "$M" in a) echo foo; echo bar ;; esac'])
  })

  test("criterion: an item's second command after one on the pattern's line is joined by ;", () => {
    const script = runner(`case "$M" in
  a) echo foo
    echo bar ;;
esac
`)
    expect(runnerCommands(script)).toEqual(['case "$M" in a) echo foo; echo bar ;; esac'])
  })

  test("criterion: each of several items' commands are joined by ;, a space after ) and before ;;", () => {
    const script = runner(`case "$M" in
  a|b)
    npm test
    npm run lint
    ;;
  *)
    make
    make check
    ;;
esac
`)
    expect(runnerCommands(script)).toEqual([
      'case "$M" in a|b) npm test; npm run lint ;; *) make; make check ;; esac',
    ])
  })

  // The description's second example: a command after esac in an enclosing block became `esac bar`.
  test("criterion: a command after esac inside an enclosing block follows it after ;", () => {
    const script = runner(`if [ -n "$M" ]; then
  case "$M" in
    a) echo foo ;;
  esac
  echo bar
fi
`)
    expect(runnerCommands(script)).toEqual([
      'if [ -n "$M" ]; then case "$M" in a) echo foo ;; esac; echo bar; fi',
    ])
  })

  test("criterion: the enclosing block's closing word after esac follows it after ;", () => {
    const script = runner(`for part in a b; do
  case "$part" in
    a)
      echo foo
      ;;
  esac
done
`)
    expect(runnerCommands(script)).toEqual([
      'for part in a b; do case "$part" in a) echo foo ;; esac; done',
    ])
  })

  test("criterion: a case item of two commands joined on one line runs as its lines did", () => {
    runsAsItsLines(
      `case "$M" in
  a)
    echo foo
    echo bar
    ;;
  *) echo other
    echo more ;;
esac
`,
      ["a", "z"],
    )
  })

  test("criterion: commands after esac in an enclosing block, joined on one line, run as their lines did", () => {
    runsAsItsLines(
      `if [ -n "$M" ]; then
  case "$M" in
    a) echo foo ;;
  esac
  echo bar
fi
`,
      ["a", "z", ""],
    )
  })

  test("an item's command ending in ) is followed by ; as any other", () => {
    const script = runner(`case "$M" in
  a)
    echo $(echo d)
    (cd x && make)
    make check
    ;;
esac
`)
    expect(runnerCommands(script)).toEqual([
      'case "$M" in a) echo $(echo d); (cd x && make); make check ;; esac',
    ])
  })

  test("a command ending in ) outside any case is followed by ;", () => {
    const script = runner(`if true; then
  echo $(date)
  echo bar
fi
`)
    expect(runnerCommands(script)).toEqual(["if true; then echo $(date); echo bar; fi"])
  })

  test("a pattern written with its opening ( is followed by a space", () => {
    const body = `case "$M" in
  (a)
    echo foo
    ;;
  (*) echo other ;;
esac
`
    expect(runnerCommands(runner(body))).toEqual([
      'case "$M" in (a) echo foo ;; (*) echo other ;; esac',
    ])
    runsAsItsLines(body, ["a", "z"])
  })

  test("a command ending in $(...) after a for loop's in is followed by ;", () => {
    const script = runner(`for part in a b; do
  echo $(date)
  echo bar
done
`)
    expect(runnerCommands(script)).toEqual(["for part in a b; do echo $(date); echo bar; done"])
  })
})
