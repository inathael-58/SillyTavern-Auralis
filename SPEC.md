# SPEC: SillyTavern-Auralis (v0.1.x Baseline & v0.2 Roadmap)

Client-side SillyTavern extension for on-demand, tap-to-speak narration using **Gemini TTS (`v1beta`)**. Works identically on SillyTavern (hosted/VPS without server plugins) and TauriTavern (iOS/iPadOS).

## 0. Strict Scope & Non-Goals (Do Not Over-Engineer)
Implement **only** what is specified for the active release phase. Do not add speculative abstractions, frameworks, build steps, or unscheduled features.
- **Pure ES Modules + Vanilla JS + CSS** (no TypeScript, no bundler, no npm runtime dependencies).
- **Direct Gemini API only** through v0.2.x (no Cloudflare Worker proxy, no OpenAI-compatible wrapper, no Azure/Edge TTS — deferred to v0.3+).
- **No auto-play on message arrival** (iOS blocks ungestured audio and swipes waste TTS spend). All playback — single clip or message queue — is strictly user-initiated.
- **No multi-speaker single-request API stitching** in v0.1.x–v0.2.x (v0.2.1 stitches client-side WAV clips from the per-segment queue instead).
- **No batch `.zip` export** (single `.wav` clip in v0.1.x; single stitched `.wav` message export in v0.2.1).
- **No persistent IndexedDB audio cache** (session LRU cache only, to protect iOS storage quotas).
- **No server plugins** or `server.js` changes.

---

## 1. Identifiers & File Layout
- **Display Name:** `Auralis`
- **Repo / Folder:** `SillyTavern-Auralis`
- **Settings Key:** `extensionSettings.auralis` (fallback `extension_settings.auralis`)
- **CSS / Palette Prefix:** `aur` (`--aur-*`, `--aur-p-*`, `html.aur-pal`, `body.aur-disabled`)
- **Slash Command:** `/auralis` (`toggle`, `on`, `off`, `debug`)

```text
SillyTavern-Auralis/
├── manifest.json          # ST extension manifest (display_name: "Auralis", js: "index.js", css: "style.css")
├── index.js               # Entry point, ST events, wand menu toggle, version check/reload, /auralis commands
├── style.css              # All UI styles (theme-palette overrides, iPhone-safe settings, bottom sheet)
├── theme-palette.js       # Shared theme-palette.js module (copy as-is; do not rewrite)
├── diagnostics.js         # Shared diagnostics.js module (copy as-is; do not rewrite)
├── src/
│   ├── lib.js             # Pure logic (no DOM, no ST imports): text cleaner, speaker resolver, cache key, filename, semver
│   ├── state.js           # Default settings, migration, per-bot read-only lookup & updateBot persistence
│   ├── api.js             # Gemini TTS API client, response audio extractor, PCM-to-WAV wrapper
│   ├── audio.js           # Single <audio> player, LRU Blob URL cache (max 40), .wav export (iOS Share Sheet)
│   ├── dom.js             # Inline speaker buttons (<q>, <p>), long-press trigger, selection popup
│   ├── sheet.js           # Long-press bottom sheet (voice override + export .wav)
│   └── settings-ui.js     # Extensions-drawer settings panel, version tools, Voice Library form, Diagnose
└── test/
    ├── lib.test.mjs       # Pure logic unit tests
    ├── state.test.mjs     # Settings & per-bot state unit tests
    ├── api.test.mjs       # Gemini audio extraction & PCM/WAV unit tests
    └── version.test.mjs   # Manifest/VERSION parity & reload file list checks
```

---

## 2. Gemini 3.8 Flash TTS API Contract (`src/api.js` — v0.1.x Baseline)
- **Endpoint:** `POST https://generativelanguage.googleapis.com/v1beta/interactions?key=<API_KEY>`
- **Default Model:** `gemini-3.8-flash-tts`
- **Payload:**
```json
{
  "model": "gemini-3.8-flash-tts",
  "input": [
    {
      "type": "user_input",
      "content": [
        {
          "type": "text",
          "text": "<CLEANED_TEXT>",
          "annotations": [
            {
              "type": "speech_metadata",
              "style": "<OPTIONAL_STYLE>"
            }
          ]
        }
      ]
    }
  ],
  "response_format": { "type": "audio" },
  "generation_config": {
    "speech_config": [{ "voice": "<VOICE_ID_OR_PRESET>" }]
  }
}
```
- **Rules:**
  - **Never** prepend style instructions or speaker names into `text` for Gemini 3.8 models (Gemini 3.8 reads `text` literally). Put tone/emotion only in `speech_metadata.style` (omit `annotations` if `style` is empty).
  - `voice` accepts either a preset name (e.g., `Charon`) or a Voice Design ID (`voice_...`).
  - Extract audio payload across `outputs[]`, `output_audio`, and `candidates[]` response shapes; wrap raw PCM (`audio/L16`, `audio/pcm`) with a valid 44-byte RIFF/WAVE header if no container header is present.
  - **Text Cleaning:** Strip hidden HUD/code tags, markdown emphasis (`*`, `_`, `` ` ``), and excessive whitespace before sending. If cleaned text is empty, abort without calling API.
  - **Errors:** Surface HTTP status + concise Thai fix hint inline/via `toastr` (e.g., `API ตอบ 401 · ตรวจ API Key ในการเชื่อมต่อ`).

---

## 3. Audio Playback, Cache & Export (`src/audio.js`)
- **Single Active Player:** Only one `<audio>` plays at a time. Tapping another button stops the current clip and resets its button state.
- **iOS Autoplay Compliance:** Trigger `audio.play()` synchronously inside the user tap/click flow (or prime the `<audio>` element on tap before `await fetch`).
- **Session LRU Cache:** `Map` keyed by `${voiceId}::${style}::${cleanedText}` (upgraded in v0.2.0 to include `model`), capped at **40 entries**. Evict oldest and call `URL.revokeObjectURL()` on eviction.
- **Single-Clip `.wav` Export:**
  - Filename format: `auralis_<speaker>_<YYYYMMDD_HHmmss>.wav` (sanitized).
  - On iOS/iPadOS (where `navigator.canShare?.({ files: [file] })` is true): use `navigator.share({ files: [file], title })` to open the native iOS Share Sheet ("Save to Files").
  - Fallback on desktop: `<a download>` with object URL (revoked after 60s).

---

## 4. Chat DOM, Speaker Routing & Controls (`src/dom.js`, `src/sheet.js`)

### 4.1 Quick On/Off
- **Wand Menu (`#extensionsMenu`):** Single item `[fa-volume-high] Auralis: เปิด` / `Auralis: ปิด`.
- **Per-Bot Default:** Setting `defaultEnabledForNewBots` (default: `false`). Toggling updates the current bot's enabled state without persisting untouched bots.
- **When Disabled:** Add `body.aur-disabled` (hides all `.aur-btn` via CSS), stop active audio, and disable selection popup.
- **Slash Command:** `/auralis toggle|on|off|debug`.

### 4.2 Inline Speaker Buttons
- Hook `CHARACTER_MESSAGE_RENDERED`, `MESSAGE_UPDATED`, and `CHAT_CHANGED`. Idempotent, message-scoped injection (never duplicate buttons or inject inside excluded HTML card elements such as `iframe, svg, table, template, noscript`).
- **Quote Button:** Append `.aur-btn.aur-btn-quote` after each `<q>` inside `.mes_text` (when `showQuoteButtons` is enabled).
- **Narration Button:** Insert `.aur-btn.aur-btn-narr` after each non-empty narration run in a `<p>` (when `showNarrationButtons` is enabled). Quotes separate runs, and line breaks within a run are read as spaces. Clicking reads that run.
- **Button States (Font Awesome only, no emoji):**
  - Idle: `<i class="fa-solid fa-volume-high"></i>` (`opacity: 0.55`)
  - Loading: `<i class="fa-solid fa-spinner fa-spin"></i>`
  - Playing: `<i class="fa-solid fa-stop"></i>` (`color: var(--aur-p-accent)`)
  - Error: `<i class="fa-solid fa-triangle-exclamation"></i>` (`color: var(--aur-p-danger)`)
- **Interactions:**
  - **Tap (`click`):** Play/Stop with resolved voice.
  - **Long-press (~450ms):** Open Bottom Sheet for that clip. Must set a `skipClick` flag to swallow **only** the single following `click` event (reset on next `pointerdown`).

### 4.3 Speaker Resolution Order (for `<q>`)
1. Explicit attribute on `<q>` or closest wrapper: `data-speaker="<name>"` (for Regex/Prompt tags).
2. Exact match against current bot's `voiceMap` keys appearing immediately before `<q>` in the same paragraph (e.g., `ชื่อตัวละคร: "..."`).
3. Message author (`mes.name`) if matched in `voiceMap`.
4. Current bot's **Default Character Voice**.
5. Fallback to first voice in Voice Library (if library is empty, show toast: `"ยังไม่มีเสียงในคลัง · เพิ่มเสียงในหน้าตั้งค่า Auralis"`).

*(Narration `<p>` buttons always use the current bot's **Narrator Voice**.)*

### 4.4 Selection Popup
- When `showSelectionPopup` is enabled and Auralis is active, selecting non-empty text inside `.mes_text` shows a compact pill below the selection (flipping above only near the bottom edge, avoiding iOS's native Copy bar): `[fa-volume-high] อ่าน`.
- Tap reads selected text with Narrator Voice; long-press opens the Bottom Sheet.

### 4.5 Long-Press Bottom Sheet (`src/sheet.js`)
- Full-screen backdrop (`position: fixed; left: 0; right: 0; top: 0; height: 100vh; height: 100dvh; z-index: 10050;`) with opaque bottom sheet (`background: var(--aur-p-surface)`).
- **Trap Guards:**
  - Un-hide sheet **before** rendering content inside `try/catch`.
  - Backdrop ignores clicks for **450ms** after opening (`Date.now() - openedAt > 450`).
  - Visible close button (`fa-xmark`, `aria-label="ปิด"`) inside safe area.
  - `Escape` closes the sheet.
- **Contents:**
  - Clip preview (2-line clamp) + current resolved voice label.
  - Voice override list from Voice Library (tap to immediately play with that voice).
  - Primary action button: `[fa-download] ส่งออก (.wav)` (uses cached blob if available, otherwise fetches then exports).

---

## 5. Settings Panel UI (`src/settings-ui.js`)
Rendered inside `#extensions_settings2` (fallback `#extensions_settings`) as a standard ST `inline-drawer`, with `v<VERSION>` next to **Auralis** in the header and top-bar **เช็คเวอร์ชัน** / **โหลดเวอร์ชันล่าสุด** controls.

### Sections
1. **การเชื่อมต่อ (Connection):**
   - `API Key` (`type="password"`) + button **ทดสอบ**.
   - *(v0.2.0)* `โมเดลเสียง` `<select>` + conditional custom Model ID input.
   - Inline status line (`overflow-wrap: anywhere`) for success/error feedback.
2. **การทำงาน (Behavior):**
   - Checkboxes: เปิดใช้งานในบอทนี้, ปุ่มท้ายบทพูด (`<q>`), ปุ่มท้ายบรรยาย (`<p>`), ลากคลุมเพื่ออ่าน, แคชเสียงในเซสชัน, เปิดอัตโนมัติสำหรับบอทใหม่.
   - *(v0.2.0)* `ความเร็วเสียง` selector (`0.85x` / `1.0x` / `1.15x` / `1.25x`).
   - *(v0.2.3)* Checkbox: ข้ามข้อความ OOC.
3. **คลังเสียง (Voice Library):**
   - Empty state: `"ยังไม่มีเสียงในคลัง · กด เพิ่มเสียง เพื่อใส่ Voice ID"` + button **เพิ่มเสียง**.
   - List of saved voices: label, truncated `voiceId`, buttons **ทดสอบ**, **แก้ไข**, **ลบ**.
   - Inline/collapsible add/edit form: `ชื่อเรียก`, `Voice ID หรือชื่อเสียง`, `Style เริ่มต้น` + buttons **บันทึก**, **ยกเลิก**.
4. **เสียงของบอทนี้ (Bot Mapping):**
   - If no chat is open: `"เปิดแชทเพื่อตั้งค่าเสียงของบอทนี้"`.
   - Select **เสียง Narrator**, Select **เสียงตัวละครหลัก**, and compact NPC mapping rows (`ชื่อตัวละคร` + Voice select + **ลบ**) with **เพิ่มตัวละคร**.
5. **วินิจฉัย (Diagnostics):**
   - Version display + button **วินิจฉัย** + read-only `<textarea>` + button **คัดลอก**.

---

## 6. UI, Theme & Mobile Engineering Guardrails (Mandatory)
1. **Theme Palette (`theme-palette.js`):**
   - Initialize via `installThemePalette({ prefix: 'aur' })` in `try/catch` before rendering.
   - Override `--SmartTheme*` variables inside `html.aur-pal :is(#aur_settings, #aur_sheet)` and style inputs with `--aur-p-surface2` / `--aur-p-fg` / `--aur-p-line`.
   - All information surfaces (settings, bottom sheet, cards, mini-player) must be **opaque** (`--aur-p-surface` without `rgb(from ...)`).
   - One accent (`--aur-p-accent` with `--aur-p-on-accent`; `--aur-p-accent-text` for text), one grey family (`--aur-p-fg/muted/line`), no literal `#888`/hex state colors, no gradients/glows, no emoji icons in chrome.
   - Shape lock on `:root`: `--aur-r-pill: 999px; --aur-r-card: 12px; --aur-r-ctl: 6px; --aur-r-tag: 4px;`.
2. **iPhone Settings Overflow Prevention:**
   - Root container `.aur-settings` MUST have: `contain: inline-size; max-width: 100%; overflow-wrap: anywhere;` (never `contain: layout/paint/content/strict`).
   - Every `<select>` option text must be short (≤ 20 Thai chars); put explanations in `<small class="aur-hint">`.
   - Every flex row with label + input/select MUST use zero-basis sizing:
     - label: `flex: 1 1 0; min-width: 0;`
     - control: `flex: 1.5 1 0; width: 0; min-width: 0; margin: 0;`
3. **Motion & Labels:**
   - Transitions `≤ 300ms cubic-bezier(0.23, 1, 0.32, 1)` on `transform`/`opacity` only; disable under `body.reduced-motion` and `prefers-reduced-motion: reduce` (keep busy spinners turning slower).
   - Consistent Thai button labels everywhere: **บันทึก**, **ยกเลิก**, **ปิด**, **ลบ**, **แก้ไข**, **ทดสอบ**, **ส่งออก**, **ลองใหม่**, **คัดลอก**, **วินิจฉัย**, **เช็คเวอร์ชัน**, **โหลดเวอร์ชันล่าสุด**, **ข้าม**, **หยุด**.

---

## 7. Verification Plan (Scoped — No Redundant Loops)
1. Syntax check all JS modules (`node --check`).
2. Verify `manifest.json` is valid JSON, paths match, and `manifest.json` version equals `VERSION` in `index.js`.
3. Run unit tests (`node --test test/*.test.mjs`).
4. Run static checks (no emoji in UI chrome, no `%` height or `transform` on fixed overlays, zero-basis flex on selects, `contain: inline-size` on `.aur-settings`, all reload `FILES` exist on disk).
5. Stop when complete and present a concise summary of changed files for manual verification on iPhone/TauriTavern.

---

## 8. v0.2 Roadmap & Specification (iPhone-First Upgrades)

Each phase ships as its own focused PR and minor/patch release so mobile regressions stay isolated and easy to verify.

### 8.1 Phase `v0.2.0` — Model Selector, Playback Speed & Per-Clip Style Override
**Goal:** Let users control API spend across Gemini TTS models and tweak delivery speed/tone on the fly without editing the Voice Library.

- **Settings (`src/state.js`, `src/settings-ui.js`):**
  - Add `model` (default: `'gemini-3.8-flash-tts'`), `customModel` (default: `''`), and `playbackRate` (default: `1`).
  - Under **การเชื่อมต่อ**, add `<select>` **โมเดลเสียง** with short options (≤ 20 chars):
    - `3.8 Flash TTS` → `gemini-3.8-flash-tts`
    - `3.8 Flash Lite` → `gemini-3.8-flash-lite-tts`
    - `2.5 Flash TTS` → `gemini-2.5-flash-preview-tts`
    - `2.5 Pro TTS` → `gemini-2.5-pro-preview-tts`
    - `กำหนดเอง` → `__custom__` (shows text input **ชื่อโมเดล** below)
  - Show a compact `<small class="aur-hint">` under the selector when a `2.5` model is active: `"รุ่น 2.5 ใช้ได้เฉพาะชื่อเสียง preset ของ Gemini (ไม่รองรับ voice_...)"`.
  - Under **การทำงาน**, add `<select>` **ความเร็วเสียง** (`0.85x`, `1.0x`, `1.15x`, `1.25x`).
- **Dual-API Routing (`src/api.js`):**
  - Resolve effective model: `settings.model === '__custom__' ? settings.customModel.trim() : settings.model`.
  - **Gemini 3.8 / Interactions path (default):** `POST /v1beta/interactions` (existing payload; tone strictly via `speech_metadata.style`).
  - **Gemini 2.5 path (when effective model matches `/^gemini-2\.5-/i`):**
    - Endpoint: `POST https://generativelanguage.googleapis.com/v1beta/models/<MODEL>:generateContent?key=<API_KEY>`.
    - Payload: `{ contents: [{ parts: [{ text: style ? `${style}: ${cleaned}` : cleaned }] }], generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voiceId } } } } }`.
    - Reject `voice_...` IDs before fetching with a clear Thai message: `"รุ่น 2.5 ไม่รองรับ Voice Design ID (voice_...) · เปลี่ยนเป็นเสียง preset หรือใช้รุ่น 3.8"`.
- **Cache Key (`src/lib.js`, `src/audio.js`):**
  - Update `buildCacheKey(model, voiceId, style, cleanedText)` (keeping backward-safe handling if called with 3 args in legacy tests or updating tests in lockstep) so switching models never serves stale cached clips.
- **Playback Speed (`src/audio.js`):**
  - Apply `player.playbackRate` whenever playback starts and immediately when the user changes speed (without re-calling the API).
- **Per-Clip Style & Speed in Bottom Sheet (`src/sheet.js`):**
  - Add an editable **Style เฉพาะคลิปนี้** input initialized from `voice.style`, plus 5 quick-tap preset chips (`กระซิบ`, `นุ่มนวล`, `เข้มขรึม`, `เศร้า`, `ตื่นเต้น`). Changes apply only to this sheet playback/export and never mutate the saved Voice Library entry.
  - Add a compact playback speed toggle row (`0.85x` / `1.0x` / `1.15x` / `1.25x`) synced with settings.

### 8.2 Phase `v0.2.1` — Tap-to-Play Message Queue, Prefetch, Mini-Player & Single-WAV Export
**Goal:** One-tap continuous listening for a full message (alternating Narrator and character voices smoothly) plus single-file `.wav` export for iOS.

- **Message Play Trigger (`src/dom.js`):**
  - Inject a single `[fa-headphones]` (or `[fa-volume-high]`) button into `.extraMesButtons` of each message when Auralis is enabled. Strictly user-initiated on tap.
- **Pure Segmenter (`src/lib.js`):**
  - Extract ordered `{ kind: 'narr' | 'quote', text, speaker, voice }` segments from a message's DOM/structure in reading order, reusing the exact speaker resolution rules from Section 4.3 and `EXCLUDED` filters from Section 4.2.
- **Queue + 1-Clip Prefetch (`src/audio.js`):**
  - Play segments sequentially on the **single `<audio>` element** (never create a second `<audio>`, keeping iOS user activation intact across clips).
  - While segment `i` is playing, prefetch segment `i + 1` in the background (aborting the prefetch controller immediately on Stop/Skip/Chat Change).
- **Compact Mini-Player (`src/dom.js` / `style.css`):**
  - Visible **only** while a message queue is active; anchored cleanly above `#send_form` (or viewport bottom safe area) without `transform` on `position: fixed`, opaque `--aur-p-surface`, touch targets ≥ 44px.
  - Displays current speaker label, progress (`2/6`), and buttons: **ข้าม** (`fa-forward-step`), **หยุด** (`fa-stop`), and **ส่งออก (.wav)** (`fa-download`).
- **Client-Side WAV Stitcher (`src/lib.js`, `src/audio.js`):**
  - Pure function `stitchWavBuffers(wavArrayBuffers, gapMs = 180)` that validates/parses PCM chunks from WAV clips, inserts a short silence gap between turns, and outputs one standard 44-byte-header `.wav` Blob (exportable directly through the existing `exportWav()` iOS Share Sheet flow).
  - Fetch any uncached segments before stitching; handle iOS `userActivation` expiry with the same "tap again to open Share Sheet" pattern used in `src/sheet.js`.

### 8.3 Phase `v0.2.3` — Smart Chunking & OOC/Noise Filter
*(Note: `v0.2.2` shipped the inline-speaker placement hotfix in PR #8/#9.)*
**Goal:** Prevent timeouts or end-of-clip degradation on very long Thai paragraphs, and avoid paying to voice OOC/system notes.

- **Thai-Safe Smart Chunking (`src/lib.js`):**
  - Pure function `chunkText(text, maxChars = 450)` using `Intl.Segmenter('th', { granularity: 'sentence' })` (with word-segmenter fallback for run-on Thai sentences) so long narration paragraphs or large selections never split mid-word.
  - Feed chunks into the same single-player sequential queue + 1-chunk prefetch from v0.2.1.
- **OOC Filter (`src/lib.js`, `src/settings-ui.js`):**
  - Setting `stripOocBlocks` (default: `true`) with toggle **ข้ามข้อความ OOC** under **การทำงาน**.
  - Strip only explicit OOC markers — `(OOC: ...)`, `[OOC: ...]`, `((...))` — never ordinary narrative parentheses `(...)`.

### 8.4 Deferred to `v0.3+` (Explicitly Out of Scope for v0.2)
- Auto-play on AI message arrival.
- `.zip` batch export.
- Non-Gemini TTS providers (OpenAI-compatible, Azure, Edge) or Cloudflare Worker proxy.
- Persistent IndexedDB audio storage.
