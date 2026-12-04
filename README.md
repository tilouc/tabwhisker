# tabwhisker

a floating browser copilot that reads your screen, answers directly, and autofills forms with `tab`.

## what it does

- **solve** — captures the active tab (up to five screenshots) or lets you circle any area on screen, then answers directly across forms, emails, quizzes, research, and code. hides itself from its own screenshots.
- **autofill** — reads visible inputs dom-first (falling back to screenshots when needed), previews inline ghost text and scroll-locked borders (`0–100%` opacity), and lets you press `tab` to fill, `esc` to dismiss, or undo in one click.
- **chat** — ask follow-up questions by text or voice, attach screenshots, fill the page, or right-click any selection to ask about it.
- **settings** — bring your own anthropic, openai, or google api key; set a local autofill profile, autofill mode (`suggest` / `auto` / `off`), border opacity, reply language, accent color, and custom shortcuts.

keys, chats, and profile details stay local in your browser and go only to the provider you choose. passwords, payment cards, otp codes, and destructive buttons are never read or filled.

## shortcuts

customizable in **settings → commands & shortcuts** or `chrome://extensions/shortcuts`.

| action | default |
| --- | --- |
| autofill page directly | `alt+shift+f` |
| circle to select | `alt+shift+c` |
| show / hide window | `alt+shift+w` |
| capture & solve | `alt+shift+a` |
| screenshot tab | `alt+shift+s` |
| start over | `alt+shift+x` |
| undo autofill | `alt+shift+z` |
| accept suggestion | `tab` |
| dismiss suggestions | `esc` |

## setup

```sh
npm install
npm run build
```

open `chrome://extensions`, turn on developer mode, click **load unpacked**, and select `dist/`.

## dev

```sh
npm run typecheck   # typescript check
npm test            # unit tests (vitest)
npm run build       # chrome web store-safe build
npm run build:cdp   # local build with opt-in cdp fallback
```

## license

mit
