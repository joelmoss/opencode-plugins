/**
 * Makes /usage show the plan limits of the account the selected model runs
 * on: a Claude account, picked by the model's `configDir` setting, or the
 * ChatGPT account OpenCode is signed in to.
 *
 * The figures come from the Claude Code and Codex CLIs, which answer without
 * calling a model (see sources.ts). The plugin uses no login or token itself.
 *
 * OpenCode's built-in /usage covers only OpenCode Console. This command takes
 * the built-in's ID at a higher priority while such a model is selected, so
 * there is always one /usage, and other models keep the built-in.
 */
import { Plugin, usePlugin } from "@opencode/plugin/tui"
import { useTerminalDimensions } from "@opentui/solid"
import { createSignal, For, Match, onCleanup, Show, Switch } from "solid-js"
import { chatgptUsage, claudeUsage, type Usage } from "./sources"
import { bar, configDir, pace, resetText, type Limit, type Segment, type Severity } from "./usage"

// OpenCode's medium dialog, and this one's padding on both sides.
const DIALOG_WIDTH = 60
const PADDING = 4

type State = { view: "loading" } | { view: "error"; message: string } | ({ view: "ready" } & Usage)

type Load = (signal: AbortSignal) => Promise<Usage>

/** OpenCode's active ChatGPT login. The email is missing from older logins. */
type ChatGPT = { email?: string }

function UsageDialog(props: { model: string; load: Load }) {
  const context = usePlugin()
  const theme = context.theme
  const terminal = useTerminalDimensions()
  const [state, setState] = createSignal<State>({ view: "loading" })
  const [busy, setBusy] = createSignal(false)
  let request: AbortController | undefined

  const refresh = async () => {
    request?.abort()
    const current = (request = new AbortController())
    setBusy(true)
    // Figures already on screen stay there until the new ones arrive.
    if (state().view !== "ready") setState({ view: "loading" })
    const next = await props.load(current.signal).then(
      (usage): State => ({ view: "ready", ...usage }),
      (error): State => ({ view: "error", message: error instanceof Error ? error.message : String(error) }),
    )
    if (current.signal.aborted) return
    setNow(Date.now())
    setState(next)
    setBusy(false)
  }
  onCleanup(() => request?.abort())
  void refresh()

  context.keymap.layer(() => ({
    mode: "global",
    priority: 100,
    commands: [{ bind: "r", title: "Refresh usage", run: () => void refresh() }],
  }))

  const ready = () => {
    const current = state()
    return current.view === "ready" ? current : undefined
  }
  const failed = () => {
    const current = state()
    return current.view === "error" ? current : undefined
  }
  const noteRows = () => {
    const notes = ready()?.notes.length ?? 0
    return notes === 0 ? 0 : notes + 1
  }
  const account = () => {
    const known = ready()?.account
    return [known?.name, known?.plan && `${known.plan} plan`].filter(Boolean).join(" · ")
  }
  // The dialog can stay open, so its countdowns and pins keep moving.
  const [now, setNow] = createSignal(Date.now())
  const clock = setInterval(() => setNow(Date.now()), 30_000)
  onCleanup(() => clearInterval(clock))

  const limits = () => ready()?.limits ?? []
  const rows = () => limits().reduce((sum, limit) => sum + (pace(limit, now()) ? 4 : 3), -1)
  // What is left under OpenCode's top margin (a quarter of the terminal), this
  // dialog's own seven rows and the notes.
  const room = () => Math.max(3, terminal().height - Math.floor(terminal().height / 4) - 7 - noteRows())
  // A list that scrolls gives its last two columns to a gap and the scrollbar.
  const listWidth = () => Math.min(DIALOG_WIDTH, terminal().width - 2) - PADDING - (rows() > room() ? 2 : 0)

  const fill = (severity: Severity) =>
    ({
      "on-pace": theme.text.feedback.success.base,
      warning: theme.text.feedback.warning.base,
      critical: theme.text.feedback.error.base,
    })[severity]

  const Row = (row: { limit: Limit; first: boolean }) => {
    // Past its reset, a limit's figures are the old window's.
    const over = () => row.limit.resetsAt !== undefined && row.limit.resetsAt <= now()
    const current = () => pace(row.limit, now())
    const resets = () => (row.limit.resetsAt === undefined ? row.limit.resets : resetText(row.limit.resetsAt, now()))
    const segments = () =>
      over() ? bar(0, undefined, listWidth()) : bar(row.limit.percent, current()?.elapsed, listWidth())
    const color = (kind: Segment["kind"]) =>
      kind === "used" ? fill(current()?.severity ?? "on-pace") : kind === "pin" ? theme.text.base : theme.border.base
    return (
      <box flexDirection="column" flexShrink={0} width={listWidth()} marginTop={row.first ? 0 : 1}>
        <box flexDirection="row" justifyContent="space-between">
          <text fg={theme.text.base} wrapMode="none">
            <b>{over() ? `${row.limit.name} reset` : `${row.limit.name} ${Math.round(row.limit.percent)}% used`}</b>
          </text>
          <Show when={!over() && resets()}>
            <text fg={theme.text.muted} wrapMode="none">
              {resets()}
            </text>
          </Show>
        </box>
        <text wrapMode="none">
          <For each={segments()}>{(part) => <span style={{ fg: color(part.kind) }}>{part.text}</span>}</For>
        </text>
        <Show when={current()}>
          <text fg={theme.text.muted} wrapMode="none">
            {over() ? "Nothing read since the reset" : current()?.caption}
          </text>
        </Show>
      </box>
    )
  }

  return (
    <box flexDirection="column" paddingLeft={2} paddingRight={2} paddingBottom={1} gap={1}>
      <box flexDirection="column">
        <box flexDirection="row" justifyContent="space-between">
          <text fg={theme.text.base}>
            <b>Usage</b>
          </text>
          <text fg={theme.text.muted} onMouseUp={() => context.ui.dialog.clear()}>
            esc
          </text>
        </box>
        <text fg={theme.text.muted} wrapMode="word">
          {account() || props.model}
        </text>
      </box>
      <Switch>
        <Match when={state().view === "loading"}>
          <text fg={theme.text.muted}>Loading…</text>
        </Match>
        <Match when={failed()}>
          {(error) => (
            <text fg={theme.text.feedback.error.base} wrapMode="word">
              {error().message}
            </text>
          )}
        </Match>
        <Match when={ready()}>
          {(usage) => (
            <Show
              when={usage().limits.length > 0}
              fallback={
                <text fg={theme.text.muted} wrapMode="word">
                  No plan limits were reported for this account.
                </text>
              }
            >
              <scrollbox focused height={Math.min(rows(), room())}>
                <For each={usage().limits}>{(limit, index) => <Row limit={limit} first={index() === 0} />}</For>
              </scrollbox>
            </Show>
          )}
        </Match>
      </Switch>
      <Show when={noteRows() > 0}>
        <box flexDirection="column" flexShrink={0}>
          <For each={ready()?.notes}>
            {(note) => (
              <text fg={theme.text.muted} wrapMode="word">
                {note}
              </text>
            )}
          </For>
        </box>
      </Show>
      <text fg={theme.text.muted} onMouseUp={() => void refresh()}>
        <Show when={!(busy() && ready())} fallback="Refreshing…">
          <span style={{ fg: theme.text.base }}>r</span> refresh
        </Show>
      </text>
    </box>
  )
}

export default Plugin.define({
  id: "usage",
  async setup(context) {
    const location = () => context.location ?? context.data.location.default()

    const [chatgpt, setChatGPT] = createSignal<ChatGPT | undefined>()
    const refreshLogin = async () => {
      try {
        const active = (await context.client.credential.list()).find(
          (item) => item.integrationID === "openai" && item.active,
        )
        // An API key has no plan. Keep only the email; the rest of a login is secret.
        const email = active?.value.type === "oauth" ? active.value.metadata?.email : undefined
        setChatGPT(active?.value.type === "oauth" ? { email: typeof email === "string" ? email : undefined } : undefined)
      } catch {
        // Keep the last known login.
      }
    }
    await refreshLogin()
    const stops = [
      context.data.on("credential.switched", refreshLogin),
      context.data.on("credential.updated", refreshLogin),
      context.data.on("integration.updated", refreshLogin),
    ]

    const covered = () => {
      const provider = context.ui.model.current()?.providerID
      return provider === "claude-agent" || (provider === "openai" && chatgpt() !== undefined)
    }

    const show = async () => {
      const selected = context.ui.model.current()
      if (!selected) return
      const at = location()
      // Without these the account is unknown, and guessing would show the wrong one.
      try {
        await Promise.all([context.data.location.model.sync(at), context.data.location.provider.sync(at)])
      } catch {
        context.ui.toast.show({ title: "Usage", message: "Couldn't read the selected model's account", variant: "warning" })
        return
      }
      const model = context.data.location.model
        .list(at)
        ?.find((item) => item.providerID === selected.providerID && item.id === selected.modelID)
      const provider = context.data.location.provider.list(at)?.find((item) => item.id === selected.providerID)
      const dir = configDir(model?.settings, provider?.settings)
      const load: Load =
        selected.providerID === "openai"
          ? (signal) => chatgptUsage(chatgpt()?.email, signal)
          : (signal) => claudeUsage(dir, signal)
      context.ui.dialog.show(() => <UsageDialog model={model?.name ?? selected.modelID} load={load} />)
    }

    context.keymap.layer(() => ({
      mode: "global",
      priority: 10,
      enabled: covered,
      commands: [
        {
          id: "usage.show",
          title: "View usage",
          group: "Agent",
          palette: true,
          slash: { name: "usage" },
          run: show,
        },
      ],
    }))

    return () => {
      for (const stop of stops) stop()
    }
  },
})
