import { expect, test } from "bun:test"
import type { Plugin } from "@opencode/plugin/tui"
import { setup } from "./notifications"

type Location = NonNullable<Plugin.Context["location"]>
type Event = { data: unknown; location?: Location }

function terminal(current: string, options: { backgroundTabs?: boolean } = {}) {
  const handlers = new Map<string, (event: Event) => void>()
  const alerts: Parameters<Plugin.Context["attention"]["notify"]>[0][] = []
  const toasts: Parameters<Plugin.Context["ui"]["toast"]["show"]>[0][] = []
  const tabs: string[] = []
  const sessions = new Map([
    ["A", { title: "First", parentID: undefined }],
    ["B", { title: "Second", parentID: undefined }],
    ["child", { title: "Child", parentID: "A" }],
  ])
  const running = new Set<string>()
  let location: Location | undefined
  const stop = setup({
    options,
    get location() { return location },
    data: {
      location: { default: () => ({ directory: "/home" }) },
      on(type: string, handler: (event: Event) => void) {
        handlers.set(type, handler)
        return () => handlers.delete(type)
      },
      session: {
        get: (id: string) => sessions.get(id),
        root: (id: string) => sessions.get(id)?.parentID ?? id,
        family: (id: string) => id === "A" ? ["A", "child"] : [id],
        status: (id: string) => running.has(id) ? "running" : "idle",
      },
    },
    ui: {
      router: { current: () => current ? { type: "session", sessionID: current } : { type: "home" } },
      tabs: { enabled: () => tabs.length > 0, list: () => tabs.map((sessionID) => ({ sessionID })) },
      toast: { show: (toast: typeof toasts[number]) => toasts.push(toast) },
    },
    attention: { notify: async (alert: typeof alerts[number]) => { alerts.push(alert) } },
  } as unknown as Plugin.Context)
  return {
    alerts, toasts, running, tabs, sessions, stop,
    select(id: string) { current = id },
    move(to: Location) { location = to },
    emit(type: string, data: unknown, location?: Location) { handlers.get(type)?.({ data, location }) },
  }
}

test("two terminals sharing a tab list only notify for their displayed sessions by default", () => {
  const a = terminal("A")
  const b = terminal("B")
  for (const pane of [a, b]) {
    pane.tabs.push("A", "B")
    pane.emit("session.execution.succeeded", { sessionID: "A" })
    pane.emit("session.execution.succeeded", { sessionID: "unknown" })
    pane.emit("permission.asked", { id: "p", sessionID: "B" })
    pane.emit("permission.asked", { id: "p", sessionID: "B" })
    pane.emit("form.created", { form: { id: "f", title: "Choose", sessionID: "B" } })
  }
  expect(a.alerts).toEqual([{
    title: "First", message: "Session done",
    notification: { when: "blurred" }, sound: { name: "done", when: "always" },
  }])
  expect(b.alerts.map(({ title, message }) => [title, message])).toEqual([
    ["Second", "Permission needs input"],
    ["Choose", "Input needs response"],
  ])
})

test("ownership follows navigation and cleanup removes the listeners", () => {
  const pane = terminal("A")
  pane.emit("session.execution.started", { sessionID: "A" })
  pane.select("B")
  pane.emit("session.execution.succeeded", { sessionID: "A" })
  pane.select("")
  pane.emit("permission.asked", { sessionID: "B", id: "p" })
  expect(pane.alerts).toHaveLength(0)
  pane.select("A")
  pane.emit("session.execution.interrupted", { sessionID: "A" })
  pane.stop()
  pane.emit("permission.asked", { sessionID: "A", id: "q" })
  expect(pane.alerts.map((alert) => alert.title)).toEqual(["First"])
})

test("viewing a subagent keeps parent alerts, even when the parent isn't cached", () => {
  const pane = terminal("child")
  pane.sessions.delete("A")
  pane.emit("session.execution.succeeded", { sessionID: "A" })
  pane.emit("permission.asked", { sessionID: "A", id: "p" })
  pane.emit("form.created", { form: { sessionID: "B", id: "other", title: "Unrelated" } })
  expect(pane.alerts.map((alert) => alert.message)).toEqual(["Session done", "Permission needs input"])
})

test("background tabs opt in to alerts for their families until the tab closes", () => {
  const pane = terminal("B", { backgroundTabs: true })
  pane.tabs.push("A", "B")
  pane.emit("session.execution.succeeded", { sessionID: "child" })
  pane.emit("session.execution.succeeded", { sessionID: "A" })
  pane.tabs.shift()
  pane.emit("permission.asked", { sessionID: "A", id: "p" })
  expect(pane.alerts.map((alert) => alert.title)).toEqual(["Child", "First"])
})

test("global MCP forms follow the active directory and workspace, not the tab list", () => {
  const a = terminal("A")
  const b = terminal("B", { backgroundTabs: true })
  const location = { directory: "/project", workspaceID: "ws_a" }
  a.move(location)
  b.tabs.push("A", "B")
  b.move({ directory: "/other", workspaceID: "ws_a" })
  const form = { sessionID: "global", id: "mcp", title: "Connect" }
  for (const pane of [a, b]) {
    pane.emit("form.created", { form }, location)
    pane.emit("form.created", { form }, location)
  }
  expect(a.alerts).toHaveLength(1)
  expect(a.alerts[0]).toMatchObject({
    title: "Connect", sound: { name: "question" }, notification: { when: "blurred" },
  })
  b.move({ directory: "/project", workspaceID: "ws_b" })
  b.emit("form.created", { form }, location)
  b.emit("form.created", { form })
  expect(b.alerts).toHaveLength(0)
  b.move(location)
  b.emit("form.created", { form }, location)
  expect(b.alerts).toHaveLength(1)
})

test("home receives global forms at the default location, including a new request after cancellation", () => {
  const pane = terminal("")
  const form = { sessionID: "global", id: "mcp", title: "Confirm" }
  pane.emit("form.created", { form }, { directory: "/home" })
  pane.emit("form.cancelled", { id: form.id })
  pane.emit("form.created", { form }, { directory: "/home" })
  expect(pane.alerts).toHaveLength(2)
})

test("a running child delays the parent and plays its sound only in the parent's terminal", () => {
  const a = terminal("A")
  const b = terminal("B")
  a.running.add("child")
  a.emit("session.execution.succeeded", { sessionID: "A" })
  a.running.clear()
  for (const pane of [a, b]) {
    pane.emit("session.execution.succeeded", { sessionID: "child" })
    pane.emit("session.execution.succeeded", { sessionID: "A" })
  }
  expect(a.alerts[0]).toMatchObject({ notification: false, sound: { name: "subagent_done" } })
  expect(a.alerts[1]?.title).toBe("First")
  expect(b.alerts).toHaveLength(0)
})

test("a failed turn gives one error and toast locally, and a later turn can notify again", () => {
  const a = terminal("A")
  const b = terminal("B")
  for (const pane of [a, b]) {
    pane.emit("session.execution.failed", { sessionID: "A", error: { type: "network", message: "Offline" } })
    pane.emit("session.execution.succeeded", { sessionID: "A" })
    pane.emit("session.execution.started", { sessionID: "A" })
    pane.emit("session.execution.succeeded", { sessionID: "A" })
  }
  expect(a.alerts.map((alert) => alert.message)).toEqual(["Offline", "Session done"])
  expect(a.toasts.map((toast) => toast.message)).toEqual(["Offline"])
  expect(b.alerts).toHaveLength(0)
  expect(b.toasts).toHaveLength(0)
})
