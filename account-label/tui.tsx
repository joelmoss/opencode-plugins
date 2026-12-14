/**
 * Shows the full label of the active account for the selected model's
 * provider in the prompt footer, e.g. "Claude Agent (work)".
 *
 * OpenCode shortens provider labels in the footer and has no setting for
 * this; the maintainers suggested a TUI plugin instead
 * (https://github.com/anomalyco/opencode/issues/63574).
 */
import { Plugin } from "@opencode/plugin/tui"
import type { CredentialEntry } from "@opencode/client"
import { createMemo, createSignal, Show } from "solid-js"

// Everything about a credential except its secret value.
type Account = Pick<CredentialEntry, "id" | "integrationID" | "label" | "active">

export default Plugin.define({
  id: "account-label",
  async setup(context) {
    const [accounts, setAccounts] = createSignal<readonly Account[]>([])
    const location = () => context.location ?? context.data.location.default()

    const refresh = async () => {
      try {
        const list = await context.client.credential.list()
        setAccounts(list.map(({ id, integrationID, label, active }) => ({ id, integrationID, label, active })))
      } catch {
        // Keep the last known list; the footer keeps showing its previous label.
      }
    }

    await Promise.all([refresh(), context.data.location.provider.sync(location())])

    const stops = [
      context.data.on("credential.switched", refresh),
      context.data.on("credential.updated", refresh),
      context.data.on("integration.updated", refresh),
      context.data.on("provider.updated", () => context.data.location.provider.sync(location())),
    ]

    const label = createMemo(() => {
      const model = context.ui.model.current()
      if (!model) return undefined
      const provider = context.data.location.provider.list(location())?.find((p) => p.id === model.providerID)
      const integrationID = provider?.integrationID ?? model.providerID
      return accounts().find((a) => a.integrationID === integrationID && a.active)?.label
    })

    const stopSlot = context.ui.slot({
      append: "prompt.footer.status",
      render: () => (
        <Show when={label()}>
          <text fg={context.theme.text.muted}>{label()}</text>
        </Show>
      ),
    })

    return () => {
      stopSlot()
      for (const stop of stops) stop()
    }
  },
})
