import type { Plugin } from "@opencode/plugin/tui"

type Sound = "done" | "subagent_done" | "question" | "permission" | "error"

export function setup(context: Plugin.Context) {
  const { data, ui, attention } = context
  const backgroundTabs = context.options.backgroundTabs === true
  const sessions = data.session
  const finished = new Set<string>()
  const forms = new Set<string>()
  const permissions = new Set<string>()

  // A subagent view still belongs to its root session. OpenCode shares the tab list across
  // terminals, so only the displayed family is evidence of ownership by default.
  function owns(id: string) {
    const route = ui.router.current()
    const root = sessions.root(id)
    if (route.type === "session" && sessions.root(route.sessionID) === root) return true
    return backgroundTabs && ui.tabs.enabled() && ui.tabs.list().some((tab) => tab.sessionID === root)
  }

  // MCP forms belong to the active location, including on the home screen. Read it for
  // each event because the user can change directories without reloading the plugin.
  function here(location: Plugin.Context["location"]) {
    if (!location) return false
    const current = context.location ?? data.location.default()
    return current.directory === location.directory && current.workspaceID === location.workspaceID
  }

  function notify(id: string, message: string, sound: Sound, title?: string) {
    const session = sessions.get(id)
    const child = session?.parentID !== undefined
    void attention.notify({
      title: title ?? session?.title,
      message,
      notification: child ? false : { when: "blurred" },
      sound: { name: child && sound === "done" ? "subagent_done" : sound, when: "always" },
    })
  }

  function runningChild(id: string) {
    return sessions.family(id).some((member) =>
      sessions.get(member)?.parentID === id && sessions.status(member) === "running"
    )
  }

  function end(id: string, outcome: "success" | "interrupted" | { type: string; message: string }) {
    if (!owns(id) || finished.has(id)) return
    // A running child will wake its parent for another turn.
    if (outcome === "success" && !sessions.get(id)?.parentID && runningChild(id)) return
    finished.add(id)
    if (typeof outcome === "string") return notify(id, "Session done", "done")
    // OpenCode shows its own prompt for these account limits.
    if (["provider.free-limit", "provider.go-limit", "provider.go-access"].includes(outcome.type)) return
    notify(id, outcome.message, "error")
    ui.toast.show({ sessionID: id, title: "Session failed", variant: "error", message: outcome.message })
  }

  const stops = [
    data.on("session.execution.started", ({ data }) => {
      finished.delete(data.sessionID)
    }),
    data.on("session.execution.succeeded", ({ data }) => end(data.sessionID, "success")),
    data.on("session.execution.interrupted", ({ data }) => end(data.sessionID, "interrupted")),
    data.on("session.execution.failed", ({ data }) => end(data.sessionID, data.error)),
    data.on("permission.asked", ({ data }) => {
      if (!owns(data.sessionID) || permissions.has(data.id)) return
      permissions.add(data.id)
      notify(data.sessionID, "Permission needs input", "permission")
    }),
    data.on("permission.replied", ({ data }) => {
      permissions.delete(data.requestID)
    }),
    data.on("form.created", ({ data: { form }, location }) => {
      if (forms.has(form.id)) return
      const local = form.sessionID === "global" ? here(location) : owns(form.sessionID)
      if (!local) return
      forms.add(form.id)
      notify(form.sessionID, "Input needs response", "question", form.title)
    }),
    data.on("form.replied", ({ data }) => {
      forms.delete(data.id)
    }),
    data.on("form.cancelled", ({ data }) => {
      forms.delete(data.id)
    }),
  ]
  return () => stops.forEach((stop) => stop())
}
