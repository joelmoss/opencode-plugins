import { describe, expect, test } from "bun:test"
import {
  bar,
  pace,
  claudeEnv,
  chatgptLogin,
  configDir,
  parseAccount,
  parseCodexAccount,
  parseCodexLimits,
  parseLimits,
  parseReply,
  parseReset,
  resetText,
} from "./usage"

const home = "/home/me"
const now = Date.UTC(2026, 11, 15, 20, 35)

test("same-email workspaces need separate Codex homes, even after switching", () => {
  const logins = ["personal", "work"].map((id) => ({
    id, label: id, integrationID: "openai", active: id === "personal",
    value: { type: "oauth", metadata: { email: "me@example.org" } },
  }))
  const homes = { personal: "/personal", work: "/work" }
  expect(chatgptLogin(logins, homes)?.dir).toBe("/personal")
  expect(chatgptLogin(logins, undefined)?.ambiguous).toBe(true)
  for (const login of logins) login.active = !login.active
  expect(chatgptLogin(logins, homes)?.dir).toBe("/work")
  expect(chatgptLogin(logins, { personal: "/personal" })?.ambiguous).toBe(true)
})

describe("configDir", () => {
  test("uses the model's directory before its provider's", () => {
    expect(configDir({ configDir: "~/.claude-work" }, { configDir: "~/.claude-other" }, home)).toBe("/home/me/.claude-work")
    expect(configDir({}, { configDir: "~/.claude-other" }, home)).toBe("/home/me/.claude-other")
  })

  test("takes the first of several", () => {
    expect(configDir({ configDir: ["/a", "/b"] }, undefined, home)).toBe("/a")
  })

  test("is undefined for the default account", () => {
    expect(configDir(undefined, undefined, home)).toBeUndefined()
  })
})

describe("claudeEnv", () => {
  test("points Claude Code at the account's directory", () => {
    expect(claudeEnv({ PATH: "/bin" }, "/home/me/.claude-work", home)).toEqual({
      PATH: "/bin",
      CLAUDE_CONFIG_DIR: "/home/me/.claude-work",
    })
  })

  test("leaves the default directory unset", () => {
    expect(claudeEnv({ PATH: "/bin" }, "/home/me/.claude", home)).toEqual({ PATH: "/bin" })
  })

  test("still overrides a directory set in the environment", () => {
    expect(claudeEnv({ CLAUDE_CONFIG_DIR: "/x" }, "/home/me/.claude", home).CLAUDE_CONFIG_DIR).toBe("/home/me/.claude")
  })
})

describe("parseLimits", () => {
  test("reads the limits and leaves out the advice below them", () => {
    const text = [
      "You are currently using your subscription to power your Claude Code usage",
      "",
      "Current session: 6% used · 1h 18m of 5h · resets Dec 16 at 12am (Europe/London)",
      "Current week (all models): 31% used · day 3 of 7 · resets Dec 20 at 2pm (Europe/London)",
      "Current week (Fable): 0% used",
      "",
      "Last 24h · 2793 requests · 48 sessions",
      "  77%  Start fresh when you switch tasks · run /clear",
    ].join("\n")
    expect(parseLimits(text, now)).toEqual([
      { name: "Session", percent: 6, minutes: 300, resetsAt: Date.UTC(2026, 11, 16, 0) },
      { name: "Weekly", percent: 31, minutes: 10080, resetsAt: Date.UTC(2026, 11, 20, 14) },
      { name: "Weekly (Fable)", percent: 0, minutes: 10080 },
    ])
  })

  test("keeps the words of a name or reset it doesn't know", () => {
    expect(parseLimits("Current month: 5% used · resets soon", now)).toEqual([
      { name: "Current month", percent: 5, resets: "resets soon" },
    ])
  })

  test("finds none in an API key account's cost summary", () => {
    expect(parseLimits("Estimated cost:        $0.0000\nUsage:                 0 input, 0 output")).toEqual([])
  })
})

describe("parseReply", () => {
  test("returns the text", () => {
    expect(parseReply('{"is_error":false,"result":"ok"}')).toBe("ok")
  })

  test("throws what Claude Code said when it failed", () => {
    expect(() => parseReply('{"is_error":true,"result":"Rate limited"}')).toThrow("Rate limited")
    expect(() => parseReply("{}")).toThrow("no usage")
  })
})

describe("parseAccount", () => {
  test("names a team account by its organisation", () => {
    const status = { loggedIn: true, email: "me@example.com", orgName: "Acme", subscriptionType: "team" }
    expect(parseAccount(JSON.stringify(status))).toEqual({ name: "Acme", plan: "team", signedIn: true })
  })

  test("names a personal account by its email", () => {
    const status = { loggedIn: true, email: "me@example.com", orgName: "me@example.com's Organization", subscriptionType: "max" }
    expect(parseAccount(JSON.stringify(status)).name).toBe("me@example.com")
  })

  test("knows a signed-out account", () => {
    expect(parseAccount('{"loggedIn":false}').signedIn).toBe(false)
  })
})

describe("parseReset", () => {
  test("reads the time in its own time zone", () => {
    expect(parseReset("resets Dec 20 at 2:30pm (America/New_York)", now)).toBe(Date.UTC(2026, 11, 20, 19, 30))
    expect(parseReset("resets Jul 1 at 12am (Europe/London)", Date.UTC(2026, 5, 29))).toBe(Date.UTC(2026, 5, 30, 23))
  })

  test("uses the new offset just after a clock change", () => {
    // London leaves summer time on 25 October 2026 at 1am UTC.
    expect(parseReset("resets Oct 25 at 3am (Europe/London)", Date.UTC(2026, 9, 24))).toBe(Date.UTC(2026, 9, 25, 3))
  })

  test("takes January in December as next year's", () => {
    expect(parseReset("resets Jan 2 at 1am (UTC)", Date.UTC(2026, 11, 30))).toBe(Date.UTC(2027, 0, 2, 1))
  })

  test("gives up on other words and unknown time zones", () => {
    expect(parseReset("resets soon", now)).toBeUndefined()
    expect(parseReset("resets Dec 20 at 2pm (Nowhere/Here)", now)).toBeUndefined()
  })
})

describe("pace", () => {
  // Half of a five hour window has passed.
  const at = (percent: number) => pace({ name: "Session", percent, minutes: 300, resetsAt: now + 150 * 60_000 }, now)!

  test("says what is in reserve or deficit", () => {
    expect(at(42)).toEqual({ elapsed: 50, severity: "on-pace", caption: "8% in reserve · Lasts until reset" })
    expect(at(56).caption).toBe("6% in deficit · May run out before reset")
    expect(at(50.4).caption).toBe("On sustainable pace · Lasts until reset")
    expect(at(100).caption).toBe("Limit reached")
  })

  test("turns critical past 15 points, by the rounded figure", () => {
    expect([50.4, 51, 65.4, 65.6, 100].map((percent) => at(percent).severity)).toEqual([
      "on-pace",
      "warning",
      "warning",
      "critical",
      "critical",
    ])
  })

  test("needs a window and a reset", () => {
    expect(pace({ name: "Weekly", percent: 0, minutes: 10080 }, now)).toBeUndefined()
    expect(pace({ name: "Current month", percent: 5, resetsAt: now }, now)).toBeUndefined()
  })
})

describe("resetText", () => {
  const after = (minutes: number) => resetText(now + minutes * 60_000, now)

  test("uses at most two units and rounds up", () => {
    expect([1550, 207, 60, 0.2, 0].map(after)).toEqual([
      "Resets in 1d 1h",
      "Resets in 3h 27m",
      "Resets in 1h",
      "Resets in 1m",
      "Resets now",
    ])
  })
})

describe("bar", () => {
  // Used and track differ only in colour, so draw the track as a thin line here.
  const draw = (percent: number, elapsed?: number) =>
    bar(percent, elapsed, 10)
      .map((part) => (part.kind === "track" ? part.text.replaceAll("▄", "─") : part.text))
      .join("")

  test("fills in proportion", () => {
    expect(draw(30)).toBe("▄▄▄───────")
  })

  test("pins the pace on the track or the fill, and keeps it inside", () => {
    expect(draw(30, 50)).toBe("▄▄▄──┃────")
    expect(draw(80, 50)).toBe("▄▄▄▄▄┃▄▄──")
    expect(draw(0, 0)).toBe("┃─────────")
    expect(draw(30, 100)).toBe("▄▄▄──────┃")
  })

  test("shows any use, and fills only at the limit", () => {
    expect([0, 1, 99, 100, 120].map((percent) => draw(percent).split("▄").length - 1)).toEqual([0, 1, 9, 10, 10])
  })
})

describe("parseCodexAccount", () => {
  test("reads a ChatGPT login", () => {
    const result = { account: { type: "chatgpt", email: "me@example.com", planType: "pro" } }
    expect(parseCodexAccount(result)).toEqual({ name: "me@example.com", plan: "pro", signedIn: true })
  })

  test("counts an API key or no account as signed out", () => {
    expect(parseCodexAccount({ account: { type: "apiKey" } }).signedIn).toBe(false)
    expect(parseCodexAccount({ account: null }).signedIn).toBe(false)
  })
})

describe("parseCodexLimits", () => {
  const resetsAt = Date.UTC(2026, 11, 20, 14, 0) / 1000
  const main = {
    limitName: null,
    primary: { usedPercent: 12, windowDurationMins: 300, resetsAt },
    secondary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: null },
    credits: { hasCredits: true, unlimited: false, balance: "1163.23" },
  }

  test("reads both windows, credits and resets", () => {
    expect(parseCodexLimits({ rateLimits: main, rateLimitResetCredits: { availableCount: 1 } })).toEqual({
      limits: [
        { name: "Session", percent: 12, minutes: 300, resetsAt: resetsAt * 1000 },
        { name: "Weekly", percent: 40, minutes: 10080 },
      ],
      notes: ["1,163 credits left", "1 limit reset available"],
    })
  })

  test("names the limits of other models, without repeating the main one", () => {
    const spark = { limitName: "Spark", primary: { usedPercent: 5, windowDurationMins: 1440 }, secondary: null }
    const { limits } = parseCodexLimits({ rateLimits: main, rateLimitsByLimitId: { codex: main, spark } })
    expect(limits.map((limit) => limit.name)).toEqual(["Session", "Weekly", "1d window (Spark)"])
  })

  test("finds none in an empty reply", () => {
    expect(parseCodexLimits({ rateLimits: { primary: null, credits: null } })).toEqual({ limits: [], notes: [] })
  })
})
