# tabwhisker

never type the same thing twice: a black cat remembers your form answers in your browser and fills them when you press `tab`.

![tabwhisker demo](store/demo.gif)

## how it works

1. click in a field
2. the cat comes out
3. press `tab`
4. say yes to what you want to keep

nothing runs until you click `i agree, start` on the first open.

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

you can change any shortcut in `settings -> keyboard shortcuts` or at `chrome://extensions/shortcuts`.

| action | default |
| --- | --- |
| fill whole page | `alt+shift+f` |
| select an area | `alt+shift+c` |
| show / hide tabwhisker | `alt+shift+w` |
| capture this tab | `alt+shift+s` |
| accept suggestion | `tab` |
| clear suggestions | `esc` |
| undo fill | `alt+shift+z` |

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
