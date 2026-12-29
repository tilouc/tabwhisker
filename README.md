# tabwhisker

never type the same thing twice: a black cat remembers your form answers in your browser, fills them with `alt + c`, and can knock down cookie banners that have a clear reject button.

![tabwhisker demo](store/demo.gif)

## how it works

1. press `alt + c` when the cat proposes `reject cookies` to knock down a cookie banner (when it has a clear reject button)
2. press `alt + c` on a form to bring out the cats on the fields tabwhisker knows
3. press `tab` to confirm one field, `alt + c` to confirm all remaining safe fields, or `alt + k` to edit the focused suggestion
4. say yes to what you want to keep

it does not work on every site or every cookie banner. nothing runs until you click `i agree, start` on the first open. you can turn off automatic hints with `the cat shows up by itself` in settings (`alt + c` still checks the page when you press it).

## install

from the chrome web store: coming soon.

by hand from `dist/`:

```sh
npm install
npm run build
```

open `chrome://extensions`, turn on developer mode, click `load unpacked`, and pick `dist/`.

## privacy

tabwhisker has no server, no account, and no ads.
your answers stay inside your browser and are saved only when you say yes.
passwords, payment cards, one-time codes, and blocked sites are never read or filled. read [PRIVACY.md](PRIVACY.md) for the details.

## optional ai

the cat and your saved answers work with no ai and no api key.
if you want help on a new question, you can use chrome's built-in gemini nano, or add your own key for anthropic, openai, google, or a local server like ollama.
images and other tabs are sent only when you take or add them yourself.

## shortcuts

you can change any shortcut in `settings`, then `shortcuts`, or at `chrome://extensions/shortcuts`.

| action | default |
| --- | --- |
| cat action (confirm all / reject cookies / show cats) | `alt + c` |
| edit suggestion | `alt + k` |
| select an area | `alt + shift + c` |
| show / hide tabwhisker | `alt + shift + w` |
| capture this tab | `alt + shift + s` |
| accept suggestion | `tab` |
| clear suggestions | `esc` |
| undo fill | `alt + shift + z` |

## dev

```sh
npm run typecheck
npm test
npm run build
npm run zip
```

## license

mit

if tabwhisker saves you some time, a star on github helps me a lot.
