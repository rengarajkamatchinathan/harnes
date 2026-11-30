# 48 — "Run the app": match Claude Desktop end to end

type: bug + build · status: open · claimed-by: — · blocked-by: — · related: 47, 43, 05 §9

## Goal

When the user says "run the app", Genie should behave and look like Claude Desktop does: start one server, show it loading and then a screenshot of the page in chat, open the browser pane by itself, and finish with a short report and a "Your app is running" card.

Right now Genie fails at the first step: the server starts, but Genie never sees it as started. Everything after that goes wrong too: a duplicate server, a stuck card, a blank paused pane, and the model asks the user what to do.

This ticket lists every difference found by comparing the two apps' screenshots on 2026-11-30, with the fix for each.

## Evidence

**Claude Desktop** (Next.js app "sheets" / D-Notes, port 3000):
1. **While it works:** chat shows a loading preview card ("sheets-dev · Loading…"). The browser pane is open on `localhost:3000`, with a centred "sheets-dev · No answer on :3000" row, a red stop button and a launch.json hint.
2. **Once the page answers:** the chat card becomes a screenshot of the page ("D-Notes · localhost:3000, opened in browser pane"). The pane renders the site, with its favicon and title on the tab and a floating annotation toolbar.
3. **The final reply:** a plain-language report, a runnable `npm run dev` block and the "Your app is running" card.
4. **Earlier screenshot:** the right side stacks Terminal and Browser, each pane with its own header.

**Genie** (same folder "sheets", Vite/Tauri app in `desktop/`, port 1420):
1. **Chat:** `list ›`, then "Started dev server `desktop`" with a card stuck on **Starting… · localhost:55890**, then "Started dev server `desktop-1420`" with a card that says **Stopped**. The reply says it is running at `:1420` and asks "desktop (Tauri) app or web/Next.js app?".
2. **Pane:** "Browser" panel tab, a **Paused – you're in control** badge, Hand back / Stop / Pop out / search / Dev servers 1 / ⋯, then a second tab row "D-Notes", a left-aligned URL, a **blank page**, and the footer "Click and type on the page. Esc or Hand back returns control to Genie."

---

## A. Root cause: the server started, but Genie watched the wrong port

What happened, in order:

1. The model called `preview_start` with `autoPort: true` (no port known).
2. `choose_port` (`crates/genie-tools/src/preview/mod.rs`, around line 597) picked a free port, **55890**, and passed it as `PORT`.
3. Vite ignores `PORT`. Tauri templates set `server.port: 1420, strictPort: true`, so the server listened on **1420**.
4. The readiness loop (`mod.rs`, around line 397) only checks the known port once one is set:
   `Some(p) => port_open(p)`. It never falls back to the ports the process tree actually opened (`probe.listening_ports()`, which only runs when the port is `None`). So the server stayed **Starting** until the ready timeout, and the card never changed.
5. The model then started a second entry, `desktop-1420`, with `port: 1420`. That port was taken by the first server, so the start failed and the card shows **Stopped**.
6. The model saw `:1420` answering, reported "running", and also asked the user which app to run.

### Fixes (engine)

- **A1. Detect the real port.** While a server is starting, accept *either*:
  - the expected port answering, *or*
  - any port the process tree is listening on (`probe.listening_ports()`), *or*
  - a URL printed in its output (`Local: http://localhost:1420/`, `ready on http://…`, `listening on :PORT`).

  The first one found wins. Update `port` and `url` on the server, so the card shows `localhost:1420`.
- **A2. Don't pass a random port to servers that ignore it.** Read the framework config before choosing:
  - **Vite** (`vite.config.*`: `server.port`, `strictPort`): use that port, never `autoPort`.
  - **Next.js:** 3000 / `-p`.
  - **Tauri:** `devUrl` in `src-tauri/tauri.conf.json`.

  Only use `autoPort` for servers known to honour `PORT`.
- **A3. One command, one server.** If a server with the same command and cwd is already running or starting in the session, `preview_start` returns that one ("already running on :1420") instead of creating `…-1420`.
- **A4. A clearer timeout result.** When a server isn't ready in time, the tool result names the ports the tree *is* listening on and the last output lines. That way the model attaches to the server with `url` instead of starting another one.
- **A5. Decide, don't ask.** Prompt and tool description: when a project has one obvious app (or a `launch.json` entry), run it. Ask only when two runnable apps are genuinely equal. In this repo the folder the user opened is `sheets`; prefer the app at the root or the one in `launch.json`.

Tests:
- A fixture server that ignores `PORT` and listens on a fixed port: it becomes Running on the real port.
- A server that prints `Local: http://localhost:NNNN/`: the URL is detected.
- A second `preview_start` with the same command returns the running server.
- A Vite config with `strictPort` makes `choose_port` keep 1420.

---

## B. Chat (transcript)

| # | Claude Desktop | Genie today | Fix |
|---|---|---|---|
| B1 | One preview card per server | Two cards (`desktop` stuck, `desktop-1420` stopped) | A1 + A3 |
| B2 | Card is a big preview: a grey frame with a centred globe icon and "‹name› · Loading…" while starting, then a **screenshot of the page** (top of the page, cropped) | Text-only row: dot, name, "Starting… · localhost:55890", Open / Stop | New `PreviewCard` in `Transcript.tsx` (replaces `ServerCard`): 16:9-ish frame, placeholder → screenshot from `browser_screenshot` / a capture after ready, then title + subtitle under it |
| B3 | Card footer: page **title** in bold ("D-Notes"), subtitle "localhost:3000, opened in browser pane"; buttons **Open** (filled, small) and **⋯** | Name in mono, state text, Open (ghost with globe) / Stop | Title from the page `<title>` (fallback: server name), subtitle from URL + "opened in browser pane". Stop moves into **⋯** (Stop, Restart, Copy URL, Open in system browser, Show logs) |
| B4 | Card states: Loading… → screenshot. A server error shows on the card | Starting / Running / Stopped / Failed text | Map states: `starting` → placeholder + "Loading…"; `running` → screenshot; `failed` → placeholder with error line + Retry; `exited` → last screenshot dimmed + "Stopped" + Start |
| B5 | Tool calls fold into one row: "Created launch.json, started preview, capturing page 3 times, and 2 more actions, 4 failed **+11**" | Each step on its own row; `preview_start` is excluded from folding (`Transcript.tsx` ~719) | Let `preview_start` / `preview_*` / `browser_*` fold. Add verbs: "created launch.json", "started preview", "capturing page N times", "and N more actions". Failures as plain text "N failed", not a red badge. Show the diff-line count (**+11**) in green when the group edited files |
| B6 | No bare tool names | Row reads `list ›` | `toolInfo.ts` ~94: `list` with no path becomes "Listed files"; with a path, "Listed ‹folder›" |
| B7 | **Checklist card** while working: ✓ Look at how the app is launched · ✓ Start the dev server · ○ Open and check the app in browser (done items grey with a check, the current item with a spinner) | None for this flow | Use the existing task list (`TasksPanel` / todo tool) inline in the transcript as a card. The model's plan for "run the app" has these three steps |
| B8 | **Live status line**: orange animated dots, "Checking the home page responds 1m 9s ›", then "Capturing page 1m 41s ›", with a small **thumbnail** of the page at the right edge | Generic in-progress row | Status row shows the current tool's progress text + elapsed timer. For `browser_screenshot`, show a mini thumbnail on the right |
| B9 | Final reply: what runs and where (link), what was checked on the page (real data), what changed (`.claude/launch.json`, not committed), "Next time you can also start it yourself:" | "Started the app." plus a note about a second process plus a question | Prompt guidance for the end of a run: report the URL, what was verified, the files written, and how to run it yourself. No question unless blocked |
| B10 | Runnable command block `npm run dev` with **▶ run** and **copy** buttons | Not present | Code blocks whose language is shell, or which are a single command, get ▶ (runs via `preview_start` / terminal) and copy |
| B11 | **"Your app is running"** callout: "Try it out in the browser pane.", with an orange monitor icon on the right | Not present | New callout shown after a turn whose last server action succeeded; click focuses the browser pane |
| B12 | Links in text are blue and underlined (`http://localhost:3000`, `.claude/launch.json`); file links open the file | `http://localhost:1420/` shown as inline code | Prompt: write URLs and paths as links. Renderer: local file paths open in Files |
| B13 | Under the reply: nothing extra in these shots | Copy / retry plus "43k tokens (43k in · 209 out) · 2m 46s" | Keep (Genie feature), but show it only on hover of the last reply, so the end of the run reads like Claude's |
| B14 | Reply text is a serif face (Claude's chat font) | Sans (Segoe) | Appearance already has a chat font. Decide whether the default should be serif for assistant text (open question 3) |
| B15 | Card colours: dark surface with subtle border, image frame grey `#2a2a2a`-ish | Card matches our tokens | Use `--surface` / `--border-subtle`; image frame `--surface-hover` |

## C. Browser pane

| # | Claude Desktop | Genie today | Fix |
|---|---|---|---|
| C1 | Opens by itself when the server starts, and the globe icon in the top bar shows as active | Opened, but under a separate "Browser" panel tab | Auto-open stays. The panel tab strip goes away in favour of top-bar toggles (D1) |
| C2 | Header row: tabs (favicon + page title + ×), **+**; right side: layout (split) button, **⋯**, pop-out (picture-in-picture), maximize, close | Two rows: the panel tab "Browser" + a page tab row "D-Notes", plus a toolbar row | One header row as in Claude: page tabs on the left, the five buttons on the right |
| C3 | No take-over banner | **"Paused – you're in control"** badge, **Hand back**, **Stop**, **Pop out**, search, **Dev servers 1**, ⋯ always visible | Remove the always-on toolbar. Take-over: show a slim banner *only* while the agent is paused for the user, with Hand back inline. Stop goes into ⋯. Search is Ctrl+F only. Dev servers move into ⋯ and the empty state. (This reverses ticket 47's "keep take over…" choice for the visible UI; the feature stays.) |
| C4 | Nav row: ← → ↻ as thin arrows; URL **centred** in a rounded field; an **element-picker** arrow at the far right | Chevrons, URL left-aligned with `http://`, no picker in the bar | Use arrow icons; centre the URL and hide the scheme for localhost; add the picker button (existing element select, Cmd+Shift+S) |
| C5 | While loading: a spinner in the URL field and on reload | Not shown | A small spinner at the left of the URL field while the page loads |
| C6 | Server booting: a centred row with a spinner, name, "No answer on :3000" and a **red stop** button. Footer text: "Run a server to preview your app, or enter a URL. Edit this list in .claude/launch.json." | Blank page | New pane state "server starting": the rows from `launch.json` with live state (spinner / No answer on :port / stop) |
| C7 | Empty pane with a dev server found: "Dev server found. Each Run button saves its command to this project's .claude/launch.json and starts it on this computer." List rows: icon, `npm run dev`, "Next.js :3000", **Run**; "← Back to browsing" | URL field only | Empty state lists detected scripts (`package.json` scripts, framework and port detection) with Run. Run saves to `launch.json` and starts the server |
| C8 | Page renders | **Blank page** at `localhost:1420` | Investigate: (a) the take-over state hides frames? (b) a Tauri front end that throws without `window.__TAURI__`? Capture console errors (ticket 47 phase 3) and show "The page reported errors" in the pane when it stays blank |
| C9 | Floating annotation toolbar at the bottom centre: pick, pen, box, text, × | Not present | New overlay toolbar for marking up the page and sending it to the composer (builds on element select) |
| C10 | No footer hint | "Click and type on the page. Esc or Hand back returns control to Genie." | Only while paused for the user (C3) |
| C11 | Tab shows the site's **favicon** | Text only | Read the favicon from the CDP target info |

## D. Panel layout and top bar

| # | Claude Desktop | Genie today | Fix |
|---|---|---|---|
| D1 | Top bar on the right: toggles **list (tasks)**, **terminal**, **± (changes)**, **globe (browser)**, **folder (files)**, **⋯**. Each opens or closes its pane; the active one is highlighted | A list icon and a panel toggle; panes picked from a tab strip inside the panel | Top-bar toggles replace the in-panel tab strip (`RightPanel.tsx`) |
| D2 | Panes **stack vertically** (Terminal above Browser) with a divider; each has its own header (title or tabs, +, ⋯, pop-out, maximize, close) | One pane visible at a time | `RightPanel` becomes a vertical stack of open panes with resizable dividers. Maximize makes one pane fill the panel; close removes it |
| D3 | Terminal pane header: "›_ Terminal", +, then ⋯, pop-out, maximize, × | Terminal is a panel tab | Same header component as the browser (C2) |

## E. Launch config

| # | Claude Desktop | Genie today | Fix |
|---|---|---|---|
| E1 | `.claude/launch.json`; the user is told it was created and isn't committed | `.genie/launch.json` (`preview/config.rs` `LAUNCH_FILE`) | Read `.claude/launch.json` when present (same format). Write to the file that exists, else `.genie/launch.json` (open question 1) |
| E2 | The first run writes the entry, and later runs and the Run buttons reuse it | Model guessed the command twice | A2 + A3, and the tool description tells the model to read `launch.json` first |

## F. Motion and feel

The screenshots are stills, so these are taken from Claude Desktop's visible states. Check each against a screen recording before polishing.

- **F1. Preview card swap:** placeholder to screenshot as a short cross-fade (~200 ms, `--ease-out`); the frame height doesn't jump (fixed aspect ratio).
- **F2. Status line dots:** three orange dots pulsing in sequence while a step runs. The timer ticks every second.
- **F3. Checklist items:** the current item shows a small spinner; when done it turns into a grey check (fade).
- **F4. Folded tool rows:** the summary text updates in place as actions are added ("capturing page 3 times"); no row jumps.
- **F5. Browser pane open:** slides in from the right and the chat column shrinks smoothly (we already animate panel width; keep ≤ 280 ms).
- **F6. Pane split:** dragging the divider is live; maximize/restore animates height.
- **F7. URL field spinner:** while the page loads; reload icon spins once.
- **F8. "Your app is running" card:** fades and rises in (`row-in`-style, 8 px) after the final reply.
- **F9. Reduced motion:** all of the above respect `prefers-reduced-motion` (tokens already zero the durations).

## Plan (order)

1. **Engine:** A1–A4, with tests. This alone makes "run the app" work: one server, Running on :1420, card updates.
2. **Prompt and tool text:** A5, B9, B12, E2.
3. **Chat:** B2–B4 (preview card with screenshot), B5–B6 (folding and labels), B8 (status line + timer), B10–B11 (run block, "Your app is running"), B7 (checklist).
4. **Browser pane:** C2–C7, C10–C11. Investigate and fix C8.
5. **Panel layout:** D1–D3 (top-bar toggles, stacked panes).
6. **Launch file:** E1.
7. **Polish:** F1–F9, C9 (annotation toolbar), B13–B15.

## Done when

- "run the app" in a Vite/Tauri folder (strict port 1420) and in a Next.js folder (3000): one server card, which goes Loading… → screenshot; the pane opens on the right URL and renders; the reply ends with the report, the command block and the "Your app is running" card. No duplicate server, no question.
- The pane shows "No answer on :port" with stop while the server boots, and the Run list when none is running.
- Top-bar toggles open Terminal and Browser stacked, as in the Claude screenshot.
- Side-by-side screenshots of Genie and Claude for the same states match: layout, labels and states.

## Open questions

1. Launch file: also *write* `.claude/launch.json` (shared with Claude Code), or only read it and keep writing `.genie/launch.json`?
2. Take-over controls: OK to hide Hand back / Stop / Pop out / Dev servers behind ⋯ and a paused-only banner (reverses ticket 47's choice to keep them visible)?
3. Chat font: should assistant text default to a serif face like Claude's, or stay sans?

## Status

- 2026-11-30: written from the screenshot comparison. Root cause A confirmed in code (`preview/mod.rs` readiness loop, `choose_port`).
- 2026-11-30: on `feat/run-app-parity` (not pushed):
  - **Done:** A1–A5, B2–B8, B10–B13, C2–C4, C6, C7, C10, D1–D3, E1.
  - **Decisions taken without an answer** (easy to change):
    - Q1: read `.claude/launch.json` when it is the only file, and write to the file in use.
    - Q2: take-over controls are in ⋯, with a paused-only banner.
    - Q3: chat font unchanged.
  - **Left:**
    - C5: page-loading spinner in the URL field.
    - C8: the blank page at `:1420`, which needs a live repro.
    - C9: the annotation toolbar.
    - C11: favicons.
    - B9: the reply wording, prompt only, verified live.
    - B14: the font.
    - B15 and F1–F9: polish, to check against a screen recording.
  - **Tests:** 4 new engine tests (ports), 1 new detection test, and new desktop tests (folded wording, `list` label, command blocks, timer). Not run against a real provider yet.
