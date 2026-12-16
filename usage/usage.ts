/** The parts of the usage plugin that need no OpenCode: which account, and what Claude Code said about it. */
import { homedir } from "node:os"
import { join, resolve } from "node:path"

export type Limit = {
  name: string
  percent: number
  /** How long the limit's window is. */
  minutes?: number
  /** When the window resets, in milliseconds since the epoch. */
  resetsAt?: number
  /** The CLI's own words for the reset, for when they couldn't be read as a time. */
  resets?: string
}

export type Account = { name?: string; workspace?: string; plan?: string; signedIn: boolean }

type Settings = { readonly [key: string]: unknown } | undefined

type Login = {
  id: string
  label: string
  integrationID: string
  active: boolean
  value: { type: string; metadata?: Settings }
}

export type ChatGPTLogin = { id: string; label: string; email?: string; dir?: string; ambiguous: boolean }

export function chatgptLogin(credentials: readonly Login[], homes: unknown): ChatGPTLogin | undefined {
  const logins = credentials.filter((item) => item.integrationID === "openai" && item.value.type === "oauth")
  const active = logins.find((item) => item.active)
  if (!active) return
  const address = (item: Login) => {
    const email = item.value.metadata?.email
    return typeof email === "string" ? email.toLowerCase() : undefined
  }
  const email = address(active)
  const paths = new Map(Object.entries(homes && typeof homes === "object" ? homes : {}))
  const directory = (item: Login) => {
    const path = paths.get(item.id)
    if (typeof path === "string" && (path.startsWith("/") || path.startsWith("~/"))) {
      return resolve(path.startsWith("~/") ? join(homedir(), path.slice(2)) : path)
    }
  }
  const dir = directory(active)
  const ambiguous = logins.some((other) => {
    const otherEmail = address(other)
    if (other === active || (email && otherEmail && otherEmail !== email)) return false
    return !dir || dir === directory(other)
  })
  return { id: active.id, label: active.label, email, dir, ambiguous }
}

/**
 * The Claude config directory a model runs with, found the way OpenCode finds
 * it: the model's own setting, then its provider's. Undefined means Claude
 * Code's default account.
 */
export function configDir(model: Settings, provider: Settings, home = homedir()): string | undefined {
  const setting = model?.configDir ?? provider?.configDir
  const first = (Array.isArray(setting) ? setting : [setting]).find((value) => typeof value === "string")
  if (first === undefined) return undefined
  return resolve(first.startsWith("~/") ? join(home, first.slice(2)) : first)
}

/**
 * The environment to run Claude Code in. Setting CLAUDE_CONFIG_DIR to the
 * default directory makes Claude Code look for a different login than leaving
 * it unset, so OpenCode leaves it unset, and so does this.
 */
export function claudeEnv(env: NodeJS.ProcessEnv, dir: string | undefined, home = homedir()): NodeJS.ProcessEnv {
  if (dir === undefined) return env
  if (dir === join(home, ".claude") && env.CLAUDE_CONFIG_DIR === undefined) return env
  return { ...env, CLAUDE_CONFIG_DIR: dir }
}

// "Current week (all models): 31% used · day 3 of 7 · resets Dec 20 at 2pm (Europe/London)"
const LIMIT = /^(.+?): (\d+(?:\.\d+)?)% used\b(.*)$/

const FIVE_HOURS = 5 * 60
const WEEK = 7 * 24 * 60

/** The limits in the text of Claude Code's /usage, in its order. */
export function parseLimits(text: string, now = Date.now()): Limit[] {
  return text.split("\n").flatMap((line) => {
    const match = LIMIT.exec(line.trim())
    if (!match) return []
    const resets = match[3]!
      .split(" · ")
      .map((part) => part.trim())
      .find((part) => part.startsWith("resets "))
    const resetsAt = resets && parseReset(resets, now)
    const window = claudeWindow(match[1]!)
    return [{ ...window, percent: Number(match[2]), ...(resetsAt ? { resetsAt } : resets ? { resets } : {}) }]
  })
}

/** "Current week (Fable)" is "Weekly (Fable)". A name that isn't known keeps its words and gets no pace. */
function claudeWindow(name: string): { name: string; minutes?: number } {
  if (name === "Current session") return { name: "Session", minutes: FIVE_HOURS }
  const week = /^Current week(?: \((.+)\))?$/.exec(name)
  if (!week) return { name }
  return { name: !week[1] || week[1] === "all models" ? "Weekly" : `Weekly (${week[1]})`, minutes: WEEK }
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
const RESET = /^resets ([A-Z][a-z]{2}) (\d{1,2}) at (\d{1,2})(?::(\d{2}))?(am|pm) \((.+)\)$/
const DAY_MS = 24 * 60 * 60_000

/** The time in "resets Dec 20 at 2:30pm (Europe/London)", or undefined. */
export function parseReset(text: string, now: number): number | undefined {
  const match = RESET.exec(text)
  const month = MONTHS.indexOf(match?.[1] ?? "")
  if (!match || month < 0) return undefined
  const hour = (Number(match[3]) % 12) + (match[5] === "pm" ? 12 : 0)
  const at = (year: number) => zonedTime(Date.UTC(year, month, Number(match[2]), hour, Number(match[4] ?? 0)), match[6]!)
  try {
    // There is no year. A reset is never long past, so one that seems to be is next year's.
    const year = new Date(now).getUTCFullYear()
    const time = at(year)
    return time < now - 30 * DAY_MS ? at(year + 1) : time
  } catch {
    return undefined // A time zone this machine doesn't know.
  }
}

/** The moment clocks in `timeZone` show what `wall` reads as in UTC. */
function zonedTime(wall: number, timeZone: string): number {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  })
  const offset = (time: number) => {
    const parts = Object.fromEntries(format.formatToParts(time).map((part) => [part.type, Number(part.value)]))
    return Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour!, parts.minute!) - time
  }
  // The offset at the first guess can be the one before a clock change, so look again from there.
  return wall - offset(wall - offset(wall))
}

/** The text of `claude -p /usage --output-format json`. Throws when the reply isn't one. */
export function parseReply(stdout: string): string {
  const reply = JSON.parse(stdout) as { is_error?: unknown; result?: unknown }
  if (typeof reply.result !== "string") throw new Error("Claude Code gave no usage.")
  if (reply.is_error) throw new Error(reply.result)
  return reply.result
}

/** The account in `claude auth status`. */
export function parseAccount(stdout: string): Account {
  const status = JSON.parse(stdout) as Record<string, unknown>
  const text = (key: string) => (typeof status[key] === "string" && status[key] ? (status[key] as string) : undefined)
  const email = text("email")
  const org = text("orgName")
  // A personal account's organisation is only its email address again.
  const name = org && !(email && org.startsWith(email)) ? org : (email ?? org)
  return { name, plan: text("subscriptionType"), signedIn: status.loggedIn === true }
}

export type Severity = "on-pace" | "warning" | "critical"

export type Pace = {
  /** How much of the window has passed, 0 to 100: where steady use would be by now. */
  elapsed: number
  severity: Severity
  caption: string
}

/**
 * How a limit's use compares with steady use that would last exactly until its
 * reset. The same rules and words as Workroom's usage popover.
 */
export function pace(limit: Limit, now: number): Pace | undefined {
  if (!limit.minutes || limit.resetsAt === undefined) return undefined
  const left = (limit.resetsAt - now) / (limit.minutes * 60_000)
  const elapsed = Math.min(Math.max(1 - left, 0), 1) * 100
  if (limit.percent >= 100) return { elapsed, severity: "critical", caption: "Limit reached" }
  // Everything goes by the rounded figure, the one on screen.
  const points = Math.round(limit.percent - elapsed)
  const severity = points > 15 ? "critical" : points > 0 ? "warning" : "on-pace"
  const figure = points > 0 ? `${points}% in deficit` : points < 0 ? `${-points}% in reserve` : "On sustainable pace"
  return { elapsed, severity, caption: `${figure} · ${points > 0 ? "May run out before reset" : "Lasts until reset"}` }
}

/** "Resets in 4d 17h", in at most two units, rounded up so it never says 0m. */
export function resetText(resetsAt: number, now: number): string {
  const minutes = Math.ceil((resetsAt - now) / 60_000)
  if (minutes <= 0) return "Resets now"
  const units = [
    [Math.floor(minutes / 1440), "d"],
    [Math.floor((minutes % 1440) / 60), "h"],
    [minutes % 60, "m"],
  ] as const
  const parts = units.filter(([count]) => count > 0).map(([count, unit]) => `${count}${unit}`)
  return `Resets in ${parts.slice(0, 2).join(" ")}`
}

export type Segment = { kind: "used" | "track" | "pin"; text: string }

/**
 * A bar `width` cells wide, with a pin at `elapsed` when there is one. Any use
 * at all shows, and only a reached limit fills it.
 */
export function bar(percent: number, elapsed: number | undefined, width: number): Segment[] {
  const share = Math.round((Math.min(percent, 100) / 100) * width)
  const used = percent <= 0 ? 0 : percent >= 100 ? width : Math.min(Math.max(share, 1), width - 1)
  const pin = elapsed === undefined ? -1 : Math.min(Math.floor((elapsed / 100) * width), width - 1)
  const segments: Segment[] = []
  for (let cell = 0; cell < width; cell++) {
    const kind = cell === pin ? "pin" : cell < used ? "used" : "track"
    const last = segments.at(-1)
    const text = kind === "pin" ? "┃" : "▄"
    if (last?.kind === kind) last.text += text
    else segments.push({ kind, text })
  }
  return segments
}

type Fields = Record<string, unknown>
const fields = (value: unknown): Fields | undefined =>
  typeof value === "object" && value !== null ? (value as Fields) : undefined

/** The account in Codex's `account/read`. Only a ChatGPT login has plan limits. */
export function parseCodexAccount(result: unknown): Account {
  const account = fields(fields(result)?.account)
  const text = (key: string) => (typeof account?.[key] === "string" ? (account[key] as string) : undefined)
  return {
    name: text("email"),
    workspace: text("workspaceName")?.trim() || undefined,
    plan: text("planType"),
    signedIn: account?.type === "chatgpt",
  }
}

/** A limit's name from how long its window is. */
function windowName(minutes: number | undefined): string {
  if (minutes === undefined) return "Limit"
  if (minutes === FIVE_HOURS) return "Session"
  if (minutes === WEEK) return "Weekly"
  if (minutes % 1440 === 0) return `${minutes / 1440}d window`
  return minutes % 60 === 0 ? `${minutes / 60}h window` : `${minutes}m window`
}

/** The limits in Codex's `account/rateLimits/read`, and what else is left to spend. */
export function parseCodexLimits(result: unknown): { limits: Limit[]; notes: string[] } {
  const reply = fields(result)
  const main = fields(reply?.rateLimits)
  const byID = Object.values(fields(reply?.rateLimitsByLimitId) ?? {})
  const groups = byID.length > 0 ? byID : [main]
  const limits = groups.flatMap((value) => {
    const group = fields(value)
    return [group?.primary, group?.secondary].flatMap((item) => {
      const window = fields(item)
      if (typeof window?.usedPercent !== "number") return []
      const length = window.windowDurationMins
      const minutes = typeof length === "number" && length > 0 ? length : undefined
      const name = windowName(minutes)
      return [
        {
          name: typeof group?.limitName === "string" && group.limitName ? `${name} (${group.limitName})` : name,
          percent: window.usedPercent,
          ...(minutes ? { minutes } : {}),
          ...(typeof window.resetsAt === "number" ? { resetsAt: window.resetsAt * 1000 } : {}),
        },
      ]
    })
  })

  const notes: string[] = []
  const credits = fields(main?.credits)
  if (credits?.unlimited === true) notes.push("Unlimited credits")
  else if (credits?.hasCredits === true && Number.isFinite(Number(credits.balance ?? NaN))) {
    notes.push(`${Math.floor(Number(credits.balance)).toLocaleString("en-US")} credits left`)
  }
  const resets = fields(reply?.rateLimitResetCredits)?.availableCount
  if (typeof resets === "number" && resets > 0) notes.push(`${resets} limit reset${resets === 1 ? "" : "s"} available`)
  return { limits, notes }
}
