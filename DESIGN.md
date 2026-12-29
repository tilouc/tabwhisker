# tabwhisker — design system & operate brief

## 1. Product truth & direction

- **One-line product truth:** never type the same thing twice. a cat remembers your answers and fills your forms. your answers stay in your browser.
- **Surface mode:** operate (precision productivity tool).
- **Personality:** calm, tactile, quick, a little playful (the cat), never loud.
- **Signature detail:** on a web form field with a matching saved answer, a black cat peeks over the top edge of the input, grips it with both paws, and taps its right paw when you press `tab`. inside the floating window, the exact same cat sits on the composer box (and on the first-open divider), taps its right paw once when you send a question, and peeks `2px` downward while waiting for an optional ai model's first token. it is the only decoration in the window: no app icon, no illustration, no emoji.
- **Forbidden:** gradients, glass, glow, colored shadows, pills everywhere, grey cards with colored left borders, uppercase labels, icons in rounded squares, hover scaling, fades on everything.

---

## 2. Color tokens (`.scratch/ui/fenetre.html` exact reference)

### Floating window palette (`windowPalette` in `src/shared/accent.ts`)

| Token | Dark (default) | Light | Role |
|---|---|---|---|
| `--bg` | `#024552` | `#ffffff` | Window surface (store-picture teal, never black or grey) |
| `--well` | `#01363f` | `#f1f5f5` | Composer box, inputs, selects, user bubbles, code blocks, switch track |
| `--raise` | `#0a5563` | `#ffffff` | Keys, `kbd` chips, `+` popover menu |
| `--ink` | `#ffffff` | `#0f2a30` | Primary text, headings, focus outline, links |
| `--ink2` | `#b9d3d7` | `#51666b` | Secondary text, labels, inactive tabs, helper sentences |
| `--line` | `#ffffff26` | `#dbe4e5` | `1px` dividers between list rows and settings sections |
| `--edge` | `#ffffff33` | `#c3cfd1` | `1px` key/field/composer/menu borders |
| `--under` | `#012a32` | `#c3cfd1` | `4px` bottom tactile edge on raised keys |
| `--ok` | `#8fe0b4` | `#17694a` | Success text (no box) |
| `--bad` | `#ffb4ab` | `#a8322a` | Error / destructive text (no box) |

### Accent restraint

- Default accent: `#d42675` (`--accent-under: #8f1149`, `--on-accent: #ffffff`).
- Six user presets (`ACCENT_PRESETS`): `--accent-under` and `--on-accent` are computed for each preset so text stays `>= 4.5:1` in both themes.
- On screen, the accent marks only: the single primary key (`fill N fields`, `save basics`, `i agree, start`, `save`), the `3px` active tab underline, and switches that are turned on (plus the cat sparks).
- Inline links inherit `--ink` with `text-underline-offset: 3px` for guaranteed readability across every preset.
- `themePalette()` stays untouched strictly for on-page layers (`overlay`, `remember-bubble`, `guidance-layer`, `circle-select`).

---

## 3. Typography

- **Titles & wordmark:** `Bricolage Grotesque Variable` (700) for `tabwhisker` (`17px`), `h2` (`27px`, `23px` at `<=379px`, `32px` at `>=620px`), `h3` (`19px`).
- **UI, body & answers:** `Host Grotesk Variable` (450/550/600). Body and answers `14.5px / 1.55`, composer & inputs `15px`, keys & tabs `14px`, memory values `16px`. Nothing below `12.5px`.
- **Code only:** `Spline Sans Mono Variable` for inline code and fenced code blocks (`13px`). Keyboard chips (`kbd`) use `Host Grotesk` `600 12.5px`.
- **Numerals:** `font-variant-numeric: tabular-nums` on changing counts and usage readouts.

---

## 4. Spacing, radii & elevation

- **Lines, not boxes:** no card inside a card. Lists and settings sections are separated by `1px solid var(--line)`.
- **Nested radii:** window `16px`, composer box `14px`, big keys / `+` menu `12px`, keys / inputs / selects / code blocks `10px`, icons / chips `8px`, `kbd` / tabs `7px`.
- **Window shadow (in `src/content/inject.ts`):**
  - Dark: `0 0 0 1px #00141a40, 0 22px 50px -12px #00141a80, 0 4px 12px #00141a2e`
  - Light: `0 0 0 1px #00141a1f, 0 22px 50px -14px #00141a47, 0 4px 12px #00141a14`
- **Responsive breakpoints (inside the iframe):**
  - `<= 379px`: hides `tabwhisker` wordmark, tightens header & body padding (`14px`), `h2` `23px`.
  - `>= 620px`: `640px` centered column, `26px` top padding, `h2` `32px`.
  - `max-height: 430px`: compacts `.here` spacing and composer min-height (`24px`), hides `.here .soft`.

---

## 5. Component specs

- **Title bar (`48px` tall):** draggable header (`cursor: grab`, double-click toggles full height). Left: `tabwhisker` wordmark. Right: 3 text tabs (`ask`, `memory`, `settings`) with sliding `3px` `--accent` underline (hidden before consent), optional `clear marks` quiet text action when marks exist, and close (`x`, `32×32`). Tabs and close never start a drag.
- **Keys (`.key`) & quiet actions (`.say`):** every button is a tactile key (`1px` border, `4px` bottom edge, drops `3px` on press in `70ms`). Quiet actions are text only, underlined on hover. Focus ring is always `2px solid var(--ink)` with `2px` offset.
- **First open (`before we start`):** exact consent copy on `--bg` (no box), underlined privacy link, bottom divider with the cat sitting on top, `.key.main.big` `i agree, start`, quiet `.say` `not now`.
- **Ask tab (`ask`):** fixed bottom `.ledge` with the cat perched on top of `.box` (`capture`, `select`, `+` menu, and `.key` `ask`). Empty state picks strictly from:
  1. Blocked page: one sentence saying why, no key.
  2. Empty memory: `what should i remember first?`, 5 simple fields, `.key.main.big` `save basics`.
  3. Bank card detected: `memory.cardBlocked`, no key.
  4. Local shared field count (`scanLocalPageFields`) `known > 0`: `i know all N fields on this page.` (or singular / partial `i know N of the M fields here.`) + `.key.main.big` `fill N fields` triggering the exact same action as `alt + c`.
  5. Count succeeded with `known === 0`: `nothing to fill on this page.` + `ask me something about it.`
  6. Count unavailable: `ask me something about this page.` (never falsely claims nothing to fill).
- **`+` menu (`.menu`):** raised sheet (`--raise`, `1px solid var(--edge)`, radius `12px`, `36px` rows) opening from its key (`120ms`): `add file`, `@tab`, and `think longer` on supported models.
- **Replies & inline feedback:** user bubble right-aligned in `--well` (`14px 14px 4px 14px`); assistant replies directly on `--bg` (no box). Errors and fill summaries are one sentence directly on `--bg` (no colored cards) with inline keys (`undo`, `fill the rest with ai`, `stop`). Code blocks use `--well` with a `34px` header; tables use thin bottom lines with `copy` and `csv`.
- **Memory tab (`memory`):** `h2` `{count} answers, only in this browser.` (`tabular-nums`), search + `add`, inline add/edit form separated by a line, line-separated rows (2-line clamp, `overflow-wrap: anywhere`, quiet `edit` / `delete` with inline confirmation), `ignored sites` and `erase all` at the bottom.
- **Settings tab (`settings`):** single scrollable column with `1px solid var(--line)` section dividers: `the cat` (switches `.sw` + `kbd`), `ai, if you want it` (provider, optional endpoint/key/verify, `notes for the ai`), `look` (6 color dots, dark/light select, interface & reply languages), `shortcuts` (collapsible 8 editable shortcuts), `your data` (`withdraw my consent`, `erase everything`, collapsible `blocked sites`, privacy footer).
- **On-page layers (`overlay`, `remember-bubble`, `guidance-layer`, `circle-select`):** unchanged (see section 6).

---

## 6. The cat (drawing, size, timings)

Source: `src/content/cat-svg.ts`, `src/content/overlay.ts`, `src/content/remember-bubble.ts`.

### Drawing

- Inline SVG with `viewBox="70 340 1116 458"` (no `id` attributes, classes only).
- **Colors:**
  - Head, ears, whiskers, and paws fill: `#111111`
  - Eyes fill: `#ffffff` with `#111111` pupils
  - Paw toe lines: `#5a5a5e` (`stroke-width: 13`, rounded caps)
  - Sparks (upper right): `#ec1470` when settings accent is the default (`#d42675`), otherwise the user's accent color (`stroke-width: 34`, rounded caps)
  - Always-on outer rim outline: `#ffffff` (`stroke-width: 52` on whiskers, `36` on head and paws) so the black cat stays readable on light, dark, and gradient pages regardless of the extension's theme setting.
- **Two-layer split** for fields:
  - `createCatBodySvg`: outline, whiskers, head, eyes, and sparks.
  - `createCatPawsSvg`: left paw and right paw (right paw carries its own white outline so the rim moves with it during the tap).
- **Single-SVG variant:** `createCatSvg` combines body and paws for the bottom-left remember bubble pill and card header.

### Size & placement (matched to `.scratch/ui/maquette.html`)

- **Over a field (single cat or army):** `78×32` px SVG inside a `78×42` px stack (`.tw-cat-stack`), right edge `9px` from the field's right edge, top at `rect.top - 32` px so paws grip the border. When `rect.top < 32`, shifts beside the field.
  - Body mask (`.tw-cat-body-mask`): `inset: 0 0 8px`, `overflow: hidden`.
  - Paws mask (`.tw-cat-paws-mask`): `inset: 0`, `overflow: hidden`.
  - Multiple saved answers add a compact `1/2` pill button (`.tw-cat-chip`, `wrapW = 116px`) next to the single cat.
  - Grey preview text (`.tw-ghost`): `#8b8f97`, uses the field's own font, size, and padding (`computeGhostLayout`).
- **Over a cookie banner (`.tw-big`):** `172×70.6` px SVG inside a `172×78` px box peeking above the banner (or flipped below when the banner touches the top edge). `.tw-hint` (`reject cookies` + key) sits `20px` above on the right.
- **Key line (`.tw-line`) & hint card (`.tw-hint`):** `Host Grotesk Variable` (loaded lazily via `FontFace` from packaged bytes), `#39424a` / `#c6ccd1` / `#fff` on light pages, `#e4e7ea` / `#43494f` / `#1f2226` on dark pages. The line sits `9px` under the focused field right-aligned, or moves to the bottom-right corner card when page content sits underneath.
- **Remember bubble:** single bottom-left pill (`left: 16px; bottom: 16px`) with a `34×14` px cat SVG. Opens into a `310px` max-width checklist card.

### Timings

- **Entrance (single cat or army wave):** `60 + i * step` ms (`step <= 50ms`, total `<= 1.2s`). Body slides up (`translateY(34px -> 0)`): `180ms cubic-bezier(.22,1,.36,1)`. Paws: `120ms cubic-bezier(.22,1,.36,1)` after `60ms`.
- **Confirm / `Tab` / `alt + c` wave:** `40 + i * step` ms (`step <= 60ms`, total `<= 1.2s`), value written at `110ms` when the paw hits. Paw tap: `160ms ease-in-out`. Paws exit: `110ms ease-in` at `160ms`. Body exit: `110ms ease-in` at `190ms`. Drop (`bye`): `110ms ease-in`.
- **Cookie banner knock-down:** `.hit` (`340ms`, wait `150ms`), banner `element.animate()` fall (`950ms cubic-bezier(.5,0,.9,.6)`, `transformOrigin: 4% 0`, never mutates inline style) + `.low` (`bottom .42s cubic-bezier(.45,0,.55,1.25) .42s`), click refuse once, check `1.5s`, then wait `600ms` + `.gone` (`200ms`).
- **Reduced motion:** `@media (prefers-reduced-motion: reduce)` sets `transition: none`, `animation: none`, and `transform: none` everywhere; cookie banner skips the fall and jump.

---

## 7. Motion tokens

Only these motions exist in the floating window:
- **Key press (`.key:active`):** drops `3px`, `border-bottom-width` `4px -> 1px` in `70ms ease-out`.
- **Tab underline (`.tab-ink`):** slides `transform` / `width` in `160ms cubic-bezier(0.22, 1, 0.36, 1)` (snaps on initial load).
- **Switch (`.sw`):** track & thumb move in `140ms cubic-bezier(0.22, 1, 0.36, 1)`.
- **`+` menu (`.menu`):** opens from its key (`transform-origin: bottom left`) in `120ms cubic-bezier(0.22, 1, 0.36, 1)` (`100ms` exit).
- **Paw tap (`.puss.tap`):** right paw taps once (`160ms ease-in-out`) when a question is sent.
- **Thinking peek (`.puss.wait`):** cat body moves `2px` downward (`1.6s ease-in-out infinite`) while awaiting the ai model's first token.
- Nothing moves on load or scroll. `prefers-reduced-motion: reduce` disables every animation and transition.

---

## 8. Voice & microcopy rules

- All chrome copy is lowercase (except third-party model names and proper key formats).
- Short concrete verbs (`ask`, `capture`, `select`, `fill`, `stop`, `add`, `edit`, `delete`); zero exclamation marks, zero emoji, zero em-dashes, no marketing filler.
- Say what will happen (`fill 6 fields`, `i agree, start`, `withdraw my consent`, `erase everything`) and pair every error with cause and next step (`i can't read this page. take a capture if you want the ai to see it.`).
- Singular and plural forms are translated cleanly across all 9 languages (including `1` known field).
- Product name is always `tabwhisker`. Public description everywhere (`public/manifest.json`, `package.json`, `store/listing.md`): `never type the same thing twice. a cat remembers your answers and fills your forms. your answers stay in your browser.`
