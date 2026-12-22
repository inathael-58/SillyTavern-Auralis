# SPEC: SillyTavern-Auralis (v0.1.0)

Client-side SillyTavern extension for on-demand, tap-to-speak narration using **Gemini 3.8 Flash TTS (`v1beta`)**. Works identically on SillyTavern (hosted/VPS without server plugins) and TauriTavern (iOS/iPadOS).

## 0. Strict Scope & Non-Goals (Do Not Over-Engineer)
Implement **only** what is specified here. Do not add extra features, frameworks, build steps, or speculative abstractions.
- **Pure ES Modules + Vanilla JS + CSS** (no TypeScript, no bundler, no npm runtime dependencies).
- **Direct Gemini API only** in v0.1.0 (no Cloudflare Worker proxy, no OpenAI-compatible wrapper, no Azure/Edge TTS).
- **No auto-play / auto-queue** of entire messages on arrival. Playback is strictly user-initiated per tap/selection.
- **No multi-speaker single-request stitching** in v0.1.0 (each button plays its own target text).
- **No batch `.zip` export** in v0.1.0 (single-clip `.wav` export only).
- **No server plugins** or `server.js` changes.

---

## 1. Identifiers & File Layout
- **Display Name:** `Auralis`
- **Repo / Folder:** `SillyTavern-Auralis`
- **Settings Key:** `extension_settings.auralis`
- **CSS / Palette Prefix:** `aur` (`--aur-*`, `--aur-p-*`, `html.aur-pal`, `body.aur-disabled`)
- **Slash Command:** `/auralis` (`toggle`, `on`, `off`, `debug`)

```text
SillyTavern-Auralis/
├── manifest.json          # ST extension manifest (display_name: "Auralis", js: "index.js", css: "style.css")
├── index.js               # Entry point, ST events, wand menu toggle, slash commands
├── style.css              # All UI styles (theme-palette overrides, iPhone-safe settings, bottom sheet)
├── theme-palette.js       # Shared theme-palette.js module (copy as-is; do not rewrite)
└── src/
    ├── state.js           # Default settings, migration, per-bot enable/mapping helpers
    ├── api.js             # Gemini 3.8 Flash TTS (v1beta Interactions API) + text cleaner
    ├── audio.js           # Single <audio> player, LRU Blob URL cache (max 40), .wav export (iOS Share Sheet)
    ├── dom.js             # Inline speaker buttons (<q>, <p>), speaker resolver, selection popup
    ├── sheet.js           # Long-press bottom sheet (override voice + export .wav)
    ├── settings-ui.js     # Extensions-drawer settings panel + Voice Library add/edit form + Diagnose
    └── diagnostics.js     # Ring buffer (opens/closes/errors) + Diagnose report generator
```

---

## 2. Gemini 3.8 Flash TTS API Contract (`src/api.js`)
- **Endpoint:** `POST https://generativelanguage.googleapis.com/v1beta/interactions?key=<API_KEY>`
- **Model:** `gemini-3.8-flash-tts`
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
  - **Never** prepend style instructions or speaker names into `text` (Gemini 3.8 reads `text` literally). Put tone/emotion only in `speech_metadata.style` (omit `annotations` if `style` is empty).
  - `voice` accepts either a preset name (e.g., `Charon`) or a Voice Design ID (`voice_...`).
  - Decode `response.output_audio.data` (base64) into a `Blob` (`audio/wav`).
  - **Text Cleaning:** Strip hidden HUD/code tags, markdown emphasis (`*`, `_`, `` ` ``), and excessive whitespace before sending. If cleaned text is empty, abort without calling API.
  - **Errors:** Surface HTTP status + concise Thai fix hint inline/via `toastr` (e.g., `API ตอบ 401 · ตรวจ API Key ในการเชื่อมต่อ`).

---

## 3. Audio Playback, Cache & Export (`src/audio.js`)
- **Single Active Player:** Only one `<audio>` plays at a time. Tapping another button stops the current clip and resets its button state.
- **iOS Autoplay Compliance:** Trigger `audio.play()` synchronously inside the user tap/click flow (or prime the `<audio>` element on tap before `await fetch`).
- **Session LRU Cache:** `Map` keyed by `${voiceId}::${style}::${cleanedText}`, capped at **40 entries**. Evict oldest and call `URL.revokeObjectURL()` on eviction.
- **Single-Clip `.wav` Export:**
  - Filename format: `auralis_<speaker>_<YYYYMMDD_HHmmss>.wav` (sanitized).
  - On iOS/iPadOS (where `navigator.canShare?.({ files: [file] })` is true): use `navigator.share({ files: [file], title })` to open the native iOS Share Sheet ("Save to Files").
  - Fallback on desktop: `<a download>` with object URL.

---

## 4. Chat DOM, Speaker Routing & Controls (`src/dom.js`, `src/sheet.js`)

### 4.1 Quick On/Off
- **Wand Menu (`#extensionsMenu`):** Single item `[fa-volume-high] Auralis: เปิด` / `Auralis: ปิด`.
- **Per-Bot Default:** Setting `defaultEnabledForNewBots` (default: `false`). Toggling updates the current bot's enabled state.
- **When Disabled:** Add `body.aur-disabled` (hides all `.aur-btn` via CSS), stop active audio, and disable selection popup.
- **Slash Command:** `/auralis toggle|on|off|debug`.

### 4.2 Inline Speaker Buttons
- Hook `CHARACTER_MESSAGE_RENDERED`, `MESSAGE_UPDATED`, and `CHAT_CHANGED`. Idempotent injection (mark processed nodes so re-renders never duplicate buttons).
- **Quote Button:** Append `.aur-btn.aur-btn-quote` after each `<q>` inside `.mes_text` (when `showQuoteButtons` is enabled).
- **Narration Button:** Append `.aur-btn.aur-btn-narr` at the end of `<p>` blocks that contain non-`<q>` narration text (when `showNarrationButtons` is enabled). Clicking reads only the non-`<q>` text of that `<p>`.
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
- When `showSelectionPopup` is enabled and Auralis is active, selecting non-empty text inside `.mes_text` shows a compact pill above the selection: `[fa-volume-high] อ่าน`.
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
Rendered inside `#extensions_settings2` as a standard ST `inline-drawer`.

### Sections
1. **การเชื่อมต่อ (Connection):**
   - `API Key` (`type="password"`) + button **ทดสอบ** (sends a minimal 1-word test or validates key).
   - Inline status line (`overflow-wrap: anywhere`) for success/error feedback.
2. **การทำงาน (Behavior):**
   - Checkboxes: เปิดใช้งานในบอทนี้, ปุ่มท้ายบทพูด (`<q>`), ปุ่มท้ายบรรยาย (`<p>`), ลากคลุมเพื่ออ่าน, แคชเสียงในเซสชัน, เปิดอัตโนมัติสำหรับบอทใหม่.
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
   - All information surfaces (settings, bottom sheet, cards) must be **opaque** (`--aur-p-surface`).
   - One accent (`--aur-p-accent` with `--aur-p-on-accent`), one grey family (`--aur-p-fg/muted/line`), no literal `#888`/hex state colors, no gradients/glows, no emoji icons in chrome.
   - Shape lock on `:root`: `--aur-r-pill: 999px; --aur-r-card: 12px; --aur-r-ctl: 6px; --aur-r-tag: 4px;`.
2. **iPhone Settings Overflow Prevention:**
   - Root container `.aur-settings` MUST have: `contain: inline-size; max-width: 100%; overflow-wrap: anywhere;` (never `contain: layout/paint/content/strict`).
   - Every `<select>` option text must be short (≤ 20 Thai chars); put explanations in `<small class="aur-hint">`.
   - Every flex row with label + input/select MUST use zero-basis sizing:
     - label: `flex: 1 1 0; min-width: 0;`
     - control: `flex: 1.5 1 0; width: 0; min-width: 0; margin: 0;`
3. **Motion & Labels:**
   - Transitions `≤ 300ms cubic-bezier(0.23, 1, 0.32, 1)` on `transform`/`opacity` only; disable under `body.reduced-motion` and `prefers-reduced-motion: reduce`.
   - Consistent Thai button labels everywhere: **บันทึก**, **ยกเลิก**, **ปิด**, **ลบ**, **แก้ไข**, **ทดสอบ**, **ส่งออก**, **ลองใหม่**, **คัดลอก**, **วินิจฉัย**.

---

## 7. Verification Plan (Scoped — No Redundant Loops)
1. Syntax check all JS modules (`node --check`).
2. Verify `manifest.json` is valid JSON and paths match.
3. Run static checks (no emoji in UI chrome, no `%` height on fixed overlays, zero-basis flex on selects, `contain: inline-size` on `.aur-settings`).
4. Stop when complete and present a concise summary of created files for human review on iPhone/TauriTavern.