# privacy

this page explains what tabwhisker does with your data, in plain words.

## before anything starts

when you install tabwhisker, it does nothing. it does not read pages, show the cat, fill fields, or save data.
a card inside the window explains how it works first. things start only after you click `i agree, start`.

## what is saved, where, and for how long

everything is saved only inside your browser. tabwhisker never uses chrome sync and has no server.

in your browser's local storage (`chrome.storage.local`):
- your consent choice (the version number and the date you clicked yes)
- the form answers you chose to keep, plus the domain where you saved them and which answer you picked per site
- sites where you clicked `don't ask here again`
- your settings (interface language, reply language, theme, color, shortcuts, blocked domains, window position and size, and optional notes for the ai)
- any optional api key you typed in settings

these stay in your browser until you delete them, click `erase everything`, or remove the extension.

in your browser's temporary session storage (`chrome.storage.session`):
- the open chat messages for the current tab
- screenshots or files you attached to that tab's chat
- answers waiting for you to say yes in the remember bubble
- values that were just filled on that tab, so they can be hidden from ai text requests

this temporary data clears when you close the tab, close chrome, clear the chat, withdraw consent, or click `erase everything`.

## how to see and erase it

open the tabwhisker window and go to `settings`:
- under `memory`, you can search, edit, or delete each saved answer.
- you can allow ignored sites again, or click `erase all` to clear saved answers and ignored sites.
- you can clear `notes for the ai` or remove an api key under `model`.
- click `withdraw my consent` to turn tabwhisker off right away. it also offers `erase everything`.
- click `erase everything` to delete all saved answers, ignored sites, notes, api keys, settings, and chats in both local and session storage. the consent card comes back.

## what goes to an ai provider, and only when

the ai is optional. the cat and your saved form answers never call an ai.

nothing is sent to an ai unless you send a message in chat or click `fill the rest with ai`.

if you pick chrome's built-in gemini nano, it runs on your own computer.

if you pick anthropic, openai, google, or a custom server url, your browser sends the request directly to that provider using your api key. that request includes:
- the question you typed
- your optional `notes for the ai`
- the page you are on: its address, its title, its visible text, and the unmatched form fields

images (tab captures, selected areas, or uploaded images), uploaded text files, and other open tabs (`@tab`) are sent only when you take or add them yourself. tabwhisker never takes an automatic screenshot.

your saved list of answers is never sent. fields that already match your saved answers are removed before calling the ai. saved emails, phone numbers, street addresses, and long answers are stripped from the page text before sending. a short word like a city, a country, a name, a company, or a job title can still be in the text of the page itself.

## what is never read

tabwhisker never reads, saves, or fills:
- password fields
- payment card fields, and any form that contains a payment card field
- one-time codes and values that look like card numbers or api tokens
- hidden, transparent, or covered fields
- chrome internal pages and the chrome web store
- blocked sites: banking, crypto, checkout and payments, login and single sign-on, password managers, government and health portals, cloud admin consoles, captchas, adult sites, and weapon sites
- any extra domain you add to `blocked sites` in settings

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
