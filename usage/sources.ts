/** Asks each provider's own CLI for an account's limits. Neither question calls a model. */
import { execFile, spawn } from "node:child_process"
import { tmpdir } from "node:os"
import {
  claudeEnv,
  parseAccount,
  parseCodexAccount,
  parseCodexLimits,
  parseLimits,
  parseReply,
  type Account,
  type ChatGPTLogin,
  type Limit,
} from "./usage"

export type Usage = { account?: Account; limits: Limit[]; notes: string[] }

const TIMEOUT_MS = 30_000

function claude(args: string[], dir: string | undefined, signal: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    const child = execFile(
      process.env.OPENCODE_CLAUDE_PATH || "claude",
      args,
      // Away from the project, so none of its Claude settings or hooks apply.
      { cwd: tmpdir(), env: claudeEnv(process.env, dir), signal, timeout: TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout) => {
        // A signed-out `auth status` and a failed /usage exit non-zero but still say why on stdout.
        if (!error || (typeof error.code === "number" && stdout.trim().startsWith("{"))) return resolve(stdout)
        if (error.code === "ENOENT") return reject(new Error("Claude Code isn't installed, or isn't on your PATH."))
        if (error.killed && !signal.aborted) return reject(new Error("Claude Code took too long to answer."))
        reject(new Error("Claude Code couldn't report its usage."))
      },
    )
    child.stdin?.end()
  })
}

/** The limits of the Claude account in `dir`, or of Claude Code's default account. */
export async function claudeUsage(dir: string | undefined, signal: AbortSignal): Promise<Usage> {
  const usage = claude(
    ["-p", "/usage", "--output-format", "json", "--no-session-persistence", "--strict-mcp-config"],
    dir,
    signal,
  )
  // The account is only a heading; its limits are worth showing without it.
  const status = claude(["auth", "status"], dir, signal).then(parseAccount, () => undefined)
  const [reply, account] = await Promise.all([usage, status])
  if (account?.signedIn === false) {
    const command = dir ? `CLAUDE_CONFIG_DIR="${dir}" claude auth login` : "claude auth login"
    throw new Error(`This account is signed out. Run this in a terminal:\n${command}`)
  }
  return { account, limits: parseLimits(parseReply(reply)), notes: [] }
}

/** Codex's answers to `methods`, in order, from one short-lived app server. */
function codex(methods: string[], signal: AbortSignal, dir?: string) {
  return new Promise<unknown[]>((resolve, reject) => {
    const env = dir ? { ...process.env, CODEX_HOME: dir } : process.env
    const child = spawn("codex", ["app-server"], { cwd: tmpdir(), stdio: ["pipe", "pipe", "ignore"], env })
    const answers = new Map<number, unknown>()
    let buffer = ""
    const finish = (settle: () => void) => {
      clearTimeout(timer)
      signal.removeEventListener("abort", abort)
      child.kill()
      settle()
    }
    const fail = (message: string) => finish(() => reject(new Error(message)))
    const abort = () => fail("Cancelled.")
    const timer = setTimeout(() => fail("Codex took too long to answer."), TIMEOUT_MS)
    const send = (message: object) => child.stdin.write(JSON.stringify(message) + "\n")
    const receive = (line: string) => {
      let message: { id?: unknown; result?: unknown; error?: { message?: unknown } }
      try {
        message = JSON.parse(line)
      } catch {
        return
      }
      if (typeof message.id !== "number" || (message.result === undefined && !message.error)) return
      if (message.id === 0) {
        if (message.error) return fail("Codex couldn't report its usage.")
        send({ method: "initialized" })
        methods.forEach((method, index) => send({ id: index + 1, method, params: {} }))
        return
      }
      // A signed-out account fails the limits but still answers who it is.
      answers.set(message.id, message.error ? undefined : message.result)
      if (answers.size === methods.length) finish(() => resolve(methods.map((_, index) => answers.get(index + 1))))
    }

    child.on("error", (error: NodeJS.ErrnoException) =>
      fail(
        error.code === "ENOENT"
          ? "ChatGPT limits come from the Codex CLI, which isn't installed, or isn't on your PATH."
          : "Codex couldn't report its usage.",
      ),
    )
    child.on("close", () => fail("Codex couldn't report its usage."))
    child.stdin.on("error", () => {}) // "close" reports it.
    child.stdout.setEncoding("utf8")
    child.stdout.on("data", (chunk: string) => {
      buffer += chunk
      const lines = buffer.split("\n")
      buffer = lines.pop()!
      lines.forEach(receive)
    })
    signal.addEventListener("abort", abort)
    if (signal.aborted) return abort()
    send({ id: 0, method: "initialize", params: { clientInfo: { name: "opencode-usage", version: "1.0.0" } } })
  })
}

export async function chatgptUsage(login: ChatGPTLogin, signal: AbortSignal): Promise<Usage> {
  const { email, dir, label } = login
  if (login.ambiguous) {
    throw new Error(`Set a separate codexHomes entry for ${label} (${login.id}) in cli.json. Email alone can't identify this workspace.`)
  }
  const [who, limits] = await codex(["account/read", "account/rateLimits/read"], signal, dir)
  const account = parseCodexAccount(who)
  const command = dir ? `CODEX_HOME='${dir.replaceAll("'", "'\\''")}' codex login` : "codex login"
  if (!account.signedIn) throw new Error(`Sign in to ${label} in a terminal:\n${command}`)
  if (email && account.name && email.toLowerCase() !== account.name.toLowerCase()) {
    throw new Error(
      `OpenCode uses ${email}, but the Codex CLI is signed in as ${account.name}. Sign in to ${label}:\n${command}`,
    )
  }
  if (limits === undefined) throw new Error("Codex couldn't report its usage.")
  const usage = parseCodexLimits(limits)
  const unsure = email ? [] : ["These are for the Codex CLI's account. OpenCode doesn't say which one it uses."]
  return { account, limits: usage.limits, notes: [...usage.notes, ...unsure] }
}
