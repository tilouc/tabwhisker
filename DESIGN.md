# tabwhisker — design system & operate brief

## 1. Product truth & direction

- **One-line product truth:** never type the same thing twice. a cat remembers your answers and fills your forms. your answers stay in your browser.
- **Surface mode:** operate (precision productivity tool).
- **Personality:** quiet, precise, quick, a little playful (the cat), never loud.
- **Signature detail:** on a web form field with a matching saved answer, a black cat peeks over the top edge of the input, grips it with both paws, and taps its right paw when you press `tab`. inside the floating window, the `16px` cat mark in the title bar performs a gentle `2px` downward peek (`1.6s`, ease-in-out) while waiting for an optional ai model's first token.
- **Anti-references:**
  - purple/violet gradients
  - glowing borders
  - glassmorphism (`backdrop-filter` chrome)
  - dot grids
  - emoji icons
  - bouncing or pulsing UI
  - everything-rounded-xl cards
  - three-equal-cards layouts
  - hover-scale on everything

---

## 2. Color tokens

### Neutral surfaces (accent-free)

| Token | Dark (default) | Light | Role |
|---|---|---|---|
| `--tw-canvas` | `#0a0a0b` | `#fafafa` | Deeper wells, segmented tracks, page backdrop |
| `--tw-surface` | `#111113` | `#ffffff` | Main window body, title bar, composer box |
| `--tw-elevated` | `#18181b` | `#f4f4f5` | User bubbles, cards, code blocks, active thumbs, hover ghost controls |
| `--tw-elevated-hover` | `#1f1f23` | `#ececef` | Hovered elevated buttons & settings rows |
| `--tw-border` | `#ffffff14` | `#0000000f` | 1px hairline separation across chrome, cards, inputs |
| `--tw-border-strong` | `#ffffff24` | `#0000001f` | Focus borders, kbd chips, active segmented borders |
| `--tw-foreground` | `#ededef` | `#18181b` | Primary prose, headings, labels |
| `--tw-muted` | `#a1a1aa` | `#52525b` | Secondary labels, inactive nav/actions |
| `--tw-subtle` | `#8b8b94` | `#6b6b73` | Helper hints, monospace usage meta, timestamps |

### Accent restraint

- Default accent: `#d42675` (user-customizable via `ACCENT_PRESETS`). Ink (`#ffffff` or `#0b0b0e`) chosen by `readableInk()` to clear `>= 4.5:1`.
- Appears in **at most 4 places on screen at once**:
  1. Primary action button fill (`send`, `save basics`, `check & save`, `fill N`, `i agree, start`)
  2. Keyboard focus ring (`2px` accent ring, `2px` offset in `--tw-surface`)
  3. Active indicator (selected tab border/dot, field focus outline, cat sparks)
  4. Inline hyperlinks
- **No** accent-tinted panel backgrounds, **no** colored window borders, **no** colored window shadows.
- Title bar uses `--tw-surface` with a bottom `1px` `--tw-border` hairline. Teal (`#024552`) stays strictly inside `icons/logo-mark.png`.

### Desaturated semantic status tokens (`>= 4.5:1` ink on surface & elevated)

| Status | Dark (`stroke` / `ink` / `soft`) | Light (`stroke` / `ink` / `soft`) |
|---|---|---|
| `info` | `#6897d4` / `#a8c7ee` / `rgba(104, 151, 212, 0.12)` | `#2d5fa1` / `#234d86` / `rgba(45, 95, 161, 0.09)` |
| `warning` | `#c99846` / `#e5c589` / `rgba(201, 152, 70, 0.12)` | `#9a6919` / `#7c5210` / `rgba(154, 105, 19, 0.09)` |
| `destructive` | `#cf625b` / `#efb3ae` / `rgba(207, 98, 91, 0.12)` | `#b4433c` / `#8f2e28` / `rgba(180, 67, 60, 0.09)` |
| `success` | `#55a676` / `#a8dab9` / `rgba(85, 166, 118, 0.12)` | `#2c7a4d` / `#1f5e39` / `rgba(44, 122, 77, 0.09)` |

---

## 3. Typography

- **UI & body:** `Host Grotesk Variable`, `ui-sans-serif`, `system-ui`, `sans-serif`.
- **Display:** `Bricolage Grotesque Variable`, `ui-sans-serif`, `sans-serif` — reserved **only** for the `tabwhisker` wordmark, consent title, and empty-state title.
- **Monospace:** `Spline Sans Mono Variable`, `ui-monospace`, `'SF Mono'`, `monospace` — code blocks, shortcuts, usage telemetry, counters.
- **Type scale:**
  - `--text-2xs`: `11px` (`1.35` line-height) — usage meta, timestamps, kbd chips, section hints
  - `--text-xs`: `12px` (`1.45` line-height) — form labels (`font-medium`), buttons, settings rows, composer tools
  - `--text-sm`: `13px` (`1.55` line-height) — thread messages (user & assistant body copy), wordmark (`font-medium`)
  - `--text-md`: `15px` (`1.4` line-height) — markdown h1, consent card title
  - `--text-lg`: `18px` (`1.3` line-height) — empty-state title
- **Numerals:** `font-variant-numeric: tabular-nums` on dynamic counters (token counts, progress percentages).

---

## 4. Spacing, radii & elevation

- **Spacing grid:** strictly `4px` increments (`4`, `8`, `12`, `16`, `20`, `24`).
  - Window padding: `12px`
  - Thread message gap: `12px`
  - Composer internal padding: `10px` (anchored inside `12px` window gutter)
- **Radii:**
  - `--radius-sm`: `6px` — kbd chips, small `28px` icon buttons, compact tags
  - `--radius-md`: `10px` — composer container, user message bubbles, code blocks, settings groups, `32px` buttons
  - `--radius-lg`: `14px` — outer floating window, popovers
- **Elevation:**
  - Flat surfaces separated by `1px` hairline borders (`--tw-border`).
  - Floating window shadow:
    - Dark: `0 0 0 1px rgba(255, 255, 255, 0.08), 0 12px 32px -8px rgba(0, 0, 0, 0.45), 0 2px 6px rgba(0, 0, 0, 0.2)`
    - Light: `0 0 0 1px rgba(0, 0, 0, 0.06), 0 12px 32px -8px rgba(0, 0, 0, 0.12), 0 2px 6px rgba(0, 0, 0, 0.06)`
  - Popover shadow:
    - Dark: `0 8px 24px -6px rgba(0, 0, 0, 0.48), 0 2px 6px rgba(0, 0, 0, 0.24)`
    - Light: `0 8px 24px -6px rgba(0, 0, 0, 0.14), 0 2px 6px rgba(0, 0, 0, 0.06)`

---

## 5. Component specs

- **Window chrome (`40px` tall):** draggable surface header (`border-b border-header-border`). Left: `20px` cat mark + `tabwhisker` wordmark, showing small neutral status chips (blocked site or clear marks) only when active. Right: before consent, only the close button (`28px`); after consent, `chat` / `settings` sliding icon switch (`28px` height), theme toggle (`28px`), and close (`28px`).
- **First-open consent card (`before we start`):** replaces the mini-form, tabs, and chat until the user clicks `i agree, start`. Shows 4 short paragraphs, a link to `PRIVACY.md`, primary `i agree, start` button, and quiet `not now` button. Until accepted, a `!` badge (`#d42675`) sits on the toolbar icon.
- **Buttons:** 3 variants only (`primary` accent fill, `secondary` elevated + border, `ghost` transparent/muted -> elevated on hover). Heights `28px` (`sm`) and `32px` (`md`); icon buttons square at `28×28` or `32×32`. Focus ring: `2px` accent, `2px` offset in `--tw-surface`.
- **Memory welcome card / summary:** shown above the chat empty state after consent. Empty memory renders a 5-field basics mini-form (`first name`, `last name`, `email`, `phone`, `city`, `save basics`, optional `add a key`). Saved memory collapses to a single compact summary note (`memory ready · N answers`) with `edit memory`.
- **Composer:** single bordered container (`radius-md`, `10px` padding, focus-within `border-strong` + `ring-2 ring-accent/30`, zero inset shadow). Top: auto-sizing textarea (`13px`). Bottom row: left has `capture`, `select`, `fill` (`28×28` ghost icon buttons with shortcut tooltips) + `+` popover menu (`add file`, `@tab`, and `think longer` on supported models); right has `send` (`32×32` primary).
- **Thread & markdown:** user turns right-aligned in `elevated` (`radius-md`, `max-w-[85%]`). Assistant replies sit directly on `--tw-surface` without an outer box or border; `13px/1.55` typography. Reasoning renders as a one-line ghost `<details>` above the answer with a rotating chevron. Ghost copy icon button shows on hover/focus per reply and stays visible on the latest reply. Code blocks use `elevated` surface, hairline border, `radius-md`, and a `28px` header bar with language tag + ghost copy button.
- **Autofill bar:** rendered below the timeline when a plan, status, or undo is active. Shows `fill N`, `dismiss`, `tab to fill` kbd chip, up to 4 field chips, optional `fill the rest with ai` button when unknown fields remain and an ai provider is ready, and `undo`.
- **Empty state:** centered slightly above midline (`pb-10`). `56px` cat mark on a white chip, display title, and short muted description (no suggestion rows).
- **Settings:** single scrollable column grouped with lowercase `12px` medium muted section headers and `divide-y` grouped rows:
  - `model`: provider select + connected dot, optional custom endpoint URL, model input, masked API key row (`show` + `check & save`) or `check gemini nano`.
  - `memory`: search, `+ add`, editable answer rows with scope/domain tags, `erase all` (enabled when answers or ignored sites exist), ignored sites list, `notes for the ai`, `on` / `off` autofill toggle, and `the cat shows up by itself` toggle.
  - `keyboard shortcuts`: collapsible list of all 8 editable shortcuts (`cat action` `alt+c`, `edit suggestion` `alt+k`, etc.) + `reset defaults` + `chrome shortcuts`.
  - `general`: interface language (9 languages), reply language, theme color swatches, collapsible `blocked sites`, `withdraw my consent` (which also offers `erase everything`), and `erase everything` button.
- **Kbd chips:** `11px` mono, `6px` radius, `elevated` background, `1px` border, zero 3D shadow.
- **On-page layers (`overlay`, `remember-bubble`, `guidance-layer`, `circle-select`):** rendered inside the closed shadow root following `.scratch/ui/maquette.html` exactly (see section 6): `78×42` cats over text fields, `#8b8f97` grey text in the field's own font, clear border + chip without numbers for selects/radios/checkboxes, `Host` key line (`tab` confirm · `alt + c` confirm all · `alt + k` edit), bottom corner `.hint` card, and `172×78` banner cat.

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

- **Only looping animation in the product:** `.tw-cat-peek` — `1.6s ease-in-out infinite` `translateY(0 -> 2px -> 0)` on the `16px` header cat mark while awaiting an optional ai model's first token.
- **Streaming text:** `.tw-stream-chunk` fades new tail chunks `opacity: 0.4 -> 1` over `120ms ease-out` (no cursor).
- **Segmented indicator:** `transform: translateX(...)` over `180ms cubic-bezier(0.22, 1, 0.36, 1)`.
- **Window open/close:** `180ms` / `120ms` (`translateY(6px) scale(0.98) <-> 1`), instant when `[data-concealed='true']`.
- **Popovers & new messages:** `140ms/100ms` popover, `160ms` new-message entrance after hydration.
- **Row hover:** `120ms` background-color transition only; no hover scaling anywhere.
- **Theme switch:** `180ms` View Transitions API root crossfade.
- **Reduced motion:** `@media (prefers-reduced-motion: reduce)` disables all transforms and looping animations.

---

## 8. Voice & microcopy rules

- All chrome copy is lowercase (except third-party model names and proper key formats).
- Short concrete verbs (`capture`, `select`, `fill`, `ask`, `stop`); zero exclamation marks, zero emoji, zero em-dashes, no marketing filler.
- Say what will happen (`fill the rest with ai`, `i agree, start`, `withdraw my consent`, `erase everything`) and pair every error with cause and next step (`i can't read this page. take a capture if you want the ai to see it.`).
- Product name is always `tabwhisker`. Public description everywhere (`public/manifest.json`, `package.json`, `store/listing.md`): `never type the same thing twice. a cat remembers your answers and fills your forms. your answers stay in your browser.`
