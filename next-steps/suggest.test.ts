import { describe, expect, test } from "bun:test"
import {
  buildPrompt,
  clean,
  invocableList,
  keyAction,
  lastTurn,
  parseSuggestions,
  skipReason,
  namesKnown,
  type Key,
  type SkipInput,
} from "./suggest"

const names = new Set(["review", "init", "tdd"])
const known = { known: names }

describe("clean", () => {
  test("strips escape sequences and invisible characters", () => {
    expect(clean("\x1b[31mred\x1b[0m​ text\u0007", 50)).toBe("red text")
  })

  test("refuses text carrying Unicode tag characters", () => {
    expect(clean("run tests\u{E0041}\u{E0042}", 50)).toBe("")
  })

  test("folds whitespace and caps length by code point", () => {
    expect(clean("a\n\n  b\tc", 50)).toBe("a b c")
    expect(clean("🙂🙂🙂🙂", 3)).toBe("🙂🙂…")
  })

  test("keeps at most three combining marks in a row", () => {
    expect(clean("é́́́́", 50)).toBe("é́́")
  })
})

describe("parseSuggestions", () => {
  test("reads a plain array, top item first", () => {
    const reply = '[{"label":"Run tests","prompt":"Run the tests"},{"label":"Commit","prompt":"Commit it"}]'
    expect(parseSuggestions(reply, known)).toEqual([
      { label: "Run tests", prompt: "Run the tests" },
      { label: "Commit", prompt: "Commit it" },
    ])
  })

  test("tolerates prose and a code fence around the array", () => {
    const reply = 'Sure:\n```json\n[{"label":"A","prompt":"Do A"}]\n```\nHope that helps.'
    expect(parseSuggestions(reply, known)).toEqual([{ label: "A", prompt: "Do A" }])
  })

  test("finds the array when the prose around it has brackets of its own", () => {
    const reply = 'Here [as asked]:\n[{"label":"A","prompt":"Do A"}]\nSee [1] for details.'
    expect(parseSuggestions(reply, known)).toEqual([{ label: "A", prompt: "Do A" }])
  })

  test("drops a prompt too long to keep whole, rather than cutting it", () => {
    const reply = JSON.stringify([
      { label: "long", prompt: "x".repeat(601) },
      { label: "ok", prompt: "x".repeat(600) },
    ])
    expect(parseSuggestions(reply, known).map((s) => s.label)).toEqual(["ok"])
  })

  test("returns nothing for malformed or non-array replies", () => {
    expect(parseSuggestions("no idea", known)).toEqual([])
    expect(parseSuggestions("[{oops]", known)).toEqual([])
    expect(parseSuggestions('{"label":"A","prompt":"B"}', known)).toEqual([])
  })

  test("drops entries without a usable prompt and labels from the prompt", () => {
    const reply = '[{"label":"x"},{"prompt":"​"},{"prompt":"Fix the flaky test"},null,"str"]'
    expect(parseSuggestions(reply, known)).toEqual([{ label: "Fix the flaky test", prompt: "Fix the flaky test" }])
  })

  test("drops slash prompts naming a command the session lacks", () => {
    const reply = JSON.stringify([
      { label: "a", prompt: "/review the branch" },
      { label: "b", prompt: "/tdd the parser" },
      { label: "c", prompt: "/deploy now" },
    ])
    expect(parseSuggestions(reply, known).map((s) => s.label)).toEqual(["a", "b"])
  })

  test("corrects skill mentions in labels and prompts without changing commands or paths", () => {
    const reply = JSON.stringify([
      { label: "Run `/triage`", prompt: "/triage #786" },
      { prompt: "@triage #786" },
      { prompt: "Use /triage, see /triage/file and https://example.org/triage" },
      { prompt: "/review #786" },
    ])
    const items = parseSuggestions(reply, { known: new Set(["review"]), skills: new Set(["triage", "review"]) })
    expect(items[0]).toEqual({ label: "Run `@triage`", prompt: "@triage #786" })
    expect(items.map((item) => item.prompt)).toEqual([
      "@triage #786",
      "Use @triage, see /triage/file and https://example.org/triage",
      "/review #786",
    ])
  })

  test("keeps only plain prompts when the command list is unavailable", () => {
    const reply = JSON.stringify([{ prompt: "/OpenCode explain" }, { prompt: "Explain OpenCode" }])
    expect(parseSuggestions(reply, { known: new Set() }).map((s) => s.prompt)).toEqual(["Explain OpenCode"])
  })

  test("drops duplicates and a repeat of the last prompt", () => {
    const reply = JSON.stringify([
      { label: "a", prompt: "Run the tests." },
      { label: "b", prompt: "run the tests" },
      { label: "c", prompt: "Commit it" },
    ])
    expect(parseSuggestions(reply, { ...known, lastPrompt: "Commit it!" }).map((s) => s.label)).toEqual(["a"])
  })

  test("returns at most three", () => {
    const reply = JSON.stringify(["a", "b", "c", "d"].map((x) => ({ label: x, prompt: `Do ${x}` })))
    expect(parseSuggestions(reply, known)).toHaveLength(3)
  })

  test("cleans hostile labels and prompts", () => {
    const reply = JSON.stringify([{ label: "\x1b]52;c;evil\x07Run", prompt: "Run\x1b[2J tests" }])
    expect(parseSuggestions(reply, known)).toEqual([{ label: "Run", prompt: "Run tests" }])
  })
})

describe("namesKnown", () => {
  test("passes plain prompts and slash prompts naming a known command", () => {
    expect(namesKnown("/review staged", names)).toBe(true)
    expect(namesKnown("/tdd parser", names)).toBe(true)
    expect(namesKnown("/nope", names)).toBe(false)
    expect(namesKnown("plain text", names)).toBe(true)
  })
})

describe("invocableList", () => {
  test("lists names with cleaned descriptions and skips untypeable names", () => {
    const list = invocableList([
      { name: "review", description: "Review\x1b[31m changes" },
      { name: "OpenCode Report", description: "has a space" },
      { name: "tdd" },
      { name: "opencode", skill: true },
      { name: "review", description: "duplicate" },
    ])
    expect(list).toBe("/review: Review changes\n/tdd\n@opencode")
  })
})

describe("buildPrompt", () => {
  test("names the agent, the branch and the commands", () => {
    const prompt = buildPrompt({ agent: "plan", branch: "feature", defaultBranch: "main", invocables: "/review" })
    expect(prompt).toContain('"plan" agent')
    expect(prompt).toContain('branch "feature" (default branch "main")')
    expect(prompt).toContain("<available-commands>\n/review\n</available-commands>")
  })

  test("leaves out what it does not know", () => {
    const prompt = buildPrompt({ invocables: "" })
    expect(prompt).not.toContain("talking to the")
    expect(prompt).not.toContain("repository is on branch")
    expect(prompt).not.toContain("available-commands")
  })
})

describe("lastTurn", () => {
  test("joins assistant text since the last user prompt", () => {
    const turn = lastTurn([
      { type: "user", text: "old" },
      { type: "assistant", content: [{ type: "text", text: "old answer" }] },
      { type: "user", text: "fix it" },
      { type: "assistant", content: [{ type: "reasoning", text: "hmm" }, { type: "text", text: "Looking." }] },
      { type: "assistant", content: [{ type: "tool" }] },
      { type: "assistant", content: [{ type: "text", text: "Fixed." }] },
      { type: "idle" },
    ])
    expect(turn).toEqual({ answer: "Looking.\n\nFixed.", lastPrompt: "fix it", compacted: false })
  })

  test("notices a compaction in the turn", () => {
    expect(lastTurn([{ type: "user", text: "go" }, { type: "compaction" }]).compacted).toBe(true)
  })
})

describe("skipReason", () => {
  const base: SkipInput = {
    enabled: true,
    visible: true,
    subagent: false,
    pendingPermissions: 0,
    pendingForms: 0,
    turn: { answer: "x".repeat(100), compacted: false },
    minAnswerChars: 80,
  }

  test("offers suggestions after a normal long answer", () => {
    expect(skipReason(base)).toBeUndefined()
  })

  test.each([
    [{ enabled: false }, "turned off"],
    [{ subagent: true }, "subagent session"],
    [{ visible: false }, "session not open in this terminal"],
    [{ pendingPermissions: 1 }, "a permission request is waiting"],
    [{ pendingForms: 1 }, "a form is waiting"],
    [{ turn: { answer: "x".repeat(100), compacted: true } }, "the turn compacted the session"],
    [{ turn: { answer: "ok", compacted: false } }, "the answer was short"],
  ] as const)("skips when %o", (change, reason) => {
    expect(skipReason({ ...base, ...change })).toBe(reason)
  })
})

describe("keyAction", () => {
  const key = (name: string, extra: Partial<Key> = {}): Key => ({
    name,
    sequence: name,
    ctrl: false,
    meta: false,
    option: false,
    shift: false,
    ...extra,
  })

  test("digits pick, zero dismisses", () => {
    expect(keyAction(key("1"))).toEqual({ kind: "pick", index: 0 })
    expect(keyAction(key("3"))).toEqual({ kind: "pick", index: 2 })
    expect(keyAction(key("0"))).toEqual({ kind: "dismiss" })
  })

  test("tab picks the top suggestion; shift+tab is left alone", () => {
    expect(keyAction(key("tab"))).toEqual({ kind: "pick", index: 0 })
    expect(keyAction(key("tab", { shift: true }))).toBeUndefined()
  })

  test("ignores other keys, other digits, modifiers and shifted digits", () => {
    expect(keyAction(key("4"))).toBeUndefined()
    expect(keyAction(key("a"))).toBeUndefined()
    expect(keyAction(key("1", { ctrl: true }))).toBeUndefined()
    expect(keyAction(key("1", { meta: true }))).toBeUndefined()
    expect(keyAction(key("1", { shift: true }))).toBeUndefined()
    expect(keyAction(key("!", { sequence: "!", shift: true }))).toBeUndefined()
  })
})
