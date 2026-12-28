# chrome web store listing

## name

tabwhisker

## short description

one key for the boring part of websites: a cat fills your forms and rejects cookie banners. your answers stay in your browser.

character count: 126 (maximum: 132)

## long description

websites keep asking you the same things. your name, your email, your phone, your school, and on almost every one of them: do you accept the cookies?

tabwhisker is a free, open source chrome extension that answers these repeated questions with one key. a black cat looks at the page, shows you what it can do, and waits for alt + c.

- on a form, a cat comes out on every field it knows, with your answer in grey. press alt + c again to confirm them all, tab to confirm one, or alt + k to change it.
- on a cookie banner, the cat clicks the site's own reject button and knocks the banner down.
- when you type something new, it asks if it should remember it. it saves nothing without your yes.

it never sends a form for you, and it never clicks accept. it does not work on every site or every banner: if a banner has no clear reject button, the cat stays away. you can turn off the cat shows up by itself in settings, and alt + c still works.

when you open tabwhisker for the first time, it shows a short card explaining what it reads and asks for your agreement before it does anything. you can turn it off or erase everything in settings at any time.

the cat and your saved answers work with no api key and no ai. if you want help with a new question, you can optionally use chrome's built-in gemini nano or plug in your own api key for anthropic, openai, google, or a local server like ollama. nothing is sent unless you ask, and your saved list is never sent to an ai. tabwhisker never takes automatic screenshots.

what we try never to touch:
- nothing runs before you click i agree, start
- we do our best to recognise and skip password fields, payment card forms, one-time codes, and bank/tax/identity numbers (iban, french rib, french social security number, us ssn, api tokens)
- hidden, transparent, or covered trap fields are skipped
- banking, crypto, checkout, login, password managers, government and health portals, cloud consoles, captchas, adult sites, and weapon sites are blocked
- you can block any extra domain in settings

## single purpose

tabwhisker answers the questions that websites ask again and again, with one key: form fields, with the answers the user chose to save in the browser, and the cookie question, with the site's own reject button. the optional ai helper answers questions about the current page, only when the user asks.

## permissions

- `activeTab`: lets tabwhisker work on the current tab and capture a screenshot only when you click capture or select an area.
- `scripting`: adds `content.js` into open web frames (including form iframes) so the cat, the suggestions, and the floating window work without a reload after installing.
- `storage`: keeps your consent choice, saved answers, settings, optional api keys, and temporary per-tab chat state inside your browser (`chrome.storage.local` and `chrome.storage.session`).
- `contextMenus`: adds the right-click options `fill whole page` and `ask tabwhisker about "%s"`.
- access to all sites (`<all_urls>`, `http://*/*`, `https://*/*`): forms and cookie banners are on thousands of different domains, and many forms are inside embedded iframes. after the user agrees, the cat needs to see the fields and the banner on the page to propose something. built-in and user-blocked sites are skipped.

## privacy practices answers

local storage counts as handling user data under chrome web store rules, and the optional ai feature can send page content to the provider the user chooses. so do not select "does not collect or use any data".

data categories to declare:
- **personally identifiable information**: yes. the user can type details like their name, email, phone, or city and choose to save them locally in `chrome.storage.local`. saved answers are never sent to an ai or to any tabwhisker server.
- **authentication information**: yes. an optional api key is stored locally in the browser (`chrome.storage.local`) and sent only to the ai provider the user chose. no password or login of a website is ever read or saved.
- **website content**: yes. after consent, tabwhisker looks locally at visited pages (excluding blocked sites) for form field labels and values to match saved answers and for cookie banners with a clear reject button; it saves nothing about those checks and sends nothing. when the user explicitly sends a chat question or clicks `fill the rest with ai`, the earlier chat messages, page address, title, visible text, unmatched fields, and any selected-area text go to the ai provider the user chose (with saved emails, phone numbers, addresses, and long answers removed from page-derived text). images and other tabs are sent only if the user attaches them.

data categories not handled:
- health information
- financial and payment information
- personal communications (email webapps are blocked from the cat and remember bubble)
- location
- web history tracking
- user activity telemetry

certifications (check all three):
- i do not sell or transfer user data to third parties, outside of the approved use cases
- i do not use or transfer user data for purposes unrelated to my item's single purpose
- i do not use or transfer user data to determine creditworthiness or for lending purposes

privacy policy url:
`https://github.com/tilouc/tabwhisker/blob/main/PRIVACY.md`

## screenshots (1280x800)

1. `screenshot-1.png` ("one key fills the whole form."): an internship application with a black cat and a grey answer on each of the six fields, and the line `tab` confirm, `alt + c` confirm all, `alt + k` edit.
2. `screenshot-2.png` ("the same key rejects the cookies."): the big cat after its paw hit the cookie banner, which tips and falls out of the page.
3. `screenshot-3.png` ("nothing is saved without your yes."): the remember bubble (`remember 1 answer?`) after typing a new answer, with a checkbox, `save selected`, `ignore`, and `don't ask here again`.
4. `screenshot-4.png` ("it asks before it starts."): the first-open card (`before we start`), before anything runs.
5. `screenshot-5.png` ("see everything it remembers."): the `memory` section in settings with `search memory...`, `+ add`, `edit` and `delete`.

## support contact

tilouc@keemail.me
