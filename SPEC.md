# tabwhisker — product specification (clean-room)

this is a functional specification. it describes **what** to build (behaviour, ux,
design), not how to write it. implement everything from scratch, in your own code,
with your own wording for every llm prompt. do not read or copy any existing codebase.

## concept

**tabwhisker** is a chrome extension (manifest v3) that acts as a universal browser
copilot inside a small floating window injected into any page. it reads whatever
form, email, document, web app, article, quiz, or code is on the user's screen,
answers directly with an llm, and can suggest or apply autofill actions on visible
page inputs. the window can be moved, resized, made translucent, and hidden with a
shortcut. the mascot is a black cat peeking over a browser window, whiskers over your tab.

it is a universal study and work copilot for everyday web tasks — not code-only,
and not pitched as a way to evade supervision.

bring-your-own-key, multi-provider: anthropic (claude), openai (gpt), google (gemini).
keys stay in the browser and are sent only to the chosen provider. there is no server.

## tech

- chrome mv3 extension, typescript, react 18, vite, tailwind.
- a background service worker handles shortcuts, context menus, screen capture,
  autofill message relaying, optional cdp trusted input, and injecting the window.
- the floating window and suggestion border layer are injected into the page with
  `chrome.scripting` inside a closed shadow root; the react ui lives in an extension
  iframe inside that window (so the page cannot read the api key, conversation, or
  autofill payloads). no chrome side panel.
- autofill snapshots, plans, and execution messages travel exclusively over
  `chrome.runtime` / `chrome.tabs`, never over `window.postMessage`.

## the floating window

- draggable by its title bar, resizable from a corner, an opacity slider (down to
  ~10%), and show/hide via a keyboard shortcut and the toolbar icon.
- remembers its position and size; reappears on its own after the user navigates to a
  new page or switches tabs (re-injected by the service worker when it was left open).
- hides itself (and any suggestion borders) for the moment a screenshot is taken, so
  neither appears in the capture.
- the open/closed state is owned by the service worker (a content script cannot write
  `chrome.storage.session` by default — have the window report its state by message).
- cannot appear on chrome's own pages (`chrome://…`, the web store).

## "solve" tab & autofill

- auto-screenshot (enabled by default): hitting `solve`, `autofill`, or `debug`
  with no queued screenshots captures the active tab and visible interactive fields
  automatically; users can also manually queue up to ~5 screenshots.
- the llm answers, streaming live: the direct answer first (ready-to-use form or
  email text, the chosen option for multiple-choice, the final result for a
  calculation, a complete code block for coding, the corrected sentence for a
  language task), then a short justification adapted to the subject. include
  time/space complexity only when the answer is code. it works for any web task.
- structured `<AUTOFILL>` plans are stripped live during streaming so raw json
  never flashes in the ui, validated against the captured field snapshot, and never
  target passwords, payment cards, otp/2fa fields, hidden/file inputs, or
  destructive/checkout buttons.
- **ghost text, borders & keyboard acceptance**: in `suggest` mode (default),
  targeted empty fields preview suggested text inline alongside scroll-locked
  borders (streaming in live as actions arrive) whose opacity scales from `0%`
  (completely transparent while keeping `tab` active) to `100%`. focus advances
  smoothly so pressing `tab` steps field by field (or fills all when unfocused);
  `esc` dismisses; `undo` restores prior field values and checked states. in
  `auto` mode, validated actions apply immediately with 1-click `undo`.
- **fast autofill & local profile**: direct `autofill` uses a concise low-effort
  DOM+text pass when fields and page text are readable (falling back to
  screenshots for visual-only pages), and can draw on an optional local
  `autofill profile / memory` stored in `chrome.storage.local`.
- **store-safe hybrid input engine**: framework-safe native dom setters + event
  sequences across native inputs, selects, radios, checkboxes, contenteditable
  editors, open shadow dom, and same-origin iframes. default builds omit
  `debugger` for chrome web store compliance; `npm run build:cdp` adds the
  opt-in `chrome.debugger` fallback (disabled by default in settings).
- "debug": after an answer, re-capture the error / failing test / validation
  feedback and get a fix.
- "ask a follow-up": switch to the chat tab, carrying the previous answer as
  grounding context so the user can dig in without re-explaining.
- screenshots are downscaled (longest edge ~1568px, jpeg) before sending, to save tokens.

## "chat" tab

- free conversation on any subject, reading the allowed page text automatically,
  with optional screenshots of the current tab attached and a `fill` action that
  captures and suggests autofill directly.
- a context menu entry on selected text ("ask tabwhisker about …") quotes that text into chat.
- no autonomous agent, multi-step task runner, or voice input.

## settings

- provider picker (anthropic / openai / google).
- model id as a free-text field with a short datalist of suggestions (so any id the key
  can access works, including new ones); a sensible default per provider.
- one api key stored per provider (switching providers keeps each key).
- a reasoning-effort control, shown only for providers that support it (anthropic).
- autofill controls: mode (`suggest` / `auto` / `off`), suggestion border opacity
  slider (`0%` transparent to `100%`), `tab` acceptance toggle, auto-screenshot
  toggle, and opt-in trusted input engine (`cdp`) toggle backed by chrome optional
  permissions.
- reply language (`auto` matches the page's language, or force a specific one) and
  optional code language (used only when a task involves code).
- accent color: presets plus a custom color picker, previewed live (including
  suggestion borders).
- verify the key with a cheap call before saving.

## llm layer

- a neutral message format (text parts + base64 image parts), converted per provider.
- anthropic via the official sdk (use its streaming; on the current models, adaptive
  thinking with a summarized display, the effort control, and server-side refusal
  fallback; for unknown model ids send a plain request so it doesn't error).
- openai via fetch to its chat-completions streaming endpoint (sse); images as data urls.
- google (gemini) via fetch to its streamGenerateContent sse endpoint; images inline.
- show token usage for every provider; show a dollar cost only for models you have
  pricing for (keep a small hard-coded price table; omit cost otherwise).
- render math in markdown answers (katex), plus syntax-highlighted code blocks with a
  copy button.

## keyboard shortcuts (chrome commands)

- show / hide the window; screenshot the current tab; solve / debug; start over
  (clear screenshots, suggestions, and answers); autofill page (user-assignable).

## design

- dark theme (near-black zinc background). the window title bar and the ui header use a
  deep teal (#123c48 / #1c4d5d). default accent is magenta #dd2f7f. zinc-light text.
- all ui text is in english, lowercase (a deliberate, strict style choice). the
  reply language is a separate, user-facing setting (see settings). third-party model names
  (e.g. "Claude Opus 5.5") keep their own casing.
- logo: the provided image (a black cat peeking over a browser window), shown on a white
  rounded chip so it reads on the dark ui; generate the extension icons from it, cropped
  to the cat so it stays legible at 16px.

## quality

- unit tests (vitest) for the pure helpers (autofill guardrails/extraction,
  pricing/usage, accent math, prompt wording, settings coercion, manifest contract,
  provider/key selection).
- chrome e2e smoke harness covering injection, settings, screenshots, autofill
  snapshot/borders/0%-opacity/tab-accept/undo, window drag/resize/opacity, and
  re-injection.
- a ci workflow that typechecks, runs the tests, and builds.

## brand assets carried over (the only reused material)

- the name **tabwhisker**.
- the logo file **logo.png** (provided alongside this spec).

everything else — all code and all llm prompt text — you write yourself. you may license
the result however you like.
