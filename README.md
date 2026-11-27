# Prompt Polish for Pi

A **Polish** button for the [Pi](https://github.com/earendil-works/pi) coding agent: rewrites your
draft into a clearer, grounded prompt using this session's live context, in a terminal (Pi's TUI)
and in RPC mode.

Fork of [tercumantanumut/pi-prompt-enhancer](https://github.com/tercumantanumut/pi-prompt-enhancer)
(Apache 2.0), with the Claude Code CLI call replaced by Pi's own model registry and Selene
Retrieval removed.

## Requirements

- [Pi](https://github.com/earendil-works/pi) 1.6 or later.
- At least one configured model provider (`/login`), or a running session with a model selected.
  No external CLI, no extra sign-in: the polish runs on Pi's own model registry.

## Install

Clone this repository into Pi's extensions folder; Pi loads its `index.ts` from there:

```sh
git clone https://github.com/wt159/pi-prompt-polish.git "$HOME/.pi/agent/extensions/prompt-polish"
```

New Pi sessions load it; in a session that is already open, run `/reload`.

## Use it

| Where | Do this | What happens |
|---|---|---|
| Terminal (Pi TUI) | Type a draft, press **alt+e** | The draft is replaced in place. **alt+shift+e** brings it back. Esc cancels while it works. |
| Terminal | `/polish <draft>` | Same, with the text you typed after the command. |
| RPC (e.g. Orca chat) | `/polish <draft>` | The result opens in an editable box. **Submit** sends it to the agent; **Cancel** sends nothing. |
| Anywhere | `/polish undo`, `/polish help` | Undo the last polish; show this help. |

Polish as often as you like. Each polish uses the latest state of *that* session and remembers
the earlier polishes in it, so a second polish refines the first.

Pasted text counts. Pi shows a long paste as `[paste #1 +52 lines]`; the polisher reads the whole
text behind it, and the paste stays attached to your draft while the polisher works and after
Esc. If a label has lost its text, the polisher asks before it runs (see Limits).

## What it reads

- Recent conversation of the current branch (newest kept first, size-budgeted).
- The working set: files the agent read or changed, commands it ran, errors it hit.
- The session summary when the session was compacted.
- Earlier polishes in this session (draft, result, sent or not).
- Your AGENTS.md / CLAUDE.md, as Pi loaded them (repeated bullets removed).
- Git branch, changed files, recent commits.
- Files you reference with `@path` in the draft.

Every source is labeled and size-budgeted; anything left out is counted in the result summary.

## How it works

1. Gather the sources above (git probes have short timeouts).
2. Rewrite with `ctx.modelRegistry.complete()` — one call on the configured model, in the Pi
   process, with an AbortController timeout. No tools, no extra session state.
3. If the model call fails or is unavailable: your draft plus the working set, clearly labeled
   (heuristic fallback, no model).

## Settings

Optional: `~/.pi/agent/prompt-polish.json`. Every field is optional; invalid values fall back to
the default and are reported once when a session starts.

```json
{
  "model": null,
  "shortcut": "alt+e",
  "undoShortcut": "alt+shift+e",
  "timeoutSeconds": 30,
  "budgets": {
    "conversationChars": 14000,
    "messageChars": 2500,
    "workingSetItems": 24,
    "earlierEnhancements": 3,
    "instructionsChars": 12000,
    "referencedFileChars": 6000
  }
}
```

| Field | Type | Default | Meaning |
|---|---|---|---|
| `model` | `string \| null` | `null` | `"provider/modelId"` pins the polish model (e.g. `"openai/gpt-4o-mini"`); `null` follows the session's current model (`/model`) |
| `shortcut` | `string` | `"alt+e"` | Polish the editor draft |
| `undoShortcut` | `string` | `"alt+shift+e"` | Restore the pre-polish draft |
| `timeoutSeconds` | `number` | `30` | Model call timeout |
| `budgets.*` | `number` | see above | Per-source size budgets |

Pinning a fast model (e.g. a Haiku/mini-class model) decouples polish cost from your main model.

## Limits

- In RPC mode the result comes back in a dialog, not in the composer (no `setEditorText` there).
- Attached images are described (count and type), not sent to the model.
- Pi drops the text behind its paste labels when an extension's panel shown in place of the
  editor closes. This extension's loader is an overlay, so it leaves the editor alone; another
  extension's panel can still do it. A draft that shows a label with no text behind it would
  reach the polisher and the agent as just that label, so the polisher asks first: **Cancel and
  paste it again** or **Polish anyway**.
- If `model` is pinned but not configured or not authenticated, polish reports the problem and
  does nothing. If `model` is `null` and no session model is selected, run `/model` first.

## Differences from upstream pi-prompt-enhancer

| | Upstream | This fork |
|---|---|---|
| Model call | `claude -p` subprocess (Claude Code sign-in) | `ctx.modelRegistry.complete()` in-process (any Pi provider) |
| Model choice | Fixed Claude model | Pinned `"provider/modelId"` or follows `/model` |
| Retrieval | Selene Retrieval MCP vector search | Removed |
| Cancel | kill process tree | AbortController signal |
| Command | `/enhance` | `/polish` |
| Config file | `~/.pi/agent/prompt-enhancer.json` | `~/.pi/agent/prompt-polish.json` |
| Lineage entry type | `prompt-enhancer` | `prompt-polish` |

Everything else — session/working-set/instructions/git context assembly, in-place editor
replacement with change detection, undo, lineage history, paste-label handling, heuristic
fallback — is inherited unchanged from upstream.

## Develop

Run the tests (Node 22+; uses the built-in TypeScript stripping):

```sh
node --experimental-strip-types --test tests/*.test.ts
```

The model call is injected into `polish()` as a `rewrite` callback, so tests mock it directly —
no provider credentials needed.

## License

Apache 2.0, same as upstream. See [LICENSE](LICENSE).

Original work: [Pi Prompt Enhancer](https://github.com/tercumantanumut/pi-prompt-enhancer) by
Umut Tan (tercumantanumut). Modifications by wt159 — see
[DESIGN.md § Fork](DESIGN.md#fork-pi-prompt-polish-wt159-2026-11-27) for the full list of changes.
