# tabwhisker — design system & operate brief

## 1. Product truth & direction

- **One-line product truth:** a quiet floating copilot that reads the page you're on, answers, and fills it in.
- **Surface mode:** operate (precision productivity tool alongside Linear, Raycast, Vercel, Arc, and Granola).
- **Personality:** quiet, precise, quick, a little playful (the cat), never loud.
- **Signature detail:** while a model is thinking before its first streamed token, the `16px` cat mark in the title bar performs a gentle `2px` downward peek (`1.6s`, ease-in-out) and stops the moment text begins streaming.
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

- Default accent: `#d42675` (user-customizable via `ACCENT_PRESETS` or native picker). Ink (`#ffffff` or `#0b0b0e`) chosen by `readableInk()` to clear `>= 4.5:1`.
- Appears in **at most 4 places on screen at once**:
  1. Primary action button fill (`send`, `verify & save`, `apply`, `go ahead`)
  2. Keyboard focus ring (`2px` accent ring, `2px` offset in `--tw-surface`)
  3. Active indicator (selected tab border/dot, page border, field focus outline)
  4. Inline hyperlinks
- **No** accent-tinted panel backgrounds, **no** colored window borders, **no** colored window shadows.
- Title bar uses `--tw-surface` with a bottom `1px` `--tw-border` hairline. Teal (`#024552`) stays strictly inside `icons/logo-mark.png`.

### Desaturated semantic status tokens (`>= 4.5:1` ink on surface & elevated)

| Status | Dark (`stroke` / `ink` / `soft`) | Light (`stroke` / `ink` / `soft`) |
|---|---|---|
| `info` | `#6897d4` / `#a8c7ee` / `rgba(104, 151, 212, 0.12)` | `#2d5fa1` / `#234d86` / `rgba(45, 95, 161, 0.09)` |
| `warning` | `#c99846` / `#e5c589` / `rgba(201, 152, 70, 0.12)` | `#9a6919` / `#7c5210` / `rgba(154, 105, 25, 0.09)` |
| `destructive` | `#cf625b` / `#efb3ae` / `rgba(207, 98, 91, 0.12)` | `#b4433c` / `#8f2e28` / `rgba(180, 67, 60, 0.09)` |
| `success` | `#55a676` / `#a8dab9` / `rgba(85, 166, 118, 0.12)` | `#2c7a4d` / `#1f5e39` / `rgba(44, 122, 77, 0.09)` |

---

## 3. Typography

- **UI & body:** `Host Grotesk Variable`, `ui-sans-serif`, `system-ui`, `sans-serif`.
- **Display:** `Bricolage Grotesque Variable`, `ui-sans-serif`, `sans-serif` — reserved **only** for the `tabwhisker` wordmark and empty-state title.
- **Monospace:** `Spline Sans Mono Variable`, `ui-monospace`, `'SF Mono'`, `monospace` — code blocks, shortcuts, usage telemetry, counters.
- **Type scale:**
  - `--text-2xs`: `11px` (`1.35` line-height) — usage meta, timestamps, kbd chips, section hints
  - `--text-xs`: `12px` (`1.45` line-height) — form labels (`font-medium`), buttons, settings rows, composer tools
  - `--text-sm`: `13px` (`1.55` line-height) — thread messages (user & assistant body copy), wordmark (`font-medium`)
  - `--text-md`: `15px` (`1.4` line-height) — markdown h1
  - `--text-lg`: `18px` (`1.3` line-height) — empty-state title (`what do you need?`)
- **Numerals:** `font-variant-numeric: tabular-nums` on every dynamic counter (opacity `%`, step progress, token counts, timers).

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

- **Window chrome (`40px` tall):** draggable surface header (`border-b border-header-border`). Left: open drag area, showing small neutral status chips (blocked site or clear marks) only when active. Right: `agent` / `settings` sliding icon switch (`28px` height), theme toggle (`28px`), close (`28px`).
- **Buttons:** 3 variants only (`primary` accent fill, `secondary` elevated + border, `ghost` transparent/muted -> elevated on hover). Heights `28px` (`sm`) and `32px` (`md`); icon buttons square at `28×28` or `32×32`. Focus ring: `2px` accent, `2px` offset in `--tw-surface`.
- **Composer:** single bordered container (`radius-md`, `10px` padding, focus-within `border-strong` + `ring-2 ring-accent/30`, zero inset shadow). Top: auto-sizing textarea (`13px`). Bottom row: left has `capture`, `select`, `fill` (`28×28` ghost icon buttons with shortcut tooltips) + `+` popover menu; right has `mic` (`28×28` ghost) + `send` (`32×32` primary).
- **Thread & markdown:** user turns right-aligned in `elevated` (`radius-md`, `max-w-[85%]`). Assistant replies sit directly on `--tw-surface` without an outer box or border; `13px/1.55` typography. Reasoning renders as a one-line ghost `<details>` above the answer with a rotating chevron. Ghost copy icon button shows on hover/focus per reply and stays visible on the latest reply. Code blocks use `elevated` surface, hairline border, `radius-md`, and a `28px` header bar with language tag + ghost copy button.
- **Agent run status:** slim inline bottom row with `<Spinner />` + `step {turn} of {max}` in `11px` mono `tabular-nums` + ghost destructive `stop` button. Zero colored pills.
- **Prompt cards (`write-confirm`, `handover`, `ask-input`):** neutral `elevated` surface, `1px` border, `2px` left status rule (`warning` for confirmation, `info` for handover), `13px` medium title, `12px` muted body, right-aligned `primary` + `ghost` actions.
- **Empty state:** centered slightly above midline (`pb-10`). `56px` cat mark on a white chip, `what do you need?` (`18px` display), and 3 full-width hover suggestion rows (icon, label, right-aligned kbd chip).
- **Settings:** single scrollable column grouped like Linear / macOS settings with lowercase `12px` medium muted section headers and `divide-y` grouped rows (`12px` label left + `11px` subtle description, compact control right). Sliding segmented controls for `2–4` options (`ask first` / `auto`, `on` / `off`, `full page` / `visible fields`), native selects for provider + connected green dot / effort / language / reply language, inline masked API key row (`input` + `show` + `verify & save`), and a clean shortcuts table with flat `kbd` chips.
- **Kbd chips:** `11px` mono, `6px` radius, `elevated` background, `1px` border, zero 3D shadow.
- **On-page layers (`overlay`, `page-border`, `guidance-layer`, `circle-select`):** theme-matched palette and radii matching the window. Autofill field highlight uses a `1.5px` accent outline + `3px` soft accent ring matching the target element's border radius. Agent page border is a steady `2px` accent line at `70%` opacity with no glow.

---

## 6. Motion tokens

- **Only looping animation in the product:** `.tw-cat-peek` — `1.6s ease-in-out infinite` `translateY(0 -> 2px -> 0)` on the `16px` header cat mark while awaiting the model's first token (stops when text streams or waiting on user input).
- **Streaming text:** `.tw-stream-chunk` fades new tail chunks `opacity: 0.4 -> 1` over `120ms ease-out` (no cursor).
- **Segmented indicator:** `transform: translateX(...)` over `180ms cubic-bezier(0.22, 1, 0.36, 1)`.
- **Window open/close:** `180ms` / `120ms` (`translateY(6px) scale(0.98) <-> 1`), instant when `[data-concealed='true']`.
- **Popovers & new messages:** `140ms/100ms` popover, `160ms` new-message entrance after hydration.
- **Row hover:** `120ms` background-color transition only; no hover scaling anywhere.
- **Theme switch:** `180ms` View Transitions API root crossfade.
- **Reduced motion:** `@media (prefers-reduced-motion: reduce)` disables all transforms and looping animations.

---

## 7. Voice & microcopy rules

- All chrome copy is lowercase (except third-party model names and proper key formats).
- Short concrete verbs (`capture`, `select`, `fill`, `ask`, `stop`); zero exclamation marks, zero emoji, zero em-dashes, no marketing filler.
- Say what will happen (`fill visible fields`, `fill full page`) and pair every error with cause and next step (`this site is protected, so tabwhisker won't read it.`).
- Placeholders: `ask about this page…` when empty, `reply…` when a thread exists.
- Product name is always `tabwhisker`. Public description everywhere (`README.md`, `public/manifest.json`, `package.json`): `a quiet floating copilot that reads the page, answers, and fills it in.`

