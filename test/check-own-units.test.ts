// scripts/check-own-units.ts reads a module's top-level statements as Bun runs them, and
// scripts/check-own.ts' testsFor, given the changed modules' texts before, picks the tests whose
// code names a changed declaration through their imports, not every test that imports its module.
import { describe, expect, test } from "bun:test"
import fc from "fast-check"
import { testsFor } from "../scripts/check-own.ts"
import {
  type Change,
  noUnits,
  reach,
  tokens,
  type Units,
  unitChanges,
  unitsOf,
} from "../scripts/check-own-units.ts"

const read = (source: string, file = "src/m.ts"): Units => {
  const units = unitsOf(file, source)
  if (units === undefined) throw new Error(`unread: ${source}`)
  return units
}

/** Each unit's names, "load" for one that runs as the module loads. */
const namesOf = (source: string, file?: string) =>
  read(source, file).units.map((unit) => unit.names ?? "load")

const changeOf = (before: string, after: string, file?: string): Change =>
  unitChanges(read(before, file), read(after, file))

const names = (change: Change) => (change === "whole" ? "whole" : [...change.names].sort())

describe("unitsOf", () => {
  test("names what each declaration declares", () => {
    const source = [
      "export const a = 1, { b, c: d } = e, [f] = g",
      "let h",
      "function i() { return 1 }",
      "export async function j() {}",
      "function* k() {}",
      "class L extends Object {}",
      "export default function m() {}",
    ].join("\n")
    expect(namesOf(source)).toEqual([
      ["a", "b", "c", "d", "f"],
      ["h"],
      ["i"],
      ["j"],
      ["k"],
      ["L"],
      ["default", "m"],
    ])
  })

  test("reads every form of import and export as bindings", () => {
    const source = [
      'import x, { y, z as w } from "./a.ts"',
      'import * as ns from "./b.ts"',
      'export { p as q } from "./c.ts"',
      'export * as all from "./d.ts"',
      'export * from "./e.ts"',
      "export { x as default, y }",
      "console.log(x, y, w, ns)",
    ].join("\n")
    const units = read(source)
    expect(Object.fromEntries(units.bindings)).toEqual({
      x: { specifier: "./a.ts", name: "default" },
      y: { specifier: "./a.ts", name: "y" },
      w: { specifier: "./a.ts", name: "z" },
      ns: { specifier: "./b.ts", name: "*" },
      q: { specifier: "./c.ts", name: "p" },
      all: { specifier: "./d.ts", name: "*" },
    })
    expect(units.starExports).toEqual(["./e.ts"])
    expect(units.units.at(-1)?.names).toBeUndefined()
  })

  test("counts a side-effect import and any statement that isn't a declaration as a load", () => {
    expect(namesOf('import "./a.ts"\nlet b = 1\ndescribe("b", () => {})\nif (b) b++')).toEqual([
      "load",
      ["b"],
      "load",
      "load",
    ])
  })

  test("ends a function's or a class's declaration before a statement that starts ( or [", () => {
    const source = [
      "export function f() {\n  return 1\n}",
      "(async () => console.log(2))()",
      "export class A {\n  x = 1\n}",
      "for (const n of [1, 3]) console.log(n)",
      "if (f()) {\n  run()\n} else {\n  stop()\n}",
    ].join("\n")
    expect(namesOf(source)).toEqual([["f"], "load", ["A"], "load", "load"])
  })

  test("reads the modules a statement imports dynamically, and no method named import", () => {
    const units = read(
      'const a = () => import("./a.ts")\nconst b = require("./b.ts")\nconst c = form.import(x)\nconst d = import(name)',
    )
    expect(units.units.map((unit) => unit.loads)).toEqual([["./a.ts"], ["./b.ts"], [], ["?"]])
  })

  test("takes out types: a module of types alone declares nothing", () => {
    const source = 'import type { A } from "./a.ts"\ninterface B { b: A }\nexport type C = B'
    expect(namesOf(source)).toEqual([])
  })

  test("reads JSX as the calls Bun makes of it", () => {
    const units = read("export const View = () => <Card title={title} />", "src/v.tsx")
    expect(units.units[0]?.names).toEqual(["View"])
    expect(units.units[0]?.words.has("Card")).toBe(true)
    expect(units.units[0]?.words.has("title")).toBe(true)
  })

  test("doesn't split a statement at a template literal's or a regular expression's text", () => {
    const source = [
      "export const script = `",
      `const inner = \${value({ a: 1 })}`,
      "}",
      "function fake() {",
      "`",
      'export const pattern = /["`{]/g',
      "export const ratio = total / 2 / count",
      "export const step = () => i++ / steps / 2",
    ].join("\n")
    expect(namesOf(source)).toEqual([["script"], ["pattern"], ["ratio"], ["step"]])
    expect(read(source).units[0]?.words.has("value")).toBe(true)
    expect(read(source).units[3]?.words.has("steps")).toBe(true)
  })
})

describe("tokens", () => {
  test("reads any text to its end or says it can't, without throwing", () => {
    fc.assert(
      fc.property(fc.string({ unit: "binary", maxLength: 300 }), (text) => {
        const read = tokens(text)
        expect(read === undefined || Array.isArray(read)).toBe(true)
      }),
    )
  })

  test("leaves a module that can't be read unread, which counts as changed whole", () => {
    expect(unitsOf("src/m.ts", "export const a = (")).toBeUndefined()
    expect(unitChanges(undefined, read("export const a = 1"))).toBe("whole")
  })
})

describe("unitChanges", () => {
  test("names the declarations whose code changed, and no other", () => {
    const before = "export const a = 1\nexport const b = () => a\nexport function c() { return 2 }"
    const after =
      "export const a = 1\nexport const b = () => a + 1\nexport function c() { return 2 }"
    expect(changeOf(before, after)).toEqual({ names: new Set(["b"]), loads: false })
  })

  test("sees no change in comments, types or layout", () => {
    const before = "export const a = (x: number) => x\nexport const b = 2"
    const after =
      "// says more\nexport const a = (\n  x: string,\n): string =>\n  x\n/** b */\nexport const b = 2"
    expect(changeOf(before, after)).toEqual({ names: new Set(), loads: false })
  })

  test("names an import's binding that changed, not the others in its list", () => {
    const before = 'import { a, b } from "./x.ts"\nconsole.log(a, b)'
    const after = 'import { a, b, c } from "./x.ts"\nconsole.log(a, b)'
    expect(changeOf(before, after)).toEqual({ names: new Set(["c"]), loads: false })
    const moved = 'import { a } from "./x.ts"\nimport { b } from "./y.ts"\nconsole.log(a, b)'
    expect(names(changeOf(before, moved))).toEqual(["b"])
  })

  test("names a declaration deleted or added", () => {
    expect(names(changeOf("export const a = 1\nexport const b = 2", "export const a = 1"))).toEqual(
      ["b"],
    )
    expect(names(changeOf("export const a = 1", "export const a = 1\nconst c = 3"))).toEqual(["c"])
  })

  test("names a declaration whose template literal's text changed, a tagged one's too", () => {
    // A ${ written apart, so that no string here holds one.
    const message = (word: string) =>
      ["export const f = (x: string) => `", word, " $", "{x} now`"].join("")
    expect(changeOf(message("stopped"), message("ended"))).toEqual({
      names: new Set(["f"]),
      loads: false,
    })
    expect(names(changeOf("export const g = () => `a`", "export const g = () => `b`"))).toEqual([
      "g",
    ])
    const raw = (end: string) => ["export const h = () => String.raw`a$", "{1}", end, "`"].join("")
    expect(names(changeOf(raw("b"), raw("c")))).toEqual(["h"])
  })

  test("says what runs as the module loads changed", () => {
    const before = 'test("a", () => expect(a).toBe(1))'
    expect(changeOf(before, 'test("a", () => expect(a).toBe(2))')).toEqual({
      names: new Set(),
      loads: true,
    })
  })

  test("counts a new module's every declaration, and its loads where it runs any", () => {
    expect(unitChanges(noUnits, read("export const a = 1\nconst b = 2"))).toEqual({
      names: new Set(["a", "b"]),
      loads: false,
    })
    expect(unitChanges(noUnits, read('import "./x.ts"'))).toEqual({ names: new Set(), loads: true })
  })

  test("counts a module whose export * statements changed as changed whole", () => {
    expect(changeOf('export * from "./a.ts"', 'export * from "./b.ts"')).toBe("whole")
  })

  test("finds exactly the declaration whose value changed, among any", () => {
    const declarations = fc.uniqueArray(fc.stringMatching(/^[a-z]{1,8}$/), {
      minLength: 1,
      maxLength: 12,
    })
    fc.assert(
      fc.property(declarations, fc.nat(), fc.nat(), (list, pick, value) => {
        const at = pick % list.length
        const module = (changed: number) =>
          list
            .map((name, index) => `export const ${name}_ = ${index === at ? changed : index}`)
            .join("\n")
        expect(changeOf(module(value), module(value + 1))).toEqual({
          names: new Set([`${list[at]}_`]),
          loads: false,
        })
      }),
    )
  })
})

const sources = (files: Record<string, string>) => new Map(Object.entries(files))
const existing = (files: Record<string, string>) => (file: string) => file in files

describe("testsFor, given the changed modules' texts before", () => {
  const files = {
    "src/a.ts":
      "export const a = () => 1\nexport const b = () => 2\nexport const ab = () => a() + b()",
    "src/c.ts": 'import { b } from "./a.ts"\nexport const c = () => b()',
    "src/all.ts": 'export * from "./a.ts"',
    "src/types.ts": 'import type { Alpha } from "./a.ts"\nexport const t = 1',
    "test/a.test.ts": 'import { a } from "../src/a.ts"\ntest("a", () => a())',
    "test/b.test.ts": 'import { b } from "../src/a.ts"\ntest("b", () => b())',
    "test/ab.test.ts": 'import { ab } from "../src/a.ts"\ntest("ab", () => ab())',
    "test/c.test.ts": 'import { c } from "../src/c.ts"\ntest("c", () => c())',
    "test/ns.test.ts": 'import * as m from "../src/a.ts"\ntest("m", () => m.a())',
    "test/star.test.ts": 'import { a } from "../src/all.ts"\ntest("star", () => a())',
    "test/lazy.test.ts": 'test("lazy", async () => (await import("../src/c.ts")).c())',
    "test/types.test.ts": 'import { t } from "../src/types.ts"\ntest("t", () => t)',
  }
  const before = (changed: Record<string, string>) => (file: string) => changed[file]
  const tests = (file: string, old: string) =>
    testsFor([file], sources(files), existing(files), before({ [file]: old }))

  test("takes the tests that use a changed declaration, through every kind of import", () => {
    const old = files["src/a.ts"].replace("() => 1", "() => 10")
    expect(tests("src/a.ts", old)).toEqual([
      "test/a.test.ts",
      "test/ab.test.ts",
      "test/ns.test.ts",
      "test/star.test.ts",
    ])
  })

  test("takes the tests that reach a changed declaration through other modules", () => {
    const old = files["src/a.ts"].replace("() => 2", "() => 20")
    expect(tests("src/a.ts", old)).toEqual([
      "test/ab.test.ts",
      "test/b.test.ts",
      "test/c.test.ts",
      "test/lazy.test.ts",
      "test/ns.test.ts",
    ])
  })

  test("takes no test for a change no code sees", () => {
    expect(tests("src/a.ts", `// a comment\n${files["src/a.ts"]}`)).toEqual([])
  })

  test("takes every test that loads a module whose loading changed", () => {
    const changed = { ...files, "src/a.ts": `${files["src/a.ts"]}\nconsole.log("loaded")` }
    const picked = testsFor(
      ["src/a.ts"],
      sources(changed),
      existing(changed),
      before({ "src/a.ts": files["src/a.ts"] }),
    )
    expect(picked).toEqual([
      "test/a.test.ts",
      "test/ab.test.ts",
      "test/b.test.ts",
      "test/c.test.ts",
      "test/lazy.test.ts",
      "test/ns.test.ts",
      "test/star.test.ts",
    ])
  })

  test("takes a test that runs src/main.ts by its path, whatever of it a change reaches", () => {
    const run = {
      "src/main.ts": 'import { c } from "./c.ts"\nif (import.meta.main) c()',
      "src/c.ts": "export const c = () => 1\nexport const d = () => 2",
      "test/binary.test.ts":
        'test("runs", () => Bun.spawnSync(["bun", join("..", "src", "main.ts")]))',
      "test/d.test.ts": 'import { d } from "../src/c.ts"\ntest("d", () => d())',
    }
    const picks = (old: string) =>
      testsFor(["src/c.ts"], sources(run), existing(run), before({ "src/c.ts": old }))
    expect(picks(run["src/c.ts"].replace("() => 1", "() => 10"))).toEqual(["test/binary.test.ts"])
    expect(picks(run["src/c.ts"].replace("() => 2", "() => 20"))).toEqual(["test/d.test.ts"])
  })

  test("takes a test that runs a fixture script by its path, which uses what changed", () => {
    const run = {
      "src/native/libc.ts": "export const libcPath = () => 1\nexport const other = () => 2",
      "test/fixtures/libc/holder.ts":
        'import { libcPath } from "../../../src/native/libc.ts"\nlibcPath()',
      "test/libc.test.ts":
        'test("holds", () => Bun.spawnSync(["bun", join(import.meta.dir, "fixtures", "libc", "holder.ts")]))',
      "test/other.test.ts": '// runs nothing named holder.ts\ntest("other", () => 1)',
    }
    const old = run["src/native/libc.ts"].replace("() => 1", "() => 10")
    expect(
      testsFor(
        ["src/native/libc.ts"],
        sources(run),
        existing(run),
        before({ "src/native/libc.ts": old }),
      ),
    ).toEqual(["test/libc.test.ts"])
  })

  test("takes a changed test file whatever changed in it", () => {
    expect(tests("test/a.test.ts", `// old\n${files["test/a.test.ts"]}`)).toEqual([
      "test/a.test.ts",
    ])
  })

  test("counts a module whose text before isn't given as changed whole, as without texts", () => {
    const whole = testsFor(["src/c.ts"], sources(files), existing(files))
    expect(testsFor(["src/c.ts"], sources(files), existing(files), () => undefined)).toEqual([
      "test/c.test.ts",
      "test/lazy.test.ts",
    ])
    expect(whole).toEqual(["test/c.test.ts", "test/lazy.test.ts"])
  })

  test("picks no more than the module-level rule, and the tests that changed, for any change", () => {
    const modules = Object.keys(files).filter((file) => file.startsWith("src/"))
    const edit = fc.constantFrom(
      (text: string) => text.replace("() => 1", "() => 9"),
      (text: string) => text.replace("() => 2", "() => 9"),
      (text: string) => `${text}\nconsole.log(1)`,
      (text: string) => `${text}\nexport const added = 1`,
      (text: string) => `/** */\n${text}`,
    )
    fc.assert(
      fc.property(fc.subarray(modules, { minLength: 1 }), fc.array(edit), (changed, edits) => {
        const now: Record<string, string> = { ...files }
        changed.forEach((file, at) => {
          now[file] = (edits[at % Math.max(edits.length, 1)] ?? ((text: string) => text))(
            files[file as keyof typeof files],
          )
        })
        const narrow = testsFor(changed, sources(now), existing(now), before(files))
        const wide = testsFor(changed, sources(now), existing(now))
        if (narrow === "all" || wide === "all") throw new Error("the whole suite")
        expect(narrow.every((file) => wide.includes(file))).toBe(true)
      }),
    )
  })
})

describe("reach", () => {
  const resolve = (_from: string, specifier: string) => specifier.replace("./", "src/")

  test("reaches a loader of a module that can't be read whatever changed in what it loads", () => {
    const units = new Map<string, Units | undefined>([
      ["src/a.ts", read("export const a = 1\nexport const b = 2")],
      ["src/broken.ts", undefined],
      ["test/x.test.ts", read('import "./broken.ts"\ntest("x", () => {})')],
    ])
    const loaded = new Map([
      ["src/broken.ts", ["src/a.ts"]],
      ["test/x.test.ts", ["src/broken.ts"]],
    ])
    const changes = new Map<string, Change>([["src/a.ts", { names: new Set(["b"]), loads: false }]])
    expect([...reach(changes, units, loaded, resolve)].sort()).toEqual([
      "src/broken.ts",
      "test/x.test.ts",
    ])
  })

  test("reaches what a computed dynamic import may load, on any change", () => {
    const units = new Map<string, Units | undefined>([
      ["src/a.ts", read("export const a = 1")],
      ["test/x.test.ts", read('test("x", async () => (await import(name)).run())')],
    ])
    const changes = new Map<string, Change>([["src/a.ts", { names: new Set(["a"]), loads: false }]])
    expect([...reach(changes, units, new Map(), resolve)]).toEqual(["test/x.test.ts"])
  })
})
