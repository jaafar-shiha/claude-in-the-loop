# Claude Inline Diff

[![CI](https://github.com/jaafar-shiha/claude-inline-diff/actions/workflows/ci.yml/badge.svg)](https://github.com/jaafar-shiha/claude-inline-diff/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![VS Code](https://img.shields.io/badge/VS%20Code-%E2%89%A51.144-007ACC?logo=visualstudiocode)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)

**Cursor-style inline review for [Claude Code](https://claude.com/claude-code) edits in VS Code.**

When Claude edits your code, every change is marked in the file: removed lines in red, added lines in green, and **Accept** / **Reject** buttons on each change. You review and keep editing the real file, without approving changes one by one in the chat panel.

The extension works with every Claude Code session on your machine: the VS Code extension, the terminal CLI and the Claude desktop app.

---

## Features

- **Red/green inline view.** Changed files open in VS Code's inline diff view. Removed lines appear in red with their old line numbers, and added lines in green. The right-hand side is your real, editable file. Once every change is handled, the view switches back to the normal editor.
- **Normal-editor mode.** You can also review in a plain editor. Added lines get a green background, and removed lines show as a red struck-through hint with the full code on hover.
- **Per-change review.** `✓ Accept` / `✗ Reject` buttons sit directly above each changed block. Accept keeps Claude's version; Reject restores your original lines in place.
- **File-level actions.** **Accept All**, **Reject All** and **Diff View** at the top of every changed file.
- **The chat tells the story.** Right before each edit, Claude says in the chat what it's about to change and why, including what any new variable or function is for. When reviewing, you can read the chat top to bottom and match each change to its reason.
  ```
  ✎ lib/cart.dart: I'm storing the last request actually sent (as JSON) instead of just the cart ID,
    so a changed attribution triggers a new send.
  ```
- **Claude Changes panel.** A Cursor-style panel in the right-hand sidebar shows the files Claude's last reply changed as boxes with `+added −removed` counts. Click one to open it in the red/green view; ✕ / ✓ undo or keep it; **Undo All**, **Keep All** and **Review** act on the whole reply. Files from earlier replies that still wait for review are listed underneath. The panel shows itself when a reply changes files.
- **End-of-reply list.** When Claude finishes a reply, the chat also lists the files that reply changed:
  ```
  Claude Inline Diff: this reply changed 2 files
  ⏳ lib/home_screen.dart  +12 −3
  ⏳ lib/api_client.dart  +40, new file
  Also still waiting from earlier in this chat: 1 file.
  Review them in the Claude Changes panel in VS Code.
  ```
  (Claude Code shows hook messages as plain text, so the clickable version is the panel.)
- **Learning mode.** Claude works with you like a senior colleague: it reports its decisions like a teammate to their team lead, names the principle or pattern behind a decision when there is one, asks what you'd choose at real design decisions and assesses your answer, and ends a feature with 1-2 questions about the code. Write "learning mode off" in a message when you just want the task done without questions, and "learning mode on" to switch back.
- **Work in chunks.** For big changes, Claude proposes splitting the work into small chunks, stops after each one so you can review it, and reminds you how each new chunk builds on the earlier ones.
- **Nothing slips through.** Several safety nets make sure no change is left unreviewed:
  - a ✦ badge and an orange color on pending files in the Explorer, their folders and their tabs;
  - an orange "N files to review" counter in the status bar, and a **Claude Review Queue** list in the Explorer;
  - a reminder when VS Code opens with reviews left over from last time;
  - a **commit guard**: `git commit` stops while a file you're committing still has unreviewed Claude changes.
    ```
    Claude Inline Diff: commit stopped. 1 staged file has Claude changes you haven't reviewed:
      lib/home_screen.dart
    Accept or reject them in VS Code, then commit again. To commit anyway: git commit --no-verify
    ```
- **Keyboard-first.** Accept or reject the change under the cursor without touching the mouse.
- **Safe by design.** Rejecting a file that Claude created moves it to the trash rather than deleting it permanently, and destructive bulk actions ask for confirmation.

## How it works

```mermaid
flowchart LR
    A[Claude Code<br/>Edit / Write / MultiEdit] -->|PreToolUse hook| B[hooks/snapshot.js]
    B -->|first edit only| C[(.claude/inline-diff/<br/>manifest.json + snapshots)]
    A -->|writes| D[Source file]
    C --> E[VS Code extension]
    D --> E
    E -->|diff + hunks| F[Decorations<br/>CodeLens buttons<br/>Review view]
    F -->|Accept| C
    F -->|Reject| D
    F -->|outcome| C
    G[Claude Code<br/>reply finished] -->|Stop hook| H[Summary in chat:<br/>⏳ / ✅ / ❌ per file]
    C --> H
```

1. **Capture.** A Claude Code [`PreToolUse` hook](https://docs.claude.com/en/docs/claude-code/hooks) runs right before Claude's file tools (`Edit`, `Write`, `MultiEdit`). The first time Claude touches a file, the hook saves a snapshot of it and records the file in a manifest. If the hook itself fails, it lets the edit through, so a bug in it can never block Claude.
2. **Diff.** The extension watches the manifest and the edited files. It computes a line diff between each snapshot and the current text, then groups the result into *hunks*, which are runs of consecutive changes.
3. **Review.** The file opens in a diff editor between the snapshot (served by a virtual document provider) and the real file. Each hunk gets CodeLens actions on the file side. In normal-editor mode, editor decorations draw the hunks instead.
   - **Accepting** a hunk folds it into the snapshot, so that hunk becomes the new baseline.
   - **Rejecting** a hunk writes the original lines back into the file.
   - When the snapshot and the file match again, the file leaves the review queue.
4. **Explain.** When a chat starts in a set-up project, the hook (`SessionStart`) asks Claude to explain each change right before making it, to split big changes into chunks, and how to behave in learning mode. With every message (`UserPromptSubmit`) it tells Claude whether learning mode is on in that chat, remembering "learning mode off/on" from the user's messages. Before every edit, the hook reads the chat transcript:
   - If Claude explained in its reply, the edit goes ahead.
   - If Claude explained only in its thinking, which the chat hides, the hook shows that explanation in the chat as a note.
   - If there's no explanation, the edit is sent back to Claude to explain first. This happens at most twice in a row, so Claude never gets stuck.
5. **Summarize.** The same hook also runs on Claude Code's `Stop` event, when Claude finishes a reply.
   - It lists the files that reply changed, with their counts or review outcome, and returns the list as a message. Claude Code shows that message at the end of the reply.
   - It records the same files in `last-reply.json`, which the Claude Changes panel reads.
   - It stays quiet after replies that changed no files.

The two sides share no process. They talk only through files in `<project>/.claude/inline-diff/`, which is git-ignored automatically. That is why edits from any Claude Code client show up in VS Code.

## Installation

### From a release

1. Download the latest `.vsix` from [Releases](https://github.com/jaafar-shiha/claude-inline-diff/releases).
2. In VS Code, open the Command Palette and run **Extensions: Install from VSIX…**.

### From source

```bash
git clone https://github.com/jaafar-shiha/claude-inline-diff.git
```

```bash
cd claude-inline-diff && npm install && npm run package
```

Then install the generated `claude-inline-diff-<version>.vsix` as above.

## Getting started

1. Open a project in VS Code. When asked *"Show Claude's edits … as inline diffs?"*, click **Set Up**. You can also run **Claude Diff: Set Up for This Workspace** from the Command Palette.
2. Start a **new** Claude Code session. Sessions that were already running don't pick up new hooks.
3. Ask Claude to change something. The changed files appear in the **Claude Changes** panel; click one to review it in the red/green view.

Setup does three things:
- It registers the hook once in `~/.claude/settings.json`, for `SessionStart` (chat start), `UserPromptSubmit` (each message), `PreToolUse` (file edits) and `Stop` (end of reply), so every Claude Code client uses it.
- It creates `.claude/inline-diff/` in the project. Only projects with this folder are tracked.
- If the project is a git repository, it adds the commit guard to `.git/hooks/pre-commit`, between marked lines, keeping any hook already there. Repositories whose hooks are managed elsewhere (`core.hooksPath`, as husky does) are left alone.

> **Tip:** For the full Cursor-like flow, set Claude Code's permission mode to **Edit automatically** (`acceptEdits`). Claude then applies edits directly, and you review them afterwards in the file instead of approving each one up front.

## Keyboard shortcuts

| Action                    | macOS | Windows / Linux      |
| ------------------------- | ----- | -------------------- |
| Accept change at cursor   | `⌥⌘Y` | `Ctrl+Alt+Y`         |
| Reject change at cursor   | `⌥⌘N` | `Ctrl+Alt+N`         |
| Accept all in file        | `⌥⌘↩` | `Ctrl+Alt+Enter`     |
| Reject all in file        | `⌥⌘⌫` | `Ctrl+Alt+Backspace` |

Shortcuts are active only while the focused file has pending changes.

## Configuration

| Setting                          | Default | Description                                                   |
| -------------------------------- | ------- | ------------------------------------------------------------- |
| `claudeInlineDiff.autoOpenFiles` | `false` | Open each file in an editor tab as soon as Claude changes it. Off by default, so you stay in the chat. |
| `claudeInlineDiff.openIn`        | `diff`  | `diff`: the red/green inline diff view. `editor`: the normal editor with green highlights and red hover hints. |
| `claudeInlineDiff.revealChangesPanel` | `true` | Show the Claude Changes panel when a reply has changed files, without taking the keyboard focus. |
| `claudeInlineDiff.learningMode` | `true` | Start chats in learning mode. Switch it in any chat by writing "learning mode off" or "learning mode on". |
| `claudeInlineDiff.workInChunks` | `true` | Ask Claude to split big changes into chunks you review one at a time. Applies to chats started afterwards. |
| `claudeInlineDiff.explainEditsInChat` | `true` | Ask Claude to explain each change, what and why, in the chat right before making it. Applies to chats started afterwards. |
| `claudeInlineDiff.blockCommitsWithPendingChanges` | `true` | Stop `git commit` while a staged file has unreviewed Claude changes. Turning it off removes the extension's lines from `.git/hooks/pre-commit`. |

The extension also changes two VS Code defaults, so diff views are inline and show the Accept/Reject buttons: `diffEditor.renderSideBySide: false` and `diffEditor.codeLens: true`. These apply to every diff view, Git included. Any value you set yourself takes priority.

## Design decisions

- **Snapshots instead of git.** Comparing against `HEAD` would mix Claude's edits with your own uncommitted work. A snapshot taken right before Claude's first edit isolates exactly what Claude changed. It also works in folders that aren't git repositories.
- **A hook instead of an editor integration.** Hooking into Claude Code's tool calls makes the extension independent of *where* Claude runs. The same flow covers the VS Code panel, the CLI and the desktop app.
- **Reuse VS Code's diff editor for removed lines.** The extension API can't insert virtual lines into a normal editor. Rather than fake them, the extension serves the snapshot as a virtual document and lets VS Code's own inline diff editor draw the removed lines, with the review buttons added on top.
- **Accept rewrites the baseline; Reject rewrites the file.** Both are pure functions over the same hunk list (`src/hunks.ts`), so partial review is just "rebuild the text, taking the new side for these hunks". That makes the review logic easy to unit-test.
- **Enforce the explanation, don't just ask for it.** An instruction alone wasn't enough: in real runs Claude often explained only in its hidden thinking, or skipped explaining after a few edits. Checking the transcript before each edit makes the explanation dependable, and showing the thought-only ones keeps the flow fast instead of sending every such edit back.
- **A commit guard as the last safety net.** Editor reminders can be dismissed, but a commit is where unreviewed code would become permanent. The guard checks only the files being committed, so unrelated work is never held up, and any error inside it lets the commit through.
- **Never block, never lose work.** The hook swallows its own errors and always exits 0. Manifest writes are atomic (write to a temp file, then rename). Deleting a Claude-created file goes to the system trash.

## Project structure

```
hooks/snapshot.js      Claude Code hook: asks Claude to explain its changes (SessionStart), checks
                       for that explanation and snapshots files before editing (PreToolUse)
                       and lists edited files with their status when a reply ends (Stop);
                       with --pending, the git pre-commit check
src/extension.ts       VS Code integration: decorations, CodeLens, tree view, commands
src/panel.ts           The Claude Changes panel (a webview view)
src/hunks.ts           Pure diff/hunk logic: compute, accept, reject
src/store.ts           On-disk state, hook and commit-guard installation, migrations
src/test/              Unit tests (hunks) and integration tests run inside VS Code
```

## Development

```bash
npm install
```

```bash
npm run watch
```

Press **F5** in VS Code to launch an Extension Development Host with the extension loaded.

```bash
npm test
```

`npm test` compiles and lints the code, then runs the unit tests and the integration tests inside a real VS Code instance. The integration tests simulate a Claude edit through the actual hook and check that the Accept/Reject buttons appear and work. CI runs the same suite on every push.

## Limitations

- Only changes made through Claude's file-editing tools are tracked. Changes made through shell commands (for example `sed` or `rm`) are not.
- The end-of-reply list reflects the moment Claude finishes. Files edited in that reply are always ⏳ at first; once you review them, the next reply shows them as ✅ or ❌.
- Edits you make yourself to a file under review appear as part of the pending changes until you accept or reject them.

## Roadmap

- [ ] Publish to the VS Code Marketplace
- [ ] Group changes by Claude session or prompt
- [ ] Support for JetBrains IDEs (Android Studio, IntelliJ)

## Contributing

Issues and pull requests are welcome. Please run `npm test` before opening a PR.

## License

[MIT](LICENSE) © Jaafar Shiha
