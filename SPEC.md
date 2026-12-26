# tabwhisker — product specification (clean-room)

this is a functional specification. it describes **what** to build (behaviour, ux,
design), not how to write it. implement everything from scratch, in your own code,
with your own wording for every llm prompt. do not read or copy any existing codebase.

## concept

**tabwhisker** is a chrome extension (manifest v3) that acts as a universal browser
copilot inside a small floating window injected into any page. it reads whatever
form, email, document, web app, article, quiz, or code is on the user's screen,
answers directly with an llm, and can suggest or apply autofill actions on page
inputs. the window can be moved, resized, and hidden with a shortcut. the mascot
is a black cat peeking over a browser window, whiskers over your tab.

it is a universal study and work copilot for everyday web tasks — not code-only,
and not pitched as a way to evade supervision.

local-first by default with chrome built-in ai (gemini nano), plus bring-your-own-key
multi-provider support: anthropic (claude), openai (gpt), google (gemini), and
custom openai-compatible endpoints. keys stay in the browser and are sent only to
the chosen provider. there is no server.

## tech

- chrome mv3 extension, typescript, react 18, vite, tailwind 4.
- a background service worker handles shortcuts, context menus, screen capture,
  autofill message relaying, optional cdp trusted input, and injecting the window.
- the floating window and suggestion border layer are injected into the page with
  `chrome.scripting` inside a closed shadow root; the react ui lives in an extension
  iframe inside that window (so the page cannot read the api key, conversation, or
  autofill payloads). no chrome side panel.
- autofill snapshots, plans, and execution messages travel exclusively over
  `chrome.runtime` / `chrome.tabs`, never over `window.postMessage`.

## the floating window

- draggable by its title bar, resizable from any edge or corner, opaque (`100%`),
  and show/hide via a keyboard shortcut (`alt+shift+w`) and the toolbar icon.
- remembers its position and size; reappears on its own after the user navigates to a
  new page or switches tabs (re-injected by the service worker when it was left open).
- hides itself (and any suggestion borders) for the moment a screenshot is taken, so
  neither appears in the capture.
- the open/closed state is owned by the service worker (a content script cannot write
  `chrome.storage.session` by default — have the window report its state by message).
- cannot appear on chrome's own pages (`chrome://…`, the web store).

## "chat" tab & autofill

- empty state shows only the cat logo chip, title, and one line of text.
- bottom composer bar holds capture, select, fill, `+`, and send. inside `+`:
  add file, attach tab (`@tab`), and think longer (when the provider supports effort).
- area selection captures immediately on mouse release (or element click), with
  `esc` to cancel — no post-crop action bar.
- full-page fill (`alt+shift+f`) snapshots the whole page and fills or suggests
  actions across it.
- the llm answers, streaming live: the direct answer first (ready-to-use form or
  email text, the chosen option for multiple-choice, the final result for a
  calculation, a complete code block for coding, the corrected sentence for a
  language task), then a short justification adapted to the subject. include
  time/space complexity only when the answer is code.
- structured `<AUTOFILL>` plans are stripped live during streaming so raw json
  never flashes in the ui, validated against the captured field snapshot, and never
  target passwords, payment cards, otp/2fa fields, hidden/file inputs, or
  destructive/checkout buttons.
- **ghost text, borders & keyboard acceptance**: targeted empty fields preview
  suggested text inline alongside scroll-locked outlines at `0.85` opacity. `tab`
  to fill and on-page status popups are always on; `esc` dismisses; `undo`
  (`alt+shift+z`) restores prior field values and checked states.
- **fast autofill & local profile**: direct fill uses a concise low-effort
  dom+text pass when fields and page text are readable (falling back to
  screenshots for visual-only pages), and draws on the single local profile stored
  in `chrome.storage.local`.
- **store-safe hybrid input engine**: framework-safe native dom setters + event
  sequences across native inputs, selects, radios, checkboxes, contenteditable
  editors, open shadow dom, and same-origin iframes. default builds omit
  `debugger` for chrome web store compliance; `npm run build:cdp` adds the
  opt-in `chrome.debugger` fallback (disabled by default in settings).
- a context menu entry on selected text ("ask tabwhisker about …") quotes that text
  into chat, and a page context menu entry ("fill whole page") triggers autofill.
- screenshots are downscaled (longest edge ~1568px, jpeg) before sending, to save tokens.
- no autonomous agent, multi-step task runner, voice input, summarize page, polish
  draft, debug mode, or extract mode.

## settings

- **model**: provider picker (chrome built-in ai / anthropic / openai / google /
  custom), free-text model id with datalist suggestions, per-provider api key with
  verify-before-save (or gemini nano availability check + download progress).
- **autofill**: single local profile text box (open at the top of the section; old
  multi-profile setups merge into it with the active profile first), autofill
  on/off toggle, and local site cache toggle + clear.
- **keyboard shortcuts**: inside a closed `<details>` section.
- **general**: interface language (9 languages), reply language (`auto` matches the
  page's language), 6 theme color presets, and blocked sites (the only site list,
  inside a closed `<details>` section).

## llm layer

- a neutral message format (text parts + base64 image parts), converted per provider.
- chrome built-in ai (gemini nano) via `LanguageModel`.
- anthropic via the official sdk (streaming, adaptive thinking when supported).
- openai / custom endpoints via fetch to chat-completions sse; images as data urls.
- google (gemini) via fetch to streamGenerateContent sse; images inline.
- show token usage for every provider; show a dollar cost only for models with
  known pricing.
- render math in markdown answers (katex), plus syntax-highlighted code blocks with
  copy and csv export for tables.

## keyboard shortcuts

- show / hide the window (`alt+shift+w`); capture this tab (`alt+shift+s`);
  select an area (`alt+shift+c`); fill whole page (`alt+shift+f`); accept
  suggestion (`tab`); clear suggestions (`esc`); undo fill (`alt+shift+z`).

## design

- dark and light themes. default accent is magenta `#d42675` with 6 presets.
- all ui text is lowercase and localized across 9 languages in `src/shared/i18n.ts`.
  the reply language is a separate setting. third-party model names keep their own
  casing.
- logo: the black cat peeking over a browser window, shown on a white rounded chip.

## quality

- unit tests (vitest) for pure helpers (autofill guardrails/extraction, pricing/usage,
  accent math, prompt wording, settings coercion & migrations, manifest contract,
  shortcuts, site guard, site cache, streaming, security).
- chrome e2e smoke harness (`scripts/smoke.mjs`) covering injection, empty state,
  tools tray, settings control count, profile visibility, shortcuts accordion,
  captures, immediate crop capture & esc cancel, autofill borders/tab/undo,
  window drag/resize, old low opacity recovery, and re-injection.
