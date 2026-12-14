# account-label

Shows the full label of the active account for the selected model's provider in the OpenCode prompt footer, such as `Claude Agent (work)`.

OpenCode can save several accounts for one provider and lets you rename them, but the footer shows only the provider name. This plugin adds the active account's full label next to it. It follows the selected model, so switching to a model from another provider shows that provider's account. It updates when you switch or rename accounts with `/connect` or `opencode auth switch`.

It reads only account labels. It never reads or keeps API keys or tokens.

## Install

```sh
opencode plugin add 'github:joelmoss/opencode-plugins#main::path:account-label'
```

This is a TUI-only plugin, so it belongs in `cli.json`. Following `#main` makes OpenCode pick up new commits on its own.

Needs OpenCode 2.5 or later.
