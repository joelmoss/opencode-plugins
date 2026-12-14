# next-steps

After each turn, suggests up to three next prompts above the OpenCode prompt box. The first one is the step the agent recommends. The others are only there when they are worth doing.

```
──────────────────────────────────────────
 Next steps...
   1. Run the system test for the phone field
   2. Commit with a react-removal message
   3. /review
   0. dismiss
```

## Use

| Key | What it does |
| --- | --- |
| `1`, `2`, `3` | Puts that suggestion into the empty prompt box as a draft. Edit it if you like, then press Enter to send it. |
| Tab | Puts the top suggestion into the empty prompt box. While the draft is still that suggestion, each further Tab swaps it for the next one, back round to the first. |
| Click | Puts that suggestion into the empty prompt box, or swaps a suggestion you haven't edited. It never adds to text you wrote. |
| `0` | Dismisses the suggestions, from an empty prompt box. |

The list stays open until you send the prompt, with a `›` beside the suggestion in your draft, so you can change your mind and pick another.

The keys only pick when the prompt box is empty and has the keyboard. With text in the prompt box, they type as usual, so `x1` types `x1` and Tab only swaps a draft you haven't edited. They also type as usual in a dialog, in the command palette and in shell mode. If your next prompt starts with a digit while the list is open, type any other key first, or press `0` to dismiss the list. Shifted number keys are left alone, so `!` still starts shell mode.

| Command | What it does |
| --- | --- |
| `/next` | Shows the last turn's suggestions again after you dismissed them. Suggestions from earlier turns aren't kept. |
| `/next-off`, `/next-on` | Turns suggestions off or on. The setting is saved and shared by all your OpenCode terminals. |
| `/next-status` | Shows what happened after the last turn, such as why there were no suggestions, how long it took and how many tokens it used. |

The plugin never sends a prompt. You always send the draft yourself.

## When it suggests

After a turn finishes, the plugin asks the session's own model for the next steps with `session.generate`. That call sees the whole conversation and reuses its prompt cache, so it costs about one short reply. It adds nothing to the session's history.

It asks the model to:

- put the step it recommends first, and add at most two more;
- suggest answers when the turn ended with a question for you;
- take the current agent into account, so in Plan mode the first suggestion is usually to implement the plan;
- use your commands and skills (`/review`, `/tdd …`) when one of them is the right next step.

It stays quiet:

- after short answers, failed or interrupted turns, and turns that compacted the session;
- while a permission request or a form is waiting for you;
- in subagent sessions;
- in sessions that this terminal does not have open.

Sending a prompt starts a new turn, which hides the suggestions and cancels a request that is still running. A request that takes longer than 20 seconds is dropped. When a request fails or times out, a short message says so; `/next-status` has the details.

## Safety

Suggestions are model output, and the model reads untrusted text such as files and web pages. Before a suggestion is shown or put into the prompt box, the plugin removes terminal escape sequences and invisible characters, and it refuses text that hides Unicode tag characters. It drops suggestions that name a command or skill you don't have, duplicates, repeats of your last prompt, and prompts over 600 characters (rather than cutting them short).

## Install

```sh
opencode plugin add 'github:joelmoss/opencode-plugins#main::path:next-steps'
```

This is a TUI-only plugin, so it belongs in `cli.json`. Following `#main` makes OpenCode pick up new commits on its own.

## Options

Set options with the object form in `cli.json`.

```json
{
  "plugins": [
    {
      "package": "github:joelmoss/opencode-plugins#main::path:next-steps",
      "options": { "minAnswerChars": 120 }
    }
  ]
}
```

| Option | Default | What it does |
| --- | --- | --- |
| `minAnswerChars` | `80` | Skips suggestions after answers shorter than this. |
| `suggestSkills` | `true` | Tells the model which commands and skills you have, so a suggestion can be one of them. |
| `timeoutMs` | `20000` | Drops a request that takes longer than this. |

## Limits

OpenCode's plugin API has no call for writing into the prompt box. The plugin writes to the focused text editor, which is the prompt box while the list is showing, through OpenTUI's renderer: it fills an empty prompt box, or swaps a suggestion it put there that you haven't edited. This depends on something outside OpenCode's documented API. If nothing editable has focus, the plugin says so and keeps the list.

A suggestion that starts with a skill name, such as `/tdd …`, fills the box as text. Sent like that, the skill name goes as plain text, exactly as when you type the whole prompt without picking the skill from the autocomplete list. The plugin asks the model to treat a skill name as a hint and to write the rest of the prompt so it makes sense on its own, and the agent can load the skill when it sees the name.

## Develop

```sh
bun test
```

The tests cover the parts that need no OpenCode: cleaning, parsing, the skip rules and the keys.

Needs OpenCode 2.5 or later.
