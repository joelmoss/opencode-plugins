# scoped-notifications

When several OpenCode terminals share a server, an idle terminal can send a notification for another session. Clicking it opens the wrong terminal. See [OpenCode #51014](https://github.com/anomalyco/opencode/issues/51014).

By default, each terminal only sends alerts for the session family on screen. You can follow a subagent and still hear when its parent finishes or needs permission.

## Install

Add both entries to the `plugins` list in `~/.config/opencode/cli.json`. The first disables OpenCode's built-in notifications. The second loads the replacement.

```json
{
  "plugins": [
    "-opencode.notifications",
    "github:joelmoss/opencode-plugins#main::path:scoped-notifications"
  ]
}
```

For a local checkout, use the absolute path to the `scoped-notifications` directory as the second entry. Remove both entries to restore the built-in notifications.

## Which terminal notifies you?

The parent session and its subagents form one family. If you switch to another family, alerts for the previous one stop. If two terminals show the same family, both can notify you.

Some MCP servers ask for input without naming a session. Only terminals at the request's directory and workspace can notify you, including on the home screen. A request without a location stays silent.

OpenCode still controls sounds and desktop notifications through `attention` in `cli.json`. Desktop notifications appear only when the terminal is in the background. Subagents can play sounds in their parent's terminal but don't send desktop notifications.

## Background tabs

To include sessions in other open OpenCode tabs, replace the plugin path in `cli.json` with the object below. Keep `"-opencode.notifications"` in the list.

```json
{
  "package": "github:joelmoss/opencode-plugins#main::path:scoped-notifications",
  "options": { "backgroundTabs": true }
}
```

`backgroundTabs` defaults to `false`. OpenCode can share tab lists across terminals in the same directory or across all terminals. Turning this option on can bring back duplicate alerts. Global MCP forms still follow the active location.
