# privacy

this page explains what tabwhisker does with your data, in plain words.

## before anything starts

when you install tabwhisker, it does nothing. it does not read pages, show the cat, look for cookie banners, fill fields, or save data.
a card inside the window explains how it works first. things start only after you click `i agree, start`.

## what the cat checks on each page

after consent, on allowed sites (and when `the cat shows up by itself` is on), the cat looks at each page on your computer for form fields it might fill and for a cookie banner with a clear reject button. it saves nothing about what it sees and sends nothing. if you turn that setting off, it only looks when you press `alt + c`.

## what is saved, where, and for how long

everything is saved only inside your browser. tabwhisker never uses chrome sync and has no server.

in your browser's local storage (`chrome.storage.local`):
- your consent choice (the version number and the date you clicked yes)
- the form answers you chose to keep, plus the domain where you saved them and which answer you picked per site
- sites where you clicked `don't ask here again`
- your settings (interface language, reply language, theme, color, shortcuts, blocked domains, window position and size, the ai provider and model you chose, any custom server url, autofill mode, effort setting, optional notes for the ai, and a local migration flag)
- any optional api key you typed in settings
- a local build number kept in the panel's browser storage (`localStorage`) so the window knows when the extension updated

these stay in your browser until you delete them, click `erase everything`, or remove the extension.

in your browser's temporary session storage (`chrome.storage.session`):
- the open chat messages for the current tab
- screenshots or files you attached to that tab's chat
- answers waiting for you to say yes in the remember bubble
- values that were just filled on that tab, so they can be hidden from ai text requests
- which tabs have the window open, panel authorization codes, queued shortcuts/quotes, and the last fill status/context

clearing the chat clears the open chat messages and last fill context, but does not clear the answers waiting in the remember bubble or the filled values (so redaction keeps working). closing the tab, closing chrome, withdrawing consent, or clicking `erase everything` clears all session data.

## how to see and erase it

open the tabwhisker window:
- in the `memory` tab, you can search, edit, or delete each saved answer, allow ignored sites again, or click `erase all` to clear saved answers and ignored sites.
- the rest is in `settings`: you can clear `notes for the ai` or remove an api key under `ai, if you want it`.
- under `your data` in `settings`, click `withdraw my consent` to turn tabwhisker off right away (it also offers `erase everything`), or click `erase everything` to delete all saved answers, ignored sites, notes, api keys, settings, and chats in both local and session storage. the consent card comes back.

## what goes to an ai provider, and only when

the ai is optional. the cat and your saved form answers never call an ai.

nothing is sent to an ai unless you send a message in chat or click `fill the rest with ai`.

if you pick chrome's built-in gemini nano, it runs on your own computer.

if you pick anthropic, openai, google, or a custom server url, your browser sends the request directly to that provider using your api key. that request includes:
- the question you typed and the earlier messages of the current chat
- your optional `notes for the ai` (when form fields are included)
- the page you are on: its address, its title, its visible text, and the unmatched form fields
- the text of any area you selected yourself (with saved emails, phone numbers, addresses, and long answers removed)

images (tab captures, selected areas, or uploaded images), uploaded text files, and other open tabs (`@tab`) are sent only when you take or add them yourself. tabwhisker never takes an automatic screenshot.

your saved list of answers is never sent. fields that already match your saved answers are removed before calling the ai. saved emails, phone numbers (including international formats), street addresses, and long answers are stripped from page text, addresses, titles, selected-area text, and attached `@tab` tabs before sending. a short word like a city, a country, a name, a company, or a job title can still be in the text of the page itself. what you type yourself in chat is sent as you typed it.

## what we try never to read

tabwhisker does its best to recognise and never read, save, or fill:
- password fields
- payment card fields, and any form or tab that contains a payment card field
- one-time codes, bank/tax/identity numbers (such as iban, french rib, french social security number, us ssn), and values that look like card numbers or api tokens
- hidden, transparent, or covered fields
- chrome internal pages and the chrome web store
- blocked sites: banking, crypto, checkout and payments, login and single sign-on, password managers, government and health portals, cloud admin consoles, captchas, adult sites, and weapon sites
- any extra domain you add to `blocked sites` in settings

no filter can catch every unusual label or page layout, so always check what you see in the remember bubble and before sending a form or an ai request.

## no server, no tracking, no ads

tabwhisker has no server. there is no analytics script, no telemetry, no account, and no ad network.

## limited use

tabwhisker's use and transfer of information received from google and chrome apis follows the chrome web store user data policy, including the limited use requirements.

- data is used only to fill your forms and answer page questions when you ask for it inside the extension.
- data is sent only to the ai provider you explicitly chose, and only when you click to send a question or fill remaining fields with ai.
- data is never sold, and never used for ads, credit checks, or lending.
- nobody reads your data. there is no tabwhisker server or team with access to it.

## contact

tilouc@keemail.me
