# orca-toggle — status bar switch for cc-translate

An Orca plugin that puts a clickable **翻译: 开 / 关** item in Orca's status bar, next to whatever else lives there. Clicking it flips cc-translate on or off in every running Claude Code session within about two seconds — no session restarts, no `/translate` commands.

## How it works

cc-translate (this fork) reads `~/.config/cc-translate/enabled.json` on every prompt, at most every two seconds. That file is the single source of truth:

```json
{"enabled": false}
```

This Orca plugin is just a friendly writer for the file: it renders the current state in the status bar and atomically rewrites the file when you click. Anything else can write the same file — a shell alias, a Raycast script, a Stream Deck button:

```bash
echo '{"enabled": false}' > ~/.config/cc-translate/enabled.json   # off
echo '{"enabled": true}'  > ~/.config/cc-translate/enabled.json   # on
```

Priority order inside cc-translate: the file wins over `/translate on|off` (plugin store), which wins over the configured `enabled` default. Delete the file to hand control back to `/translate`.

## Install

1. Install the cc-translate fork itself (see the [top-level README](../README.md)) — the toggle file only exists in this fork, not upstream.
2. Install this plugin into Orca:

```bash
git clone https://github.com/shikaizhong-design/cc-translate
orca plugin install cc-translate/orca-toggle
```

Orca prints the access the plugin wants (desktop notifications; it is a trusted worker because it writes the state file) and an approval fingerprint; re-run with `--approve <fingerprint>` to enable it. The status bar item appears right away.

## Commands

| Command | What it does |
|---|---|
| 翻译器：开启 / 关闭 prompt 翻译 | Toggle the state file; the status bar item and a notification confirm the new state. Bound to the status bar click. |
| 翻译器：查看当前状态 | Report the effective state and the state file path, and refresh the bar. |

## Development

```bash
orca plugin validate orca-toggle   # manifest and contribution checks
orca plugin types orca-toggle      # regenerate .orca/types for tsconfig
orca plugin test orca-toggle       # runs src/worker.test.mts (.mts so the claude-side runner skips it)
```

The worker is plain TypeScript loaded as written; there is no build step. If you edit the sources after installing, reinstall (`orca plugin install …` again) — approvals are bound to exact file contents, so any edit needs a fresh approval.

## License

MIT, same as the rest of this repository. This directory is original work by shikaizhong-design.
