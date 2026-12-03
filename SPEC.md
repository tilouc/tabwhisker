# tabwhisker — product specification (clean-room)

this is a functional specification. it describes **what** to build (behaviour, ux,
design), not how to write it. implement everything from scratch, in your own code,
with your own wording for every llm prompt. do not read or copy any existing codebase.

## concept

**tabwhisker** is a chrome extension (manifest v3) that reads whatever question or content
is on the user's screen and answers it with an llm, inside a small floating window
injected into the page. the window can be moved, resized, made translucent, and hidden
with a shortcut. the mascot is a black cat peeking over a browser window, whiskers over your tab.

it is a study and work copilot: screenshot any question, article, or problem, and get
an answer. not pitched as a way to evade exam proctoring.

bring-your-own-key, multi-provider: anthropic (claude), openai (gpt), google (gemini).
keys stay in the browser and are sent only to the chosen provider. there is no server.

## tech

- chrome mv3 extension, typescript, react 18, vite, tailwind.
- a background service worker handles shortcuts, context menus, screen capture, and
  injecting the window.
- the floating window is injected into the page with `chrome.scripting`; the react ui
  lives in an extension iframe inside that window (so the page can't read the api key
  or the conversation). no chrome side panel.

## the floating window

- draggable by its title bar, resizable from a corner, an opacity slider (down to
  ~10%), and show/hide via a keyboard shortcut and the toolbar icon.
- remembers its position and size; reappears on its own after the user navigates to a
  new page or switches tabs (re-injected by the service worker when it was left open).
- hides itself for the moment a screenshot is taken, so it never appears in the capture.
- the open/closed state is owned by the service worker (a content script cannot write
  `chrome.storage.session` by default — have the window report its state by message).
- cannot appear on chrome's own pages (`chrome://…`, the web store).

## "solve" tab

- the user captures the current tab (up to ~5 screenshots for one question), then hits
  solve.
- the llm answers, streaming live: the direct answer first (the chosen option for a
  multiple-choice question, the final result for a calculation, a complete code block
  for a coding problem, the corrected sentence for a language exercise), then a short
  justification adapted to the subject. include time/space complexity only when the
  answer is code. it must work for any subject, not just code.
- "debug": after an answer, re-capture the error / failing test / feedback and get a fix.
- "ask a follow-up": switch to the chat tab, carrying the previous answer as grounding
  context so the user can dig in without re-explaining.
- screenshots are downscaled (longest edge ~1568px, jpeg) before sending, to save tokens.

## "chat" tab

- free conversation on any subject, with an optional screenshot of the current tab
  attached.
- a context menu entry on selected text ("ask tabwhisker about …") quotes that text into chat.

## settings

- provider picker (anthropic / openai / google).
- model id as a free-text field with a short datalist of suggestions (so any id the key
  can access works, including new ones); a sensible default per provider.
- one api key stored per provider (switching providers keeps each key).
- a reasoning-effort control, shown only for providers that support it (anthropic).
- code language (for code answers) and reply language (auto = match the question's
  language, or force a specific one).
- accent color: presets plus a custom color picker, previewed live.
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
  (clear screenshots and answers).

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

- unit tests (vitest) for the pure helpers (pricing/usage, accent math, prompt wording,
  provider/key selection).
- a ci workflow that typechecks, runs the tests, and builds.

## brand assets carried over (the only reused material)

- the name **tabwhisker**.
- the logo file **logo.png** (provided alongside this spec).

everything else — all code and all llm prompt text — you write yourself. you may license
the result however you like.
