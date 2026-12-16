# usage

Makes `/usage` in OpenCode show the plan limits of the account the selected model runs on. It covers Claude and ChatGPT accounts.

```
Usage                                              esc
Acme · team plan

Session 7% used                         Resets in 3h 24m
▄▄▄▄░░░░░░░░░░░░░░┃░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░
25% in reserve · Lasts until reset

Weekly 31% used                         Resets in 4d 17h
▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄▄░┃░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░
2% in reserve · Lasts until reset

r refresh
```

OpenCode's own `/usage` covers only OpenCode Console. This plugin replaces it while a Claude Agent model is selected, or an OpenAI model with a ChatGPT login. Other models, including OpenAI models on an API key, keep the built-in one.

## Claude accounts

You can give a Claude Agent model its own account with the `configDir` setting in `opencode.json`. `/usage` follows it, so switching to a model on another account shows that account's limits. A model without the setting uses its provider's `configDir`, or else Claude Code's default account.

```json
{
  "providers": {
    "claude-agent": {
      "models": {
        "opus-work": {
          "modelID": "opus",
          "name": "Opus (Work)",
          "settings": { "configDir": "~/.claude-work" }
        }
      }
    }
  }
}
```

## ChatGPT accounts

The figures are for the ChatGPT account that OpenCode is signed in to. They come from the [Codex CLI](https://github.com/openai/codex), so it must be installed and signed in to the same account with `codex login`. The plugin compares the two email addresses and shows no figures when they differ.

When two workspaces share an email address, give each OpenCode login a separate Codex directory. Find the credential IDs with `opencode auth list --format json`. In `cli.json`, replace the usage plugin entry with:

```json
{
  "package": "github:joelmoss/opencode-plugins#main::path:usage",
  "options": {
    "codexHomes": {
      "cred_personal": "~/.codex-personal",
      "cred_work": "~/.codex"
    }
  }
}
```

Create each new directory and sign in once, for example with `mkdir -p ~/.codex-personal` and `CODEX_HOME=~/.codex-personal codex login`. Choose the matching workspace. The plugin checks the email but cannot verify the workspace inside that directory. It hides limits if two logins could share an email and the active login has no distinct directory.

The header shows the workspace name when Codex provides one, followed by the email and plan. Below the limits it shows any credits and limit resets you have left.

## Use

| Key | What it does |
| --- | --- |
| `r` | Gets the figures again. |
| Up, Down | Scrolls the limits when the terminal is too short for them. |
| Esc | Closes the dialog. |

## Pace

The pin on each bar marks how much of the limit's window has passed. That is where you would be if you used the limit steadily and it ran out exactly at the reset. The line below says how far you are from it, with the same rules as [Workroom](https://github.com/joelmoss/workroom)'s usage popover:

| Bar colour | Meaning |
| --- | --- |
| Green | On pace, or with some in reserve. |
| Amber | Up to 15 points ahead of steady use. It may run out before the reset. |
| Red | More than 15 points ahead, or the limit is reached. |

The countdowns and pins keep moving while the dialog is open. The percentages change only when you refresh.

## How it works

For Claude, the plugin runs Claude Code's own `/usage` (`claude -p /usage`) and `claude auth status`. For ChatGPT, it starts `codex app-server` and asks for `account/read` and `account/rateLimits/read`. None of these calls a model, so checking uses none of your limits.

The plugin lists OpenCode's saved logins on every refresh to select the Codex directory. It does not pass OpenCode tokens to Codex.

Claude Code has no stable format for its figures, so a future version could change the text the plugin reads. It would then say that no plan limits were reported.

Both CLIs run on the machine your terminal is on. If you connect OpenCode to a remote server, the figures are for the accounts on your own machine.

## Install

```sh
opencode plugin add 'github:joelmoss/opencode-plugins#main::path:usage'
```

This is a TUI-only plugin, so it belongs in `cli.json`. Following `#main` makes OpenCode pick up new commits on its own.

Needs OpenCode 2.5 or later, and the CLI for each kind of account you use: Claude Code or Codex.

## Develop

```sh
bun test
```
