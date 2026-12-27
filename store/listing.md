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
1. click in a field
2. the cat comes out
3. press `tab`
4. say yes to what you want to keep

when you open tabwhisker for the first time, it shows a short card explaining what it reads and asks for your agreement before it does anything. you can turn it off or erase everything in settings at any time.

the cat and your saved answers work with no api key and no ai. if you want help with a new question, you can optionally use chrome's built-in gemini nano or plug in your own api key for anthropic, openai, google, or a local server like ollama. nothing is sent unless you ask, and your saved list is never sent to an ai. tabwhisker never takes automatic screenshots.

what it never touches:
- nothing runs before you click `i agree, start`
- password fields, payment card forms, and one-time codes are never read, saved, or filled
- hidden, transparent, or covered trap fields are skipped
- banking, crypto, checkout, login, password managers, government and health portals, cloud consoles, captchas, adult sites, and weapon sites are always blocked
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
- **website content**: yes. after consent, tabwhisker reads form field labels and values on visited pages (excluding blocked sites) to match saved answers. when the user explicitly sends a chat question or clicks `fill the rest with ai`, the page address, title, visible text, and unmatched fields go to the ai provider the user chose. images and other tabs are sent only if the user attaches them.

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

1. the black cat peeking over a form field on a job application page, grey preview text inside the field, ready for `tab`.
2. the bottom-left remember bubble open after typing new answers on an application form, with checkboxes to pick what to save.
3. the first-open consent card (`before we start`) inside the floating window, showing clearly what stays in the browser before anything runs.
4. full-page `fill` highlighting matched fields on a form, with the ready bar and the optional `fill the rest with ai` button visible inside the window.
5. `settings -> memory` showing saved answers with edit, delete, `withdraw my consent`, and `erase everything`.

## support contact

tilouc@keemail.me
