// A runner's commands as runnerCommands reads them (tutti-tt2p): a shell block, or a command that
// goes on over lines, is one command, on one line that runs as the lines did; plain lines stay a
// command each, a comment they end with kept.
import { describe, expect, test } from "bun:test"
import { fastScript, runnerCommands, runsNothing } from "../src/project/runners.ts"

const runner = (body: string): string => `#!/bin/sh\nset -e\ncd "$(dirname "$0")/.."\n${body}`

describe("runnerCommands' shell blocks", () => {
  test("an if/fi block around an exec is one command, its comments left out", () => {
    const script = runner(`if [ "$WHOLE" = 1 ]; then # whole
  echo "whole"
  exec scripts/check.sh
fi
npm test
`)
    expect(runnerCommands(script)).toEqual([
      'if [ "$WHOLE" = 1 ]; then echo "whole"; exec scripts/check.sh; fi',
      "npm test",
    ])
  })

  test("a case/esac block is one command, its items' ;; kept", () => {
    const script = runner(`case "$MODE" in
  a|b)
    npm test
    ;;
  *) make ;;
esac
`)
    expect(runnerCommands(script)).toEqual(['case "$MODE" in a|b) npm test ;; *) make ;; esac'])
  })

  test("a loop is one command, a done in a string not closing it", () => {
    const script = runner(`for part in a b
do
  echo "$part done"
  make "$part"
done
`)
    expect(runnerCommands(script)).toEqual([
      'for part in a b; do echo "$part done"; make "$part"; done',
    ])
  })

  test("nested blocks are one command", () => {
    const script = runner(`while read -r part; do
  if [ -n "$part" ]; then
    make "$part"
  fi
done <parts
`)
    expect(runnerCommands(script)).toEqual([
      'while read -r part; do if [ -n "$part" ]; then make "$part"; fi; done <parts',
    ])
  })

  test("a function's body in braces is one command, a quoted brace not opening one", () => {
    const script = runner(`each() {
  echo '{'
}
each
`)
    expect(runnerCommands(script)).toEqual(["each() { echo '{'; }", "each"])
  })

  test("a command going on over lines, after \\, && or a pipe, is one command", () => {
    const script = runner(`npm run lint \\
  --fix
npm test &&
  npm run e2e
make list |
  sort
`)
    expect(runnerCommands(script)).toEqual([
      "npm run lint --fix",
      "npm test && npm run e2e",
      "make list | sort",
    ])
  })

  test("a block on one line, and plain lines, stay as they are", () => {
    const script = runner(`if [ -f x ]; then make x; fi
npm test # the unit tests
npm run lint
`)
    expect(runnerCommands(script)).toEqual([
      "if [ -f x ]; then make x; fi",
      "npm test # the unit tests",
      "npm run lint",
    ])
  })

  test("a suite init wrote is a command of its own, whatever it says", () => {
    const suites = ["\\", "if [ -f x ]; then", "{", "npm test"].map((command) => ({
      name: "",
      command,
      foundIn: "x",
      serial: false,
    }))
    expect(runnerCommands(fastScript(suites))).toEqual(["\\", "if [ -f x ]; then", "{", "npm test"])
  })

  test("a runner whose only command is a block runs something", () => {
    expect(runsNothing(runner(`if [ -f x ]; then\n  make x\nfi\n`))).toBe(false)
    expect(runsNothing(runner("exit 0\n"))).toBe(true)
  })
})
