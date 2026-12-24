# Auralis — handoff for coding agents

Repo `inathael-58/SillyTavern-Auralis` · SillyTavern extension · version **0.1.0** · default branch `main` · handoff written 2026-12-23.

Read `SPEC.md` before writing code. Follow its exact scope, API contract, UI guardrails, and non-goals.

Before changing or syncing shared modules or creating an extension, read `AGENTS.md` in `inathael-58/TavernKit`.

## What it does

On-demand, tap-to-speak narration inside SillyTavern chats using **Gemini 3.8 Flash TTS (`v1beta`)**. Injects inline speaker buttons after `<q>` (dialogue) and `<p>` (narration), supports text-selection reading, separates Narrator and per-character voices (preset voices or Voice Design `voice_...` IDs), and exports single `.wav` clips (using iOS Share Sheet on iPhone/iPad).

## Where its data lives

`extension_settings.auralis` (API key, behavior toggles, Voice Library, per-bot enabled state and voice map). Audio clips live in an in-memory LRU `Map` (max 40 Blob URLs) for the current session only — never persisted to IndexedDB or server.

## Talks to

`globalThis.Auralis`. Uses `SillyTavern.getContext()` only (no internal ST module imports). Calls `POST https://generativelanguage.googleapis.com/v1beta/interactions` directly.

## Files

- `SPEC.md` — Source of truth for v0.1.0 scope, API payload, UI layout, and non-goals.
- `diagnostics.js` — Shared file (same in every repo). Copy whole; never edit here only.
- `theme-palette.js` — Shared file (same in every repo). Copy whole; never edit here only.
- `manifest.json` — ST extension manifest (`display_name: "Auralis"`, `js: "index.js"`, `css: "style.css"`).
- `index.js` — Entry point (`const VERSION = '0.1.0'`), ST events, wand menu toggle, `/auralis` slash commands.
- `style.css` — Extension styles using `--aur-*` / `--aur-p-*` tokens and `theme-palette.js`.
- `src/lib.js` — Pure logic (no DOM, no SillyTavern imports): text cleaning, speaker resolution, cache key builder, export filename sanitizer.
- `src/state.js` — Default settings, migration, per-bot enable/mapping helpers.
- `src/api.js` — Gemini 3.8 Flash TTS (`v1beta`) fetch + base64 WAV decoder.
- `src/audio.js` — Single `<audio>` player, LRU Blob URL cache, `.wav` export (iOS Share Sheet + desktop fallback).
- `src/dom.js` — Inline speaker buttons (`<q>`, `<p>`), long-press trigger, selection popup.
- `src/sheet.js` — Long-press bottom sheet (voice override + export `.wav`).
- `src/settings-ui.js` — Extensions-drawer settings panel, Voice Library form, Diagnose section.
- `test/lib.test.mjs` — Unit tests for `src/lib.js` (`node --test test/*.test.mjs`).

## Build, test, release

- No build step, no bundler, no npm runtime dependencies.
- Tests: `node --test test/*.test.mjs` and syntax check (`node --check`). Run before every commit.
- Release: bump `manifest.json` version **and** `const VERSION` in `index.js` together.

## Watch out

- **Strict v0.1.0 scope:** Do not add auto-play queues, Cloudflare Worker proxies, Azure/Edge TTS, multi-speaker stitching, or `.zip` batch export (see `SPEC.md` Section 0).
- **Gemini 3.8 literal reading:** Never prepend style prompts or speaker names into `text`; send tone only in `speech_metadata.style` (omit `annotations` when style is empty).
- **iOS audio & dialogs:** Prime/play `<audio>` within the user tap gesture; never use `window.confirm()`, `window.alert()`, or `window.prompt()`.
- **CSS prefix:** Use `aur` (`--aur-*`, `--aur-p-*`, `html.aur-pal`, `body.aur-disabled`) so it never collides with other extensions.

---

## Rules shared by every inathael-58 SillyTavern extension

These repos were built as one family. The same rules hold in all of them.

### Who uses this and where
- Owner: Kitima (GitHub `inathael-58`), Thai. User-facing text (UI labels, toasts, README) is **Thai**; code comments and commit messages are **English**.
- Runs on **hosted SillyTavern** (a VPS the owner cannot configure: no server plugins, no config changes) and **TauriTavern** (native SillyTavern port) on iPhone and iPad. Phones are the main screen. Every iPhone browser is WebKit, so test assumptions against iOS Safari, not desktop Chrome.
- Installed through SillyTavern → Extensions → Install extension → repo URL. Anything that needs a server plugin is not an option.

### Workflow
- Work on a branch, open a PR, merge into the default branch. Past branches are named `claude/<name>`; use any name you like.
- Commit messages: one English line in the imperative, with the new version in parentheses when it is a release, e.g. `Keep the tray under Quick Dock's z-index (1.6.4)`.
- Change only what the task asks. Do not rewrite or reformat whole files; these files are tuned by hand and a rewrite loses fixes that are not obvious from the code.

### Versions (this has broken several times)
- A release bumps **both** `manifest.json` → `"version"` **and** `const VERSION` in the code (see the repo section for which file). The update toast compares the two; if they differ it loops forever ("tap to load the new version" never goes away).
- After editing `manifest.json`, check it still parses (`node -e "JSON.parse(require('fs').readFileSync('manifest.json'))"`). A commit once left it empty and the extension stopped loading.

### Shared files: copy whole, never edit in one repo only
These files are identical across repos. Never patch them locally. If one must change, bump its version constant and copy the same file to every repo that has it.
- `theme-palette.js` (`PALETTE_VERSION 4`): readable, opaque colors computed from the user's theme.
- `float-colors.js`: adaptive colors for floating buttons.
- `night-palette.js` (`NIGHT_VERSION 1`): dark-room night mode.
- `diagnostics.js`: on-screen Diagnose button (phones have no console).

### Code layout
- Pure logic lives in `lib.js` / `core.js` / `engine.js` with **no DOM and no SillyTavern imports**, so it runs under `node --test`. Keep it that way: put new logic there and test it.
- Run the tests before every commit when the repo has them (`npm test` or `node --test …`, see the repo section).
- Prefer `SillyTavern.getContext()` over importing ST's internal modules (`../../../script.js` etc.); internal imports break when ST updates.
- Each extension exposes itself on `globalThis.<Name>` and some talk to each other (see "Talks to"). Do not rename those globals, events or element ids.

### Phone UI rules (each one cost a release)
- **No `transform` on `position: fixed` elements.** ST puts a 3D perspective on `<html>`; WebKit then draws fixed layers wrongly. Place floating buttons in px from `visualViewport`.
- Size full-screen layers with `100vh` then `100dvh`, never `height: 100%` or `top:0; bottom:0` (can be 0px tall on iPhone).
- Open panels from `click`, not `pointerup`/`touchend` (the same tap otherwise closes it). Let the backdrop ignore clicks for ~450 ms after opening.
- Un-hide the panel first, then render, and catch render errors so they show on screen.
- Settings panel (Extensions tab): long dropdown options and unbroken Thai text widen the whole column on iPhone. Constrain width (`min-width: 0`, `max-width: 100%`, `overflow-wrap: anywhere`) and test at 375 px.
- Respect Reduced Motion, but keep busy spinners turning (slower).

### Look: one visual system
- Information panels are **opaque**; floating buttons may stay translucent.
- Contrast floor on panels: text 4.5:1; icons, accent borders, state colors 3:1. Take colors from the palette variables, never literal hex.
- One accent per extension. One grey family. At most four border radii, defined once as tokens on `:root`.
- Icons are Font Awesome classes (ST already loads them), not emoji. No decorative gradients, glow, sparkles or confetti on extension chrome.
- Old code breaks some of these; apply them to what you touch, don't mass-rewrite.

Full guides are in the `skills/` folder of the handoff pack: `sillytavern-extension-overlays`, `sillytavern-extension-settings-ui`, `sillytavern-theme-colors`. Read the matching one before UI work.

### Thai text
- When writing Thai text that a chat model will read (prompts, greetings), put no space before or after names or `{{user}}`; models copy the spacing.
- Thai has no word spaces. Word splitting uses `Intl.Segmenter('th')`. Keep this in mind for search, keyword matching and line wrapping.

## Efficient Execution & Token Budget
- **Targeted Reads:** Read only files directly relevant to the task. Avoid broad codebase scans when target files are known.
- **No Redundant Reads:** Do not reread an already-inspected file unless it was modified, new evidence requires it, or prior details were lost after context compaction.
- **No Loop Verification:** Reuse findings from previous reads and tool outputs. Do not repeatedly summarize, re-plan, or re-verify established facts.
- **Strict Subagent & Browser Policy:** Never spawn subagents, browser agents, or Playwright unless explicitly requested or strictly required for the task.
- **Scoped Testing:** Run only tests directly related to the changed files or functions (e.g., skip full test suites for CSS/UI tweaks).
- **Stop When Done:** Make focused edits, verify once, then stop immediately and report. If blocked, state the exact blocker instead of repeating the same checks.