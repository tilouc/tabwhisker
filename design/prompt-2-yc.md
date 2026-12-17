# prompt 2 · make tabwhisker look and feel like a top startup product

> run this **after** prompt 1 and the wording prompt are done. paste everything below the line into antigravity, from the root of the repo.

---

tabwhisker works. now it has to **feel** like a product from a serious, well-funded startup: the level of linear, raycast, vercel, arc or granola. calm, precise, fast, confident, with one small signature detail that people remember. this is a **ui/ux-only** pass.

## hard rules

1. **no new features.** no new settings, actions, providers, permissions, storage keys or messages. you change how existing things look, are laid out, are worded and move. if an idea needs a new feature, write it down in your final report instead of building it.
2. **no behaviour changes** in `src/background`, `src/llm`, or `src/shared` (except `accent.ts`, `i18n.ts`). every existing handler, `data-*` attribute and keyboard shortcut keeps working.
3. **lowercase ui text**, i18n for every string in all 9 languages, as in prompt 1.
4. `npm run typecheck && npm test && npm run build` and `node scripts/smoke.mjs` must pass at the end. update smoke selectors only if you had to rename something.
5. load the `impeccable` skill and run `/impeccable shape` on `src/app` to write the design brief, then follow it. load `frontend-design` for the visual decisions and `design-motion-principles` for motion. surface mode: **operate**. the brief wins over generic advice.

## step 1 · write `DESIGN.md` first

before touching code, write `DESIGN.md` at the repo root (impeccable reads it). it must contain, with exact values:

- **one-line product truth**: "reads the page you're on, answers, fills forms, and handles multi-step tasks for you. asks before anything risky." (the same line the wording prompt put in the manifest and readme; do not invent a new one.)
- **vocabulary**: the 4 verbs `capture`, `select`, `fill`, `ask` and the 2 scopes `this screen` / `whole page` set by the wording prompt are final. keep them.
- **personality**: quiet, precise, quick, a little playful (the cat), never loud.
- **anti-references**: purple/violet gradients, glowing borders, glassmorphism, dot grids, emoji icons, bouncing or pulsing ui, everything-rounded-xl cards, three-equal-cards layouts, hover-scale on everything.
- **color tokens** (dark and light) as below.
- **type scale, spacing scale, radii, elevation, motion tokens** as below.
- **component specs** as below.
- **voice & microcopy rules** as below.

then implement it.

## step 2 · the visual system

### color (neutral first, one accent)

- **dark** (default): canvas `#0a0a0b`, surface `#111113`, elevated `#18181b`, elevated-hover `#1f1f23`, border `#ffffff14` (8%), border-strong `#ffffff24`, text `#ededef`, text-muted `#a1a1aa`, text-subtle `#8b8b94`.
- **light**: canvas `#fafafa`, surface `#ffffff`, elevated `#f4f4f5`, elevated-hover `#ececef`, border `#0000000f`, border-strong `#0000001f`, text `#18181b`, text-muted `#52525b`, text-subtle `#6b6b73`.
- **accent**: keep the user's accent setting and presets, but the accent appears in at most **4 places on screen at once**: primary button, focus ring, active indicator, links. no tinted backgrounds, no colored window border, no colored shadows.
- **the teal header goes away.** the title bar uses the surface color with a bottom hairline. the brand comes from the cat mark and the wordmark, not from a colored bar. (keep `#024552` only inside the cat logo image.)
- status colors from prompt 1 (info, warning, destructive, success) stay, desaturated so they sit calmly next to the neutrals. every text/background pair ≥ 4.5:1, verified with `contrast()` in a unit test.

### type

- ui and body: host grotesk. display: bricolage grotesque, **only** for the wordmark and the empty-state title. mono: spline sans mono for code, shortcuts and token counts.
- scale (from prompt 1): 11 / 12 / 13 / 15 / 18 px. body text in the thread is 13 px with 1.55 line-height. labels 12 px, medium weight. meta (usage, timestamps) 11 px mono, subtle color.
- use `font-variant-numeric: tabular-nums` for every number that changes (opacity %, steps, token counts, timers).

### spacing, radii, elevation

- 4 px grid only (4, 8, 12, 16, 20, 24). window padding 12. gaps between thread messages 12. composer padding 10.
- radii: 6 / 10 / 14 (from prompt 1).
- elevation: flat surfaces separated by hairline borders. only floating things get a shadow: the window itself (`0 0 0 1px border, 0 12px 32px -8px rgba(0,0,0,.45), 0 2px 6px rgba(0,0,0,.2)` in dark, softer in light) and popovers (smaller version).

## step 3 · component specs

- **window chrome (40 px tall)**: left: 16 px cat mark + `tabwhisker` wordmark (13 px display, medium). center: empty, except the existing page-guard badge and clear-marks button when they apply (restyled as small neutral chips; do not fetch any new data such as the hostname). right: agent/settings segmented switch (icon-only, 28 px), theme toggle, close. the whole bar is the drag handle, cursor grab.
- **buttons**: 3 variants only. primary (accent fill, white or black ink chosen by `readableInk`, no inner highlight, no gradient), secondary (elevated fill + hairline border), ghost (transparent, text-muted, elevated on hover). heights 28 (sm) and 32 (md). icon-only buttons are square at the same heights. focus: 2 px accent ring with 2 px offset in the surface color.
- **inputs and composer**: one shared style. the composer is a single bordered box (radius 10) containing the textarea, a bottom row with the core actions on the left (capture, select, autofill as 28 px ghost icon buttons with tooltips showing name + shortcut), the `+` menu, and on the right mic + send (32 px primary). focus-within: border becomes border-strong + accent ring at 30% opacity. no inset shadow.
- **thread**: user messages right-aligned, elevated background, radius 10, max-width 85%. assistant messages are **not** in a box: plain text on the surface, full width, so the answer reads like a document. reasoning ("thinking") is a one-line ghost disclosure above the answer with a rotating chevron icon. the copy action appears as a ghost icon button on hover/focus of each assistant message, plus always visible on the last one. code blocks: elevated background, hairline border, radius 10, language label + copy button in a 28 px header row.
- **agent run status**: a slim inline row at the bottom of the thread: small spinner + "step 3 of 25" in 11 px mono + a ghost "stop" button in destructive color. no colored pills.
- **confirmation / handover / question cards** (`agent-widgets.tsx`): neutral elevated card, hairline border, a 2 px left rule in the status color (warning for confirm, info for handover), title 13 px medium, body 12 px muted, buttons right-aligned (primary + ghost).
- **empty state**: cat mark (40 px, on its white chip as `SPEC.md` asks), title "what do you need?" in 18 px display, then the 3 suggestion rows from prompt 1 as a clean list (icon, label, shortcut kbd right-aligned, full-width hover background). vertically centered slightly above middle.
- **settings**: single scroll column with section headers (12 px, medium, text-muted, uppercase is **not** allowed, keep lowercase) and grouped rows like macos / linear settings: label left, control right, description under the label in 11 px subtle. segmented controls for 2-4 options, selects for more. the provider picker becomes a select with the provider name + a green "connected" dot. api key row: masked input + ghost "show" + primary "verify & save". shortcuts as a clean table with kbd chips.
- **kbd chips**: 11 px mono, radius 6, elevated background, hairline border, no 3d shadow.
- **on-page layers** (`src/content/overlay.ts`, `guidance-layer.ts`, `page-border.ts`, `circle-select.ts`): same tokens and radii as the window, follow the theme. the autofill field highlight is a 1.5 px accent outline with a 3 px soft accent ring, radius matching the field when possible. the agent page border is a steady 2 px accent line at 70% opacity, no glow.

## step 4 · voice and microcopy

the copy was already rewritten by the wording prompt. do **not** rewrite it again. only touch a string if your new layout needs a shorter or new label, and then follow these rules (and update all 9 languages):

- short, concrete verbs. "capture", "select", "fill", "ask", "stop". no "unleash", "magic", "supercharge", no exclamation marks, no emoji.
- say what will happen: "fill visible fields" beats "autofill visible area".
- errors say what went wrong and what to do: "this site is protected, so tabwhisker won't read it." / "that key didn't work. check it on the anthropic console."
- placeholders: keep the ones from the wording prompt ("ask, or give it a task…" / "reply…").
- the product name is always `tabwhisker`, lowercase.
- keep the one-line promise from the wording prompt in `README.md`, `public/manifest.json` and `package.json`. do not change any behaviour.
- the agent is the headline capability: wherever the ui introduces the product (empty state, settings → agent), it should be clear that tabwhisker can act, not just chat.

## step 5 · motion (signature, but restrained)

on top of the motion from prompt 1:

- **one signature moment**: while the model is thinking (before the first token), the small cat mark in the title bar does a slow "peek": translateY 2 px down and back, 1.6 s, ease-in-out, opacity untouched. it stops the moment text starts streaming. reduced motion: no peek, show the spinner only. this is the only looping animation in the whole product.
- **streaming text**: new tokens fade in at the end (opacity 0.4→1 over 120 ms on the last chunk), no typewriter cursor.
- **segmented controls and the agent/settings switch**: the active indicator slides between options (transform only, 180 ms, `cubic-bezier(0.22, 1, 0.36, 1)`).
- **settings rows and suggestion rows**: background color transition 120 ms on hover. nothing scales.
- **theme switch**: keep the existing view-transition crossfade, 180 ms.
- every duration ≤ 200 ms except the signature peek. `prefers-reduced-motion` turns all transforms off.

## step 6 · polish and proof

1. run `/impeccable audit` then `/impeccable polish` on `src/app` and `src/content`, and apply what respects the rules above.
2. run the `design-motion-principles` audit and remove anything it flags as slop.
3. regenerate the smoke screenshots (dark and light: empty, composer with a capture, a seeded conversation with code, a running agent with a confirmation card, each settings section) and look at every one yourself at 1x. fix misalignments, uneven spacing, truncated labels, and anything that does not match `DESIGN.md`.
4. test the window at its minimum size (`MIN_SIZE` in `src/shared/settings.ts`) and at a large size: nothing overlaps, nothing is cut, the composer stays usable.
5. final report: what changed (grouped by area), the before/after screenshot pairs, and a list of feature ideas you noticed but did **not** build.
