# Sidebar Coach

A right-hand panel showing how your recent English prompts to Claude Code could be written more naturally. Each entry has the project name and how long ago it was sent, your original sentence, the native rewrite with the changed words highlighted, and a short note in Traditional Chinese explaining what changed. New entries appear on their own within a second of being written. The panel only reads: the rewrites come from the sidebar-coach Claude Code plugin in the same repo, which writes them to a local SQLite file.

![Sidebar Coach](preview.png)

## What you see

- A **Coach** tab in the top-right tab row next to Files and Changes (speech-bubble icon `coach.svg`). Clicking it opens the panel in the same right-hand slot Files and Changes use, `theme().surface` background.
- Header, 34px tall, 10px side padding, a 1px `border` line beneath it:
  - left: `Sidebar Coach`, 13px semibold, `foreground`
  - right: a text button, 12px `muted`, 22px tall, rounded 6, showing the mode: `目前專案` (current project), `全部` (all), or `目前專案（無路徑，顯示全部）` when the focused terminal has no cwd.
- A scrollable list, newest first, at most 200 entries. Each entry has 10px/8px padding, 4px gaps and a 1px `border` line beneath it:
  1. project name (left, truncated) and relative time (right: 剛剛, N 分鐘前, N 小時前, N 天前), 11px `dim`
  2. the original sentence, 12px `muted`
  3. the rewrite, 13px `foreground`; words added or changed against the original are in `accent`
  4. the note, 12px `dim`
- A failed rewrite (`status: "error"`) shows `錯誤：<message>` in `blocked` in place of lines 3 and 4.
- A usage footer pinned below the list: `flex_none`, 1px `border` line above, 10px padding, 8px gaps. One row per rate-limit window from `usage.json` (`5h`, `週`, then any other kind such as `spend_limit` under its raw name), 13px: a 30px `dim` label, a 10px-tall bar (`border` track, fill in `accent`; `ansi3` from 40% used, i.e. 60% left; `blocked` from 80% used, i.e. 20% left), and `<percent>% · <HH:MM 重置>` in `muted` (`週X HH:MM 重置` when the reset is not today). A window already past its reset shows an empty bar, `0% · 已重置` in `dim`. The bar is clamped to 100% but the number is not. The footer is hidden when there are no windows.
- No entries: one 12px `dim` line saying to send an English prompt in Claude Code with the sidebar-coach plugin.

## How it behaves

- Agent status (working, blocked, done, idle) doesn't change anything here; the panel reacts only to new entries and to focus.
- **Current project** mode shows entries whose `cwd` is the focused terminal's project root or below it. Under `~/code/<name>/…` the root is `~/code/<name>`; anywhere else it is the terminal's own cwd. `/a/foo` never matches `/a/foobar`. Focusing a terminal in another project re-queries.
- Clicking the mode button switches between current project and all; the choice is kept in `localStorage`.
- New rows appear when the plugin writes one (typically 7–10 s after the prompt is sent).
- Relative times refresh once a minute while the window is visible.
- Clicking the Coach tab shows the panel; clicking it again hides it. It takes turns with Files and Changes.

## Built from

- `mod.json`: `{"place": "right", "size": 360}`.
- Layout: a block `{"id": "coach", "content": {"mod": "sidebar-coach"}}` in the `panel-body` stack, next to `files` and `changes`.
- Tab row: a clone of the shipped `sheet-tabs` with `sheet-tabs-coach.patch` applied (adds `coach` to the panel list and a `panelButton("coach", "Coach", "mods/sidebar-coach/coach.svg")`). The tab button runs `layout.select {stack: "panel-body", child: "coach"}` and `layout.show {id: "panel"}`.
- `main.js` (`View`):
  - Reads once on start, then loops on `watchFolder("~/.local/share/sidebar-coach")`. A wake-up whose paths are empty or all end in `-shm` is ignored. If the watch rejects (folder missing), it polls every 5 s instead and skips while `window()?.visible` is false.
  - Each reload first runs `SELECT max(id) FROM log`; when that and the project root are unchanged, it skips the full query and the redraw.
  - Queries go through `exec("sqlite3", ["-readonly", "-json", db, sql])`. Empty stdout means no rows; a missing database or a nonzero exit shows the empty state.
- `db.js`: SQL quoting (`'` → `''`), the recent-rows query and the cwd filter `instr(data->>'cwd' || '/', <root> || '/') = 1`, row parsing.
- `diff.js`: word-level LCS diff of original against rewrite.
- `logic.js`: project root, the `-shm` check, relative time.
- Usage: `readTextFile` reads `~/.local/share/sidebar-coach/usage.json` on start, whenever a `watchFolder` wake-up includes `usage.json` (a wake-up of only `usage.json` skips the db reload), and in the 5 s poll fallback. Rows are recomputed in `render`, so staleness and reset times update on the 60 s tick. The bar fill is a `div` with `w("<percent>%")` inside the track.
- `usage.js`: `parseUsage` (tolerant JSON parse), `usageRows` (order, labels, stale, reset text, level).
- `herdr` functions: `exec`, `readTextFile`, `watchFolder`, `focused`, `home`, `theme`, `window`, `checking`.
- Programs: `/usr/bin/sqlite3`. Reads `~/.local/share/sidebar-coach/coach.db` (table `log(id INTEGER PRIMARY KEY, data TEXT)`, one JSON object per row: `ts`, `project`, `cwd`, `original`, `rewritten`, `notes`, `status`, `error`).

## Watch out

- This mod runs `sqlite3` and reads `~/.local/share/sidebar-coach/`. It shows nothing useful without the sidebar-coach Claude Code plugin writing to that file.
- A `-readonly` read still touches `coach.db-shm`, which wakes `watchFolder`. Without ignoring `-shm`-only wake-ups the panel re-reads itself in a loop.
- `sqlite3 -json` prints nothing at all (not `[]`) when no rows match.
- Herdr's shipped `main` layout is read-only and never gets new mods docked into it. Clone it first (`herdr-app do layout.clone '{"name":"main","as":"my-main"}'`); Herdr then docks the panel with a random block id. To get a tab, move it into `panel-body` with id `coach`.
- The Files/Changes buttons are hard-coded in the shipped `sheet-tabs` (it only knows `files` and `changes`); a new stack child gets no button until the tab row is cloned and patched. The clone and the cloned layout no longer follow Herdr updates.
- Herdr does not reload a mod through a symlink; copy the folder into `mods/`.
- Never keep a `cx` across an `await`; start a `cx.spawn` instead.
- There is no inline styled-text span, so the rewrite is a wrapping row of word chunks; newlines in a rewrite collapse to spaces.
- `~/code` as the projects folder is a constant at the top of `main.js`.

## Done when

- `herdr-app check` passes on the mod folder and on the patched tab row.
- A Coach tab shows next to Files and Changes; clicking it opens the panel and highlights the tab.
- Inserting a row into `log` makes it appear at the top within about a second, with the changed words in the accent color.
- With nothing being written, the panel stays idle and doesn't keep re-querying.
- Focusing a terminal in another `~/code/<name>` project shows only that project's entries; the mode button switches to all.
- A row with `status: "error"` shows its message in the blocked color.
- With no database file, the empty-state line shows and nothing errors.
