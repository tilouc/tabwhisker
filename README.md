# tabwhisker

a chrome extension that floats a small window over any page, screenshots the
tab, and asks a model about what is on screen. it answers first and explains
after, and keeps the conversation going in a chat tab.

## what it does

- **solve** — take up to five screenshots of the current tab, add an optional
  hint, and get an answer. the window hides itself from its own screenshots.
- **chat** — a normal conversation, with screenshots attachable; "ask about
  this" in the right-click menu drops a quoted selection straight into it.
- **settings** — pick anthropic, openai or google, paste that provider's key,
  and type any model id your key can reach. accent colour, code language and
  reply language live here too.

keys stay in this browser's extension storage and are sent only to the provider
they belong to. the window is an extension page inside a closed shadow root, so
the page underneath can read neither the key nor the conversation.

## shortcuts

| action | key |
| --- | --- |
| show or hide the window | `alt+shift+w` |
| screenshot the tab | `alt+shift+s` |
| solve what has been captured | `alt+shift+a` |
| start over | `alt+shift+x` |

chrome rejects `enter` in a command, which is why solve is `a`.

## running it

```sh
npm install
npm run build
```

then `chrome://extensions` → developer mode → **load unpacked** → pick `dist/`.

`npm run dev` rebuilds on change; reload the extension to pick it up.

## development

```sh
npm run typecheck   # tsc --noEmit
npm test            # vitest, pure helpers only
npm run build       # two passes: esm for the worker and ui, iife for content
node scripts/smoke.mjs <outdir>   # drives the real build in a headless browser
```

the smoke script serves `dist/` over http, injects the real content script into
a mock page with a shimmed `chrome` api, and walks the whole flow — injection,
settings, capture, drag, resize, opacity, hide, re-injection — writing
screenshots to the directory you name. it needs a local chrome; set `CHROME` if
it is not at the usual path.

ci runs typecheck, tests and build on every push.

## layout

```
public/      manifest, panel.html, generated icons
src/
  worker/    service worker: shortcuts, menus, tab capture, pending work
  content/   the floating window: shadow host, iframe, geometry
  app/       the react ui — tabs, state hooks, markdown rendering
  llm/       one adapter per provider behind a single streaming interface
  shared/    protocol, settings, image helpers used by all three worlds
scripts/     icon generation and the smoke harness
tests/       vitest
```

mit licensed.
