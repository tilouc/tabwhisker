# chrome web store listing

## name

tabwhisker

## short description

never type the same thing twice. a cat remembers your answers and fills your forms. your answers stay in your browser.

character count: 118 (maximum: 132)

## long description

if you apply to internships, jobs, or schools, you keep typing the same details into every form. name, email, phone, city, school, and the same long answers over and over.

tabwhisker is a free, open source chrome extension that remembers what you type and fills it next time. your answers stay inside your browser. there is no server.

how it works:
1. press `alt + c` on a cookie banner that has a clear reject button to knock it down
2. press `alt + c` on a form to see the cats on every field tabwhisker knows
3. press `tab` to confirm one field, `alt + c` to confirm all remaining safe fields, or `alt + k` to put the suggestion in the field and edit it
4. say yes to what you want to keep

it does not work on every site or every cookie banner. you can turn off automatic hints with `the cat shows up by itself` in settings (`alt + c` still checks the page when you press it).

when you open tabwhisker for the first time, it shows a short card explaining what it reads and asks for your agreement before it does anything. you can turn it off or erase everything in settings at any time.

the cat and your saved answers work with no api key and no ai. if you want help with a new question, you can optionally use chrome's built-in gemini nano or plug in your own api key for anthropic, openai, google, or a local server like ollama. nothing is sent unless you ask, and your saved list is never sent to an ai. tabwhisker never takes automatic screenshots.

what we try never to touch:
- nothing runs before you click `i agree, start`
- we do our best to recognise and skip password fields, payment card forms, one-time codes, and bank/tax/identity numbers (iban, french rib, french social security number, us ssn, api tokens)
- hidden, transparent, or covered trap fields are skipped
- banking, crypto, checkout, login, password managers, government and health portals, cloud consoles, captchas, adult sites, and weapon sites are blocked
- you can block any extra domain in settings

## single purpose

tabwhisker remembers form answers locally in your browser to fill matching fields on pages you visit, with an optional user-triggered ai helper for questions about the current page.

## permissions

- `activeTab`: lets tabwhisker work on the current tab and capture a screenshot only when you click capture or select an area.
- `scripting`: adds `content.js` into open web frames (including form iframes) so the cat, suggestion borders, and floating window work without a reload after installing.
- `storage`: keeps your consent choice, saved answers, settings, optional api keys, and temporary per-tab chat state inside your browser (`chrome.storage.local` and `chrome.storage.session`).
- `contextMenus`: adds the right-click options `fill whole page` and `ask tabwhisker about "%s"`.
- access to all sites (`<all_urls>`, `http://*/*`, `https://*/*`): job, school, and internship forms live on thousands of different domains and inside embedded iframes. the cat needs to match form fields on those sites after you give consent, while skipping all built-in and user-blocked sites.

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

1. `screenshot-1.png` ("the cat knows the answer. press tab."): the black cat peeking over the email field on an internship application form, with grey preview text (`lea@example.com`) inside the field, ready for `tab`.
2. `screenshot-2.png` ("nothing is saved without your yes."): the bottom-left remember bubble open (`remember 1 answer?`) after typing a new answer (`current school`), with a checkbox, `save selected`, `ignore`, and `don't ask here again`.
3. `screenshot-3.png` ("it asks before it starts."): the first-open consent card (`before we start`) inside the floating window, explaining what stays in the browser before anything runs.
4. `screenshot-4.png` ("or fill the whole page at once."): full-page `fill` highlighting 5 matched fields with numbered pills and grey preview text, next to the floating window showing `fill 5`, `5 ready · 2 unknown`, and `fill the rest with ai`.
5. `screenshot-5.png` ("see everything it remembers."): the `memory` section in settings with `search memory...`, `+ add`, and saved answers with `edit` and `delete` buttons.

## support contact

tilouc@keemail.me
