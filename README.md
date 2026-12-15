# opencode-plugins

Small plugins for [OpenCode](https://opencode.ai). Each folder is one plugin, installed on its own with OpenCode's `::path:` selector.

| Plugin | What it does |
| --- | --- |
| [account-label](account-label/) | Shows the full label of the active provider account in the prompt footer. |
| [next-steps](next-steps/) | After each turn, suggests up to three next prompts above the prompt box, best first. |
| [scoped-notifications](scoped-notifications/) | Sends alerts for the displayed session family and local MCP requests. [Disable the built-in plugin too.](scoped-notifications/#install) |
| [usage](usage/) | Makes `/usage` show the plan limits of the Claude or ChatGPT account the selected model runs on. |

## Install

```sh
opencode plugin add 'github:joelmoss/opencode-plugins#main::path:<plugin>'
```

## License

MIT
