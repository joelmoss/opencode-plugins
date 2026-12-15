/**
 * After each turn, suggests up to three next prompts above the prompt box,
 * best first. From an empty prompt box, 1, 2 or 3 (or a click) puts one in
 * as a draft to edit and send yourself; Tab puts in the first, and further
 * Tabs swap the draft for the next; 0 dismisses. The list stays until the
 * prompt is sent, so you can change your mind. The plugin never sends.
 *
 * The suggestions come from session.generate: a one-off reply with the
 * session's full context, model and prompt cache, which adds nothing to the
 * session's history and fires no execution events.
 */
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { Plugin } from "@opencode/plugin/tui"
import type { EditBufferRenderable, KeyEvent } from "@opentui/core"
import { createEffect, createSignal, For, onCleanup, Show } from "solid-js"
import {
  buildPrompt,
  invocableList,
  keyAction,
  lastTurn,
  parseSuggestions,
  skipReason,
  type Invocable,
  type Suggestion,
  type TurnMessage,
} from "./suggest"

// Capture this at load time: a later update may change the files under a running terminal.
const buildID = (() => {
  try {
    return createHash("sha256")
      .update(readFileSync(new URL("./tui.tsx", import.meta.url)))
      .update(readFileSync(new URL("./suggest.ts", import.meta.url)))
      .digest("hex")
      .slice(0, 12)
  } catch {
    return "unavailable"
  }
})()

type View = "hidden" | "loading" | "offer"

type Entry = {
  view: View
  /** The last suggestions, kept after hiding so /next can bring them back. */
  items: Suggestion[]
  /** Bumped by every turn and every hide; a reply for an older token is dropped. */
  token: number
}

type Status = {
  at?: number
  sessionID?: string
  outcome?: string
  ms?: number
  tokens?: { input: number; output: number; cacheRead: number; cacheWrite: number }
  cost?: number
}

/** The session's commands and skills: for the model to choose from, and to check its choices against. */
type Invocables = { items: Invocable[]; names: Set<string>; skills: Set<string> }

export default Plugin.define({
  id: "next-steps",
  async setup(context) {
    const minAnswerChars = typeof context.options.minAnswerChars === "number" ? context.options.minAnswerChars : 80
    const suggestSkills = context.options.suggestSkills !== false
    const timeoutMs = typeof context.options.timeoutMs === "number" ? context.options.timeoutMs : 20_000

    const [settings, updateSettings] = context.storage.store("settings", { initial: { enabled: true } })
    // Memory storage survives plugin reloads, so a reload keeps what is on screen.
    const [state, updateState] = context.storage.memory("state", {
      initial: {
        sessions: {} as Record<string, Entry>,
        status: {} as Status,
        generation: 0,
      },
    })
    // Memory storage is shared with earlier loads of this plugin. Each load
    // claims the next generation, so anything an earlier load left running
    // can tell it has been replaced.
    const generation = (state.generation ?? 0) + 1
    updateState((draft) => void (draft.generation = generation))
    const inflight = new Map<string, AbortController>()
    // The suggestion last put into the prompt box, and the editor it went
    // into. The list marks it.
    type Choice = { sessionID: string; index: number; editor: EditBufferRenderable }
    const [choice, setChoice] = createSignal<Choice | undefined>()
    // The draft is still exactly the suggestion we put there, so swapping it
    // for another can't lose anything the person typed.
    const intact = (active: Choice) => {
      const item = entry(active.sessionID)?.items[active.index]
      return (
        item !== undefined &&
        !active.editor.isDestroyed &&
        context.renderer.currentFocusedEditor === active.editor &&
        active.editor.plainText === item.prompt
      )
    }

    // Whether the prompt is in shell mode ("!"), kept current by a footer slot
    // below. The prompt box has the keyboard when no dialog, palette or
    // autocomplete is open (OpenCode's "base" input mode) and it isn't in
    // shell mode.
    const [shellMode, setShellMode] = createSignal(false)
    const promptReady = () => context.keymap.mode.current() === "base" && !shellMode()

    // A reload loses the request that was loading; don't leave its line behind.
    updateState((draft) => {
      for (const entry of Object.values(draft.sessions)) if (entry.view === "loading") entry.view = "hidden"
    })

    const entry = (sessionID: string): Entry | undefined => state.sessions[sessionID]
    const setEntry = (sessionID: string, change: (entry: Entry) => void) =>
      updateState((draft) => {
        const current = (draft.sessions[sessionID] ??= { view: "hidden", items: [], token: 0 })
        change(current)
      })
    const setView = (sessionID: string, view: View) => setEntry(sessionID, (current) => void (current.view = view))
    const setStatus = (status: Status) => updateState((draft) => void (draft.status = { at: Date.now(), ...status }))
    const toast = (message: string, variant?: "warning") =>
      context.ui.toast.show({ title: "Next steps", message, variant })

    const currentSessionID = () => {
      const route = context.ui.router.current()
      return route.type === "session" ? route.sessionID : undefined
    }
    const visible = (sessionID: string) =>
      currentSessionID() === sessionID ||
      (context.ui.tabs.enabled() && context.ui.tabs.list().some((tab) => tab.sessionID === sessionID))

    const locationOf = (sessionID: string) => {
      const directory = context.data.session.get(sessionID)?.location.directory
      return directory ? { directory } : (context.location ?? context.data.location.default())
    }

    const invocables = async (sessionID: string): Promise<Invocables | null> => {
      const location = locationOf(sessionID)
      try {
        await Promise.all([
          context.data.location.command.list(location) ? undefined : context.data.location.command.sync(location),
          context.data.location.skill.list(location) ? undefined : context.data.location.skill.sync(location),
        ])
      } catch {
        return null
      }
      const commands = context.data.location.command.list(location)
      const skills = context.data.location.skill.list(location)
      if (!commands || !skills) return null
      const items = [...commands, ...skills.map(({ id, description }) => ({ name: id, description, skill: true }))]
      return {
        items,
        names: new Set(commands.map((command) => command.name)),
        skills: new Set(skills.map((skill) => skill.id)),
      }
    }

    // Hide, and stop any request in flight. Bumping the token also stops a
    // request that hasn't started yet, so a hidden list can't come back for
    // an old turn. The items stay for /next.
    const hide = (sessionID: string) => {
      if (!entry(sessionID)) return
      inflight.get(sessionID)?.abort()
      inflight.delete(sessionID)
      if (choice()?.sessionID === sessionID) setChoice(undefined)
      setEntry(sessionID, (current) => {
        current.token++
        current.view = "hidden"
      })
    }

    const suggest = async (sessionID: string) => {
      // Every terminal hears every session's turns. Ones this terminal will
      // never show are dropped before anything is read or recorded.
      const session = context.data.session.get(sessionID)
      const shown = !session?.parentID && visible(sessionID)
      if (!shown && !entry(sessionID)) return
      inflight.get(sessionID)?.abort()
      const token = (entry(sessionID)?.token ?? 0) + 1
      // A new turn: the last turn's suggestions are out of date, even for /next.
      setEntry(sessionID, (current) => {
        current.token = token
        current.view = "hidden"
        current.items = []
      })
      if (!shown) return
      if (!settings.enabled) {
        setStatus({ sessionID, outcome: "skipped: turned off" })
        return
      }
      let messages: TurnMessage[] = []
      let pendingPermissions = 0
      let pendingForms = 0
      try {
        await Promise.all([
          context.data.session.message.sync(sessionID),
          context.data.session.permission.sync(sessionID),
          context.data.session.form.sync(sessionID),
        ])
        messages = context.data.session.message.list(sessionID) as TurnMessage[]
        pendingPermissions = context.data.session.permission.list(sessionID)?.length ?? 0
        pendingForms = context.data.session.form.list(sessionID)?.length ?? 0
      } catch (error) {
        setStatus({ sessionID, outcome: `could not read the session: ${String(error)}` })
        return
      }
      const turn = lastTurn(messages)
      const reason = skipReason({
        enabled: settings.enabled,
        visible: visible(sessionID),
        subagent: Boolean(session?.parentID),
        pendingPermissions,
        pendingForms,
        turn,
        minAnswerChars,
      })
      if (reason) {
        setStatus({ sessionID, outcome: `skipped: ${reason}` })
        return
      }
      // Another turn may have started, or the list been hidden, while we read.
      if (entry(sessionID)?.token !== token) return

      const controller = new AbortController()
      // Kept apart from the controller, so a timeout can be told from a
      // cancel however the client reports either.
      const timeout = AbortSignal.timeout(timeoutMs)
      inflight.set(sessionID, controller)
      setView(sessionID, "loading")
      const started = Date.now()
      try {
        const known = await invocables(sessionID)
        const location = locationOf(sessionID)
        await context.data.location.vcs.sync(location).catch(() => undefined)
        const branch = context.data.location.vcs.info(location)?.branch
        const reply = await context.client.session.generate(
          {
            sessionID,
            prompt: buildPrompt({
              agent: session?.agent,
              branch: branch?.current,
              defaultBranch: branch?.default,
              invocables: suggestSkills && known ? invocableList(known.items) : "",
            }),
          },
          { signal: AbortSignal.any([controller.signal, timeout]) },
        )
        const items = parseSuggestions(reply.text, {
          known: known?.names ?? new Set<string>(),
          skills: suggestSkills ? known?.skills : undefined,
          lastPrompt: turn.lastPrompt,
        })
        if (entry(sessionID)?.token !== token || controller.signal.aborted) return
        setStatus({
          sessionID,
          outcome: items.length === 0 ? "no suggestions" : `${items.length} suggestion${items.length === 1 ? "" : "s"}`,
          ms: Date.now() - started,
          tokens: {
            input: reply.tokens.input,
            output: reply.tokens.output,
            cacheRead: reply.tokens.cache.read,
            cacheWrite: reply.tokens.cache.write,
          },
          cost: Number(reply.cost),
        })
        setEntry(sessionID, (current) => {
          current.view = items.length === 0 ? "hidden" : "offer"
          if (items.length > 0) current.items = items
        })
      } catch (error) {
        // Cancelled by a new turn or a hide: nothing went wrong.
        if (controller.signal.aborted) return
        const timedOut = timeout.aborted
        if (entry(sessionID)?.token === token) setView(sessionID, "hidden")
        setStatus({ sessionID, outcome: timedOut ? `timed out after ${timeoutMs} ms` : `failed: ${String(error)}` })
        toast(timedOut ? "Couldn't load next steps (timed out)" : "Couldn't load next steps", "warning")
      } finally {
        if (inflight.get(sessionID) === controller) inflight.delete(sessionID)
      }
    }

    // Puts a suggestion into the prompt box as a draft. The plugin API has no
    // call for writing to the prompt, so this writes to the focused text
    // editor, which is the prompt box while the list is showing. It fills an
    // empty prompt box or swaps a suggestion we put there that is unedited,
    // and never touches text you wrote. The list stays up until the prompt is
    // sent, so you can change your mind.
    const fill = (sessionID: string, index: number) => {
      const item = entry(sessionID)?.items[index]
      if (!item || currentSessionID() !== sessionID) return
      if (!promptReady()) {
        if (shellMode()) toast("Leave shell mode to use a suggestion.")
        return
      }
      const active = choice()
      if (active?.sessionID === sessionID && intact(active)) {
        active.editor.setText(item.prompt)
        active.editor.gotoBufferEnd()
        setChoice({ ...active, index })
        return
      }
      const editor = context.renderer.currentFocusedEditor
      if (!editor) {
        toast("The prompt box isn't focused. Click it, then pick the suggestion again.", "warning")
        return
      }
      // Never add to text you wrote yourself.
      if (editor.plainText.trim() !== "") {
        toast("The prompt box has your own text. Clear it to use a suggestion.")
        return
      }
      editor.setText(item.prompt)
      editor.gotoBufferEnd()
      setChoice({ sessionID, index, editor })
    }

    const reopen = (sessionID: string) => {
      const items = entry(sessionID)?.items ?? []
      if (items.length === 0) {
        toast("No suggestions for the last turn")
        return
      }
      setView(sessionID, "offer")
    }

    const describeStatus = () => {
      const status = state.status
      const onOff = `Suggestions are ${settings.enabled ? "on" : "off (/next-on turns them on)"}.`
      const lines = [`Build: ${buildID}`]
      if (!status.at) return [...lines, "Nothing has run yet.", onOff].join("\n")
      lines.push(`${new Date(status.at).toLocaleTimeString()}: ${status.outcome ?? "unknown"}`)
      if (status.ms !== undefined) lines.push(`Took ${(status.ms / 1000).toFixed(1)} s`)
      if (status.tokens) {
        const t = status.tokens
        lines.push(`Tokens: ${t.input} in, ${t.output} out, ${t.cacheRead} cache read, ${t.cacheWrite} cache write`)
      }
      if (status.cost !== undefined) lines.push(`Cost: $${status.cost.toFixed(4)}`)
      lines.push(onOff)
      return lines.join("\n")
    }

    // Keys pick only while the list is showing, the prompt box has the
    // keyboard (OpenCode's "base" input mode: no dialog or autocomplete open),
    // and the prompt box is empty. With a draft in it, keys type as usual,
    // except that Tab swaps a still-unedited suggestion for the next one.
    // Global key listeners run before the prompt box, so a handled key never
    // reaches it.
    const onKey = (key: KeyEvent) => {
      // A listener left behind by an earlier load of this plugin steps aside.
      if (state.generation !== generation) {
        context.renderer.keyInput.off("keypress", onKey)
        return
      }
      if (key.eventType !== "press") return
      const action = keyAction(key)
      if (!action) return
      const sessionID = currentSessionID()
      const items = sessionID ? entry(sessionID)?.items : undefined
      if (!sessionID || !items || entry(sessionID)?.view !== "offer") return
      if (!promptReady()) return
      const editor = context.renderer.currentFocusedEditor
      if (!editor) return

      let take: () => void
      if (editor.plainText.trim() === "") {
        if (action.kind === "pick" && action.index >= items.length) return
        take = action.kind === "dismiss" ? () => hide(sessionID) : () => fill(sessionID, action.index)
      } else {
        const active = choice()
        if (key.name !== "tab" || active?.sessionID !== sessionID || !intact(active)) return
        take = () => fill(sessionID, (active.index + 1) % items.length)
      }
      key.preventDefault()
      key.stopPropagation()
      take()
    }
    context.renderer.keyInput.on("keypress", onKey)

    const setEnabled = async (enabled: boolean) => {
      await updateSettings((draft) => void (draft.enabled = enabled))
      if (!enabled) for (const id of Object.keys(state.sessions)) hide(id)
      toast(enabled ? "Suggestions on" : "Suggestions off. /next-on turns them back on.")
    }

    // Separate commands without arguments, so each runs on a single Enter.
    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "next-steps.show",
          title: "Show next steps again",
          group: "Next steps",
          palette: true,
          slash: { name: "next" },
          run: () => {
            const sessionID = currentSessionID()
            if (sessionID) reopen(sessionID)
            else toast("Open a session first")
          },
        },
        {
          id: "next-steps.on",
          title: "Turn next steps on",
          group: "Next steps",
          palette: true,
          slash: { name: "next-on" },
          enabled: () => !settings.enabled,
          run: () => setEnabled(true),
        },
        {
          id: "next-steps.off",
          title: "Turn next steps off",
          group: "Next steps",
          palette: true,
          slash: { name: "next-off" },
          enabled: () => settings.enabled,
          run: () => setEnabled(false),
        },
        {
          id: "next-steps.status",
          title: "Next steps status",
          group: "Next steps",
          palette: true,
          slash: { name: "next-status" },
          run: async () => {
            await context.ui.dialog.alert({ title: "Next steps", message: describeStatus() })
          },
        },
      ],
    }))

    const stops = [
      context.data.on("session.execution.succeeded", (event) => void suggest(event.data.sessionID)),
      context.data.on("session.execution.started", (event) => hide(event.data.sessionID)),
      context.data.on("session.execution.failed", (event) => hide(event.data.sessionID)),
      context.data.on("session.execution.interrupted", (event) => hide(event.data.sessionID)),
      context.data.on("session.compaction.started", (event) => hide(event.data.sessionID)),
      context.data.on("permission.asked", (event) => hide(event.data.sessionID)),
      context.data.on("form.created", (event) => hide(event.data.form.sessionID)),
    ]

    const theme = context.theme
    const Row = (props: { sessionID: string; index: number; item: Suggestion }) => {
      const [hovered, setHovered] = createSignal(false)
      // The suggestion now in the prompt box.
      const current = () => choice()?.sessionID === props.sessionID && choice()?.index === props.index
      return (
        <box
          flexDirection="row"
          onMouseOver={() => setHovered(true)}
          onMouseOut={() => setHovered(false)}
          onMouseUp={() => fill(props.sessionID, props.index)}
        >
          <text fg={theme.text.action.primary.state({ hovered: hovered() || current() })} wrapMode="none">
            {`  ${current() ? "›" : " "}${props.index + 1}. `}
          </text>
          <text fg={hovered() || current() ? theme.text.base : theme.text.muted} wrapMode="none">
            {props.item.label}
          </text>
        </box>
      )
    }

    // The prompt's shell mode ("!") isn't a keymap mode, but the footer slot
    // is told about it. This draws nothing; it only keeps shellMode current.
    const stopModeSlot = context.ui.slot({
      append: "prompt.footer.status",
      render: (input) => {
        createEffect(() => setShellMode(input.mode === "shell"))
        onCleanup(() => setShellMode(false))
        return null
      },
    })

    const stopSlot = context.ui.slot({
      append: "session.composer.top",
      // Same frame while loading and when offering, so nothing jumps when the
      // suggestions arrive: a rule, a title, the list, then a blank line.
      render: ({ sessionID }) => (
        <Show when={state.sessions[sessionID]?.view !== "hidden" && state.sessions[sessionID]}>
          <box flexDirection="column" border={["top"]} borderColor={theme.border.base} paddingBottom={1}>
            <text fg={theme.text.muted} wrapMode="none">
              {" Next steps..."}
            </text>
            <Show when={state.sessions[sessionID]?.view === "offer"}>
              <For each={state.sessions[sessionID]?.items ?? []}>
                {(item, index) => <Row sessionID={sessionID} index={index()} item={item} />}
              </For>
              <box flexDirection="row" onMouseUp={() => hide(sessionID)}>
                <text fg={theme.text.faint} wrapMode="none">
                  {"   0. dismiss"}
                </text>
              </box>
            </Show>
          </box>
        </Show>
      ),
    })

    return () => {
      stopSlot()
      stopModeSlot()
      context.renderer.keyInput.off("keypress", onKey)
      for (const stop of stops) stop()
      for (const controller of inflight.values()) controller.abort()
    }
  },
})
