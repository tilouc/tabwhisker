# tabwhisker

reads the page you're on, answers, fills forms, and handles multi-step tasks for you. asks before anything risky.

## what it does

- **agent**: give tabwhisker a multi-step task across clicks, typing, and opening sites. choose **ask before acting** or **act without asking** in settings, with payments, passwords, access grants, and captchas always waiting for you, up to your chosen max steps per task.
- **answers**: capture the active tab (`alt+shift+s`), select part of the page (`alt+shift+c`), add other open tabs (`@tab`), upload images or text files, speak with voice input, or search the web.
- **fill**: fill the whole page (`alt+shift+g`) or only this screen (`alt+shift+f`), press `tab` to fill suggested fields one by one, `esc` to clear suggestions, or undo directly on the page (`alt+shift+z`).
- **privacy**: tabwhisker has no server. api keys, chats, and local profiles stay in your browser and go only to the model provider you pick. banking, crypto, checkout, login, password vault, gov/health, cloud console, captcha, adult, and weapon sites are always blocked.
- **languages**: runs in 9 interface languages (`en`, `fr`, `es`, `de`, `it`, `pt`, `ja`, `ko`, `zh`), plus configurable reply language.

## shortcuts

edit any shortcut in **settings -> keyboard shortcuts** or `chrome://extensions/shortcuts`.

| action | default |
| --- | --- |
| fill whole page | `alt+shift+g` |
| fill this screen | `alt+shift+f` |
| select an area | `alt+shift+c` |
| show / hide tabwhisker | `alt+shift+w` |
| capture this tab | `alt+shift+s` |
| accept suggestion | `tab` |
| clear suggestions | `esc` |
| undo fill | `alt+shift+z` |

## setup

```sh
npm install
npm run build
```

open `chrome://extensions`, turn on developer mode, click **load unpacked**, and pick `dist/`.

## dev

```sh
npm run typecheck   # typescript check
npm test            # unit tests (vitest)
npm run build       # chrome web store-safe build
npm run build:cdp   # local build with opt-in cdp fallback
```

## license

mit
