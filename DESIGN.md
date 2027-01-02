# tabwhisker — design system & operate brief

## 1. Product truth & direction

- **Surface mode:** operate (precision productivity tool).
- **Personality:** calm, tactile, quick, a little playful (the cat), never loud.
- **Signature detail:** inside the floating window, the cat SVG (`src/content/cat-svg.ts`) sits on the composer box (and on the first-open consent divider), taps its right paw once when you send a question, and peeks `2px` downward while waiting for the model's first token. It is the only decoration in the window: no app icon, no illustration, no emoji.
- **Forbidden:** gradients, glass, glow, colored shadows, pills everywhere, grey cards with colored left borders, uppercase labels, icons in rounded squares, hover scaling, fades on everything.

---

## 2. Color tokens

### Floating window palette (`windowPalette` in `src/shared/accent.ts`)

| Token | Dark (default) | Light | Role |
|---|---|---|---|
| `--bg` | `#024552` | `#ffffff` | Window surface (store-picture teal, never black or grey) |
| `--well` | `#01363f` | `#f1f5f5` | Composer box, inputs, selects, user bubbles, code blocks, switch track |
| `--raise` | `#0a5563` | `#ffffff` | Keys and `kbd` chips |
| `--ink` | `#ffffff` | `#0f2a30` | Primary text, headings, focus outline, links |
| `--ink2` | `#b9d3d7` | `#51666b` | Secondary text, labels, inactive tabs, helper sentences |
| `--line` | `#ffffff26` | `#dbe4e5` | `1px` dividers between list rows and settings sections |
| `--edge` | `#ffffff33` | `#c3cfd1` | `1px` key/field/composer borders |
| `--under` | `#012a32` | `#c3cfd1` | `4px` bottom tactile edge on raised keys |
| `--ok` | `#8fe0b4` | `#17694a` | Success text (no box) |
| `--bad` | `#ffb4ab` | `#a8322a` | Error / destructive text (no box) |

### Accent restraint

- Default accent: `#d42675` (`--accent-under: #8f1149`, `--on-accent: #ffffff`).
- Six user presets (`ACCENT_PRESETS`): `--accent-under` and `--on-accent` are computed for each preset so text stays `>= 4.5:1` in both themes.
- On screen, the accent marks only: the single primary key (`i agree, start`, `save`), the `3px` active tab underline, and switches that are turned on (plus the cat sparks).
- Inline links inherit `--ink` with `text-underline-offset: 3px` for guaranteed readability across every preset.
- `themePalette()` and `STATUS_TOKENS` stay in `src/shared/accent.ts` for upcoming on-page UI.

---

## 3. Typography

- **Titles & wordmark:** `Bricolage Grotesque Variable` (700) for `tabwhisker` (`17px`), `h2` (`27px`, `23px` at `<=379px`, `32px` at `>=620px`), `h3` (`19px`).
- **UI, body & answers:** `Host Grotesk Variable` (450/550/600). Body and answers `14.5px / 1.55`, composer & inputs `15px`, keys & tabs `14px`, memory values `16px`. Nothing below `12.5px`.
- **Code only:** `Spline Sans Mono Variable` for inline code and fenced code blocks (`13px`). Keyboard chips (`kbd`) use `Host Grotesk` `600 12.5px`.
- **Numerals:** `font-variant-numeric: tabular-nums` on changing counts.

---

## 4. Spacing, radii & elevation

- **Lines, not boxes:** no card inside a card. Lists and settings sections are separated by `1px solid var(--line)`.
- **Nested radii:** window `16px`, composer box `14px`, big keys `12px`, keys / inputs / selects / code blocks `10px`, icons / chips `8px`, `kbd` / tabs `7px`.
- **Window shadow (in `src/content/inject.ts`):**
  - Dark: `0 0 0 1px #00141a40, 0 22px 50px -12px #00141a80, 0 4px 12px #00141a2e`
  - Light: `0 0 0 1px #00141a1f, 0 22px 50px -14px #00141a47, 0 4px 12px #00141a14`
- **Responsive breakpoints (inside the iframe):**
  - `<= 379px`: hides `tabwhisker` wordmark, tightens header & body padding (`14px`), `h2` `23px`.
  - `>= 620px`: `640px` centered column, `26px` top padding, `h2` `32px`.
  - `max-height: 430px`: compacts `.here` spacing and composer min-height (`24px`), hides `.here .soft`.

---

## 5. Component specs

- **Title bar (`48px` tall):** draggable header (`cursor: grab`, double-click toggles full height). Left: `tabwhisker` wordmark. Right: 3 text tabs (`ask`, `memory`, `settings`) with sliding `3px` `--accent` underline (hidden before consent), and close (`x`, `32×32`). Tabs and close never start a drag.
- **Keys (`.key`) & quiet actions (`.say`):** every button is a tactile key (`1px` border, `4px` bottom edge, drops `3px` on press in `70ms`). Quiet actions are text only, underlined on hover. Focus ring is always `2px solid var(--ink)` with `2px` offset.
- **First open (`before we start`):** exact consent copy on `--bg` (no box), underlined privacy link, bottom divider with the cat sitting on top, `.key.main.big` `i agree, start`, quiet `.say` `not now`.
- **Ask tab (`ask`):** fixed bottom `.ledge` with the cat perched on top of `.box` (textarea, quiet `clear this chat` when conversation exists, and `.key` `ask`). Empty state shows `ask me something about this page.` or the blocked-page message when blocked. Reading page text happens on demand (`read-tab-context`) with personal memory values redacted before sending.
- **Replies & inline feedback:** user bubble right-aligned in `--well` (`14px 14px 4px 14px`); assistant replies directly on `--bg` (no box). Errors are one sentence directly on `--bg` (no colored cards). Code blocks use `--well` with a `34px` header; tables use thin bottom lines with `copy` and `csv`. Images in markdown render only their `alt` text (no `<img>`, no network request).
- **Memory tab (`memory`):** `h2` `{count} answers, only in this browser.` (`tabular-nums`), search + `add`, inline add/edit form separated by a line, line-separated rows (2-line clamp, `overflow-wrap: anywhere`, quiet `edit` / `delete` with inline confirmation), and `erase all` at the bottom when answers exist.
- **Settings tab (`settings`):** single scrollable column with `1px solid var(--line)` section dividers: `ai, if you want it` (provider, optional endpoint/key/verify, `notes for the ai`), `look` (6 color dots, dark/light select, interface & reply languages), `shortcuts` (collapsible `toggleWindow` shortcut), `your data` (`withdraw my consent`, `erase everything`, collapsible `blocked sites`, privacy footer).

---

## 6. The cat (drawing)

Source: `src/content/cat-svg.ts`, `src/app/components/cat-mark.tsx`.

- Inline SVG with `viewBox="70 340 1116 458"` (no `id` attributes, classes only).
- **Colors:**
  - Head, ears, whiskers, and paws fill: `#111111`
  - Eyes fill: `#ffffff` with `#111111` pupils
  - Paw toe lines: `#5a5a5e` (`stroke-width: 13`, rounded caps)
  - Sparks (upper right): `#ec1470` when settings accent is the default (`#d42675`), otherwise the user's accent color (`stroke-width: 34`, rounded caps)
  - Always-on outer rim outline: `#ffffff` (`stroke-width: 52` on whiskers, `36` on head and paws)
- **Two-layer split** (`createCatBodySvg` and `createCatPawsSvg`) so the right paw can tap independently; `createCatSvg` provides the single-SVG variant.

---

## 7. Motion tokens

Only these motions exist in the floating window:
- **Key press (`.key:active`):** drops `3px`, `border-bottom-width` `4px -> 1px` in `70ms ease-out`.
- **Tab underline (`.tab-ink`):** slides `transform` / `width` in `160ms cubic-bezier(0.22, 1, 0.36, 1)` (snaps on initial load).
- **Switch (`.sw`):** track & thumb move in `140ms cubic-bezier(0.22, 1, 0.36, 1)`.
- **Paw tap (`.puss.tap`):** right paw taps once (`160ms ease-in-out`) when a question is sent.
- **Thinking peek (`.puss.wait`):** cat body moves `2px` downward (`1.6s ease-in-out infinite`) while awaiting the model's first token.
- Nothing moves on load or scroll. `prefers-reduced-motion: reduce` disables every animation and transition.

---

## 8. Voice & microcopy rules

- All chrome copy is lowercase (except third-party model names and proper key formats).
- Short concrete verbs (`ask`, `stop`, `add`, `edit`, `delete`); zero exclamation marks, zero emoji, zero em-dashes, no marketing filler.
- Say what will happen (`i agree, start`, `withdraw my consent`, `erase everything`) and pair every error with cause and next step.
- Singular and plural forms are translated cleanly across all 9 languages.
- Product name is always `tabwhisker`.
