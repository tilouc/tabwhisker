# prompt 1 · fix everything from the audit

> paste everything below the line into antigravity, from the root of the tabwhisker repo.
> it assumes `design/audit.md` is in the repo and the skills `impeccable`, `frontend-design` and `design-motion-principles` are in `.agents/skills/`.

---

you are working on **tabwhisker**, a chrome mv3 extension (react 18 + tailwind 4 + vite). the ui is a floating window injected into the page (`src/content/inject.ts`) that loads an iframe (`src/app`). read `design/audit.md` first: it lists every problem with file and line numbers. your job is to fix all of them.

## hard rules

1. **do not add features.** no new settings, no new buttons that do new things, no new providers, no new permissions. you may move, merge, relabel and restyle existing controls.
2. **do not change behaviour** of the agent, autofill, capture, voice, storage or messaging code (`src/background`, `src/shared` except `accent.ts` and `i18n.ts`, `src/llm`). if a fix seems to need a behaviour change, stop and tell me.
3. **keep all ui text lowercase** (deliberate style from `SPEC.md`). third-party model names keep their own casing.
4. **every user-visible string and every aria-label goes through `t(lang, key)`** in `src/shared/i18n.ts`, and every new key gets a real translation in all 9 languages (en, fr, es, de, it, pt, ja, ko, zh). no english fallbacks hard-coded in components.
5. **keep `data-*` attributes** that tests or the smoke harness use. if you rename one, update `scripts/smoke.mjs` in the same change.
6. after each phase run `npm run typecheck && npm test && npm run build`. all must pass before you move on.
7. use the skills: load `impeccable` and run its `critique` on `src/app` before you start phase 2, and its `polish` at the very end. use `design-motion-principles` (create mode) for phase 4. this is an **operate** surface (a tool people use to get a task done), so precision and restraint beat spectacle.

## phase 1 · bugs (audit p0, items 1 to 5)

1. **danger tokens.** replace every `danger*` class with the existing `destructive*` tokens (`bg-destructive`, `bg-destructive-soft`, `border-destructive`, `text-destructive-foreground`). files: `src/app/tabs/agent.tsx` (stop button ~l.1301, mic ~l.1801 and ~l.1822), `src/app/components/agent-widgets.tsx` (~l.51, ~l.226). then grep the whole `src/` for any other tailwind class that references a color token not declared in `@theme inline` in `src/app/index.css`, and fix those too.
2. **code blocks in light theme.** stop importing `highlight.js/styles/github-dark.css` globally in `src/app/components/markdown.tsx`. write a small token-based hljs theme in `index.css` (keywords, strings, numbers, comments, titles, plain text) using css variables that have a dark and a light value. plain code text must use `--tw-foreground`. every token color must reach at least 4.5:1 on the code block background in both themes; check it with `contrast()` from `src/shared/accent.ts` and add a unit test in `tests/accent.test.ts` that asserts it.
3. **deep-thinking toggle.** in `src/app/tabs/agent.tsx` only render the lightbulb button when `supportsEffort(settings.provider)` is true. when toggling, remember the previous high level: turning it off sets `low`, turning it back on restores the last level the user had (`high`, `xhigh` or `max`), defaulting to `high`. keep this in component state or reuse existing settings fields; do not add a new setting.
4. **smoke harness.** update `scripts/smoke.mjs` to match the current ui: 2 tabs (`agent`, `settings`), chrome ai as default provider, the current autofill settings markup. it must run to the end with zero `FAIL` lines and write fresh screenshots to `.smoke/`. add screenshots for: empty agent (dark), tools visible, a seeded conversation in dark and light (seed `session:tab-session:1` in localStorage with a few `PersistedSolveEntry` items including a fenced code block), and each settings section.
5. **readme.** rewrite the "what it does" section of `README.md` so it describes the current ui (one agent surface + settings), not separate solve and chat tabs. keep it short. lowercase.

## phase 2 · visual identity (audit items 6 to 12)

1. **neutral surfaces.** in `themePalette()` (`src/shared/accent.ts`) stop mixing the accent into `canvas`, `surface`, `elevated`, `elevatedHover`, `border`, `borderStrong`, `foreground`, `muted`, `subtle` and `stageDot`. use neutral zinc values (dark: near-black zinc as `SPEC.md` asks; light: neutral off-white). the accent should only color: the primary button, the focus ring, the active selection indicator, links, and the selected swatch. `windowBorder` becomes a neutral hairline (white ~10% in dark, black ~10% in light), `windowShadow` becomes a neutral, soft, layered shadow with no accent in it. update `src/content/inject.ts` fallbacks to match. update `tests/accent.test.ts` accordingly.
2. **one status palette.** add semantic tokens to `index.css` (`--tw-info`, `--tw-info-soft`, `--tw-info-ink`, `--tw-warning`, `--tw-warning-soft`, `--tw-warning-ink`, with dark and light values) next to the existing destructive and success ones, and expose them in `@theme inline`. replace **every** raw tailwind palette class (`blue-*`, `amber-*`, `red-*`, etc.) in `src/app` with these tokens: running status and queued items → info, confirmation card → warning, site blocked badge → destructive. after this, `grep -rE "(red|blue|amber|green|orange|violet|purple|sky|yellow)-[0-9]{3}" src/app` must return nothing.
3. **on-page layers.** in `src/content/overlay.ts`, `src/content/page-border.ts` and `src/content/guidance-layer.ts`, replace hard-coded `#22c55e`, `#ef4444`, `#141419`, `#f4f4f6`, the orange `rgba(249,115,22,…)` action highlight, etc. with css variables injected from the same palette (pass the current theme + accent the way `page-border.ts` already does for the accent). the autofill tooltip and status popup must follow light/dark. the agent action highlight uses the accent, not orange.
4. **remove the violet-500 preset.** replace `#8b5cf6` in `ACCENT_PRESETS` with a less generic indigo or plum, and make sure every preset passes 4.5:1 with its `readableInk()` text. darken the default magenta slightly (or adjust `LIGHT_INK_BIAS`) so white text on the default accent reaches at least 4.5:1. update the tests.
5. **type scale.** define exactly 5 text sizes as tailwind theme values in `index.css` (suggested: 11, 12, 13, 15, 18 px, named `--text-2xs`, `--text-xs`, `--text-sm`, `--text-md`, `--text-lg` with matching line-heights) and replace every arbitrary `text-[…px]` in `src/app` with one of them. nothing below 11 px. the display font (`tw-display`) is only used for headings and the empty-state title, not for buttons, tabs or labels. remove every `uppercase` class (`agent-widgets.tsx` ~l.36, ~l.105, ~l.226, `settings/agent-section.tsx` ~l.265): the ui is lowercase by design.
6. **radius scale.** define 3 radii: `--radius-sm` 6px (chips, kbd, small buttons), `--radius-md` 10px (inputs, buttons, cards, bubbles), `--radius-lg` 14px (the window, popovers). replace every `rounded`, `rounded-md`, `rounded-lg`, `rounded-xl`, `rounded-[…]` accordingly. `rounded-full` only for real circles (swatches, status dots).
7. **one surface style: flat.** remove the skeuomorphic bevels and inner shadows (`.tw-chassis`, `.tw-kbd` inset, `.tw-dock` inset, `.tw-check` inset, the fader thumb bevel, the `shadow-[inset_…]` arbitrary classes in components). separation comes from 1px borders and one elevation shadow for floating things (popovers, the tools tray if it floats). remove the dot grid (`.tw-stage-grid`) everywhere. replace the gradient resize grip with a simple 2-line svg or nothing (the window already has 8 invisible resize handles).
8. **comments.** rewrite the decorative comments in `src/app/index.css` (font "foundry", "milled", "machined", "sculpted", "precision hardware", etc.) and any similar ones you find into plain one-line comments that say why the rule exists.
9. **icons.** create `src/app/components/icons.tsx` exporting each svg icon used in the app as a component (`IconSend`, `IconMic`, `IconCamera`, `IconCrop`, `IconTab`, `IconWand`, `IconGlobe`, `IconBulb`, `IconUpload`, `IconTrash`, `IconClose`, `IconSun`, `IconMoon`, `IconSettings`, …) with one shared stroke width (1.75) and a `size` prop (14 or 16). replace every inline svg and every `×` / `▶` / `−` / `+` text glyph used as an icon.

## phase 3 · ux (audit items 13 to 20)

1. **header.** title bar left to right: drag area with the small cat mark (16px, from `icons/logo-mark.png`) + the word `tabwhisker` in the display font, then the page status (blocked badge / clear-marks button, as today), then on the right: theme toggle and close. **move the opacity slider out of the header** into settings → general (it already persists through the same `set-opacity` message; reuse it, do not add a new setting). the opacity value must keep working exactly as before.
2. **tabs.** replace the 2 full-width icon tabs with a compact segmented control or two icon buttons inside the header itself (agent / settings), so the window loses a whole row. keep `role="tab"`, arrow-key handling, `aria-selected`, `data-tab`. use a chat-bubble or cat-related icon for the agent, not the generic robot.
3. **show the core actions.** in the composer, show the 3 core actions directly as labelled icon buttons above or beside the input, always visible: **capture** (screenshot), **select** (circle select), **autofill**. keep the less frequent ones (upload, attach tab, web search, deep thinking) behind the `+` button, which becomes a small popover menu with icon + text label + shortcut for each item. same handlers, same `data-action` attributes.
4. **empty state.** replace "ready when you are." with a short title ("what do you need?") plus 3 clickable suggestion rows: "capture & ask" (capture + solve), "fill this form" (autofill with the default scope), "select an area" (circle select). (final wording is set in phase 5.) each row shows its keyboard shortcut using `formatShortcutDisplay()`. they call the existing handlers. keep the cat mark, smaller, without hover scale. all strings through i18n.
5. **no-key state.** the "need a key first" banner becomes a neutral info note (not `tone="bad"`, not `role="alert"`), with a primary-styled "add a key" button that opens settings.
6. **settings navigation.** make the settings section switcher a real tab pattern: `role="tabpanel"` on the content with `aria-labelledby`, arrow keys / home / end, i18n `aria-label`. translate effort levels through i18n instead of showing raw enum values. move "keyboard shortcuts" out of the collapsed `<details>` in general into its own visible group (still inside general, or as a 5th section `shortcuts` that already has the i18n key `settings.nav.shortcuts`).
7. **i18n sweep.** fix every hard-coded english string listed in audit item 18, including the ones used as user message text in the thread (`agent.tsx` ~l.542-547, ~l.704-706, ~l.872-873, ~l.1366), the `${outcome.message} saved.` concatenation in `settings.tsx`, the unauthorized-frame screen (use the stored ui language, fall back to english only if settings cannot load), and every aria-label / sr-only text. add a test in `tests/shared.test.ts` (or a new `tests/i18n.test.ts`) that fails if any language is missing a key that english has.
8. **hit targets.** send button 32×32, other composer icon buttons 28×28 minimum, header icon buttons 28×28.

## phase 4 · motion (audit items 21 to 23)

use the `design-motion-principles` skill, create mode, emil kowalski lens weighted highest (restraint, frequency rule).

1. **remove:** every `transition-all` (replace with the exact properties: `transition-colors`, `transition-[opacity,transform]`, …), every `hover:scale-*` on non-buttons (logo, thumbnails, swatches), `animate-pulse` on the loading skeleton (use the existing `.tw-scanbar` shimmer or a static skeleton), the infinite breathing on the page border (`page-border.ts`: keep a steady border, animate only its fade in/out).
2. **add, and only these:**
   - window open: opacity 0→1 + translateY(6px)→0 + scale(0.98)→1, 180ms, `cubic-bezier(0.22, 1, 0.36, 1)`. close: 120ms, reverse, then `display: none`. implement in `inject.ts` without breaking `data-concealed` (screenshots must still hide the window instantly, no transition).
   - tools popover: opacity + 4px translate + scale(0.97) from its anchor, 140ms in, 100ms out.
   - new messages: opacity 0→1 + translateY(4px)→0, 160ms, only for messages added after mount (not when restoring a session).
   - buttons: `active:scale-[0.97]` on real buttons only, 100ms. primary send button: icon swaps to a spinner while running (already exists), with a 120ms crossfade.
   - mic recording: replace the pulsing dot with a steady red dot plus a subtle 1.2s opacity breathe on the dot only.
3. everything respects `prefers-reduced-motion: reduce` (no transforms, opacity only or nothing).
4. use only `transform` and `opacity` for animation. no layout properties.

## phase 5 · wording

skip it here. the copy is handled by `design/prompt-wording.md`, which runs right after this prompt. do not rewrite strings beyond what phases 1 to 4 need.

## done means

- `npm run typecheck`, `npm test`, `npm run build` pass.
- `node scripts/smoke.mjs` passes with zero `FAIL` and produces fresh screenshots.
- `grep -rn "transition-all\|animate-pulse\|danger\|github-dark" src` returns nothing.
- `grep -rnE "text-\[[0-9.]+px\]|rounded-\[" src/app` returns nothing.
- no new entries in `public/manifest.json` permissions.
- run `/impeccable polish` on `src/app` as the last step and apply only fixes that respect the rules above.
- give me a short list of what you changed per phase, and anything you could not do.
