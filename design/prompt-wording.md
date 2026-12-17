# prompt wording · make every word match what tabwhisker does

> order: prompt 1 → **this prompt** → prompt 2.
> paste everything below the line into antigravity, from the root of the repo. it uses `design/audit.md` (items 24 to 30).

---

you are fixing the **copy** of tabwhisker, a chrome mv3 extension (react + tailwind, strings in `src/shared/i18n.ts`, 9 languages). read `design/audit.md`, items 24 to 30, first.

## the problem in one paragraph

tabwhisker reads the page, answers, fills forms, and works as a **browser agent** that runs multi-step tasks (clicks, typing, opening sites), asks before risky actions, and hands control back for payments, passwords and captchas. the current copy hides the agent, presents the app as a chatbot ("say hi to tabwhisker"), uses 4 or 5 names for the same action, promises features that have no ui, and no longer shows the explanations that make the agent trustworthy. your job: make every word true, consistent and useful.

## hard rules

1. **copy and copy placement only.** no new features, settings, permissions, storage keys or messages. no behaviour change in `src/background`, `src/llm`, `src/shared` (except `i18n.ts`). you may render an existing string where it is not rendered today.
2. **lowercase** everywhere in the ui (deliberate style). product name always `tabwhisker`. third-party names keep their casing only where a brand requires it in a model id; in labels use lowercase ("google docs", "anthropic").
3. **english first, then the 8 other languages** (fr, es, de, it, pt, ja, ko, zh) with the same meaning and the same tone. no machine-literal translations: in french use "tu", keep it short and natural. every key exists in all 9 tables.
4. **no exclamation marks, no emoji, no "magic", "supercharge", "unleash", "seamless", "effortless"**. no unicode glyphs used as icons ("●", "▶", "↗" in text): icons are components.
5. after the change: `npm run typecheck && npm test && npm run build`, and `node scripts/smoke.mjs` with zero `FAIL` (update its text assertions if they check old copy).

## the voice

- **calm and precise.** say what will happen, in the fewest words. "fill whole page" beats "autofill full page".
- **verbs first** on every button.
- **errors say what happened and what to do next.** "that key didn't work. check it on the anthropic console." not "error: 401".
- **hints are one line**, under 90 characters, no repetition of the label.
- **honest numbers only.** no "0 ms", no "instant" unless it is instant.
- **safety copy is plain and specific**: say which actions need approval, never "may", "might", "some".

## the vocabulary (final, use nowhere else)

| concept | word | never use |
| --- | --- | --- |
| take a screenshot of the tab | `capture` | screenshot tab, shot, capture tab screenshot |
| drag around an area | `select` | circle, circle to select, select area, crop |
| autofill | `fill` (actions), `autofill` (settings group name only) | apply (except the suggestion bar count), autofill visible area |
| fields on screen now | `this screen` | view, visible area, screen only, what is on screen |
| every field, scroll included | `whole page` | full page, entire visible page |
| send a message | `ask` | send, run |
| the browser agent | `agent` | browser agent (except once in settings), assistant, bot |
| ask before acting / act alone | `ask before acting` / `act without asking` | ask first, run automatically |
| accent color | `theme color` | accent, custom accent color |

## the one-line promise

use exactly this in `public/manifest.json` (`description`, max 132 chars), `package.json` (`description`) and as the first line of `README.md`:

> reads the page you're on, answers, fills forms, and handles multi-step tasks for you. asks before anything risky.

## string rewrites (english)

apply these to the `EN` table in `src/shared/i18n.ts`, then translate. keys not listed: rewrite them yourself following the voice and vocabulary above.

| key | new english |
| --- | --- |
| `agent.emptyTitle` | what do you need? |
| `agent.emptyBody` | ask about this page, fill it, or give tabwhisker a task. |
| `agent.placeholder` | ask, or give it a task… |
| `agent.placeholderSteer` | reply… |
| `solve.placeholderListening` | listening… |
| `agent.running` | working… |
| `agent.turnProgress` | step {turn} of {max} |
| `agent.awaitingUser` | waiting for you |
| `agent.run` | ask |
| `agent.queue` | queue |
| `agent.sendNow` | send now |
| `agent.steeringHint` | enter to queue · alt+enter to send now |
| `agent.confirmTitle` | okay to do this? |
| `agent.approve` | go ahead |
| `agent.decline` | not this one |
| `agent.allowSite` | always allow on {site} |
| `agent.crossSiteNotice` | this sends data to {host} |
| `agent.handoverTitle` | your turn |
| `agent.handoverHint` | tabwhisker never handles payments, passwords, access grants or captchas for you. |
| `agent.handoverDone` | done, continue |
| `agent.questionTitle` | quick question |
| `agent.questionPlaceholder` | your answer… |
| `agent.clear` | clear conversation |
| `agent.stop` | stop |
| `agent.startFailed` | couldn't start. try again. |
| `agent.steerFailed` | couldn't send that. try again. |
| `agent.autoNotice` | in this mode the agent submits forms and saves files without asking. payments, passwords, access grants and captchas always wait for you. |
| `agent.autoNoticeDismiss` | got it |
| `solve.screenshot` | capture |
| `solve.screenshotTitle` | capture this tab ({key}) |
| `solve.circle` | select |
| `solve.cancelCircle` | cancel selection |
| `solve.circleTitle` | drag around part of the page to ask about it ({key}) |
| `solve.autofill` | fill |
| `solve.scopePageTitle` | fill every field on the page, including below the fold ({key}) |
| `solve.scopeViewTitle` | fill the fields on this screen ({key}) |
| `solve.upload` | add file |
| `solve.uploadTitle` | add an image or text file |
| `solve.webSearch` | search the web |
| `solve.webSearchTitle` | search the web before answering |
| `solve.deepThinking` | think longer |
| `solve.deepThinkingTitle` | slower, more careful answers |
| `solve.tools` | more |
| `solve.skeletonSolve` | reading the page… |
| `solve.skeletonAutofillPage` | reading every field… |
| `solve.skeletonAutofillView` | reading this screen… |
| `solve.copy` | copy |
| `solve.copied` | copied |
| `solve.shotsDefault` | captures |
| `solve.shotsFollowUp` | captures for your reply |
| `solve.uploadTooLarge` | that file is too large. |
| `solve.uploadUnsupported` | only images and text files work here. |
| `shots.limit` | up to {max} captures. remove one first. |
| `shots.noReply` | couldn't capture this tab. |
| `tabs.pickerTitle` | add another open tab (@tab) |
| `tabs.header` | pick a tab |
| `bar.apply` | fill {count} |
| `bar.applyTitle` | fill every suggested field |
| `bar.dismiss` | dismiss |
| `bar.undo` | undo |
| `header.noKeyPrefix` | connect a model to start. |
| `header.addKeyLink` | add a key |
| `header.protectedFallback` | tabwhisker doesn't read this kind of page. |
| `header.hide` | hide ({shortcut}) |
| `header.blockedTitle` | open tabwhisker from its own window |
| `header.blockedBody` | it can't run inside another page. |
| `header.micTitle` | let tabwhisker hear you |
| `header.micPrompt` | allow the mic once to talk to tabwhisker. |
| `header.micGranted` | mic ready. you can close this tab. |
| `settings.provider` | model provider |
| `settings.model` | model |
| `settings.modelChromeHint` | runs on your device with gemini nano. free, private, no key. |
| `settings.apiKeyHint` | stays in this browser. sent only to the provider you pick. |
| `settings.verifySave` | check & save |
| `settings.verifyKey` | check key |
| `settings.checkAvailability` | check gemini nano |
| `settings.keyLooksWrong` | this doesn't look like a {provider} key. |
| `settings.effort` | thinking depth |
| `settings.effortHint` | deeper is slower and costs more. |
| `settings.agentMode` | before acting |
| `agent.mode.ask` | ask before acting |
| `agent.mode.auto` | act without asking |
| `settings.agentModeHint.ask` | asks before submitting forms, deleting things or saving files. |
| `settings.agentModeHint.auto` | submits forms and saves files on its own. payments, passwords and captchas still ask. |
| `settings.agentBorder` | colored border while working |
| `settings.agentBorderHint` | outlines the tab while the agent is working. |
| `settings.agentHighlight` | show what the agent touches |
| `settings.agentHighlightHint` | briefly outlines each button or field the agent clicks or edits. |
| `settings.agentBlockPrivateIps` | block local network addresses |
| `settings.agentBlockPrivateIpsHint` | keeps the agent off localhost and your local network unless you allow a site below. |
| `settings.agentMaxTurns` | max steps per task |
| `settings.agentMaxTurnsHint` | stops and sums up after this many steps. |
| `settings.agentMaxTurnsUnlimitedHint` | runs until the task is done or you press stop. |
| `settings.agentInstructions` | instructions for every task |
| `settings.agentInstructionsPlaceholder` | e.g. keep answers short |
| `settings.agentSiteRules` | site permissions |
| `settings.agentSiteRulesHint` | always allow, always ask, or block the agent on a site. |
| `settings.siteRule.ask` | always ask |
| `settings.autofillMode` | autofill |
| `settings.modeHint.suggest` | outlines the fields it can fill. press tab or click fill. |
| `settings.modeHint.off` | never reads or fills page fields. |
| `settings.defaultScope` | default fill area |
| `settings.scope.page` | whole page |
| `settings.scope.viewport` | this screen |
| `settings.scopeHint.page` | every field on the page, including below the fold. |
| `settings.scopeHint.viewport` | only the fields you can see right now. |
| `settings.tabToAccept` | press tab to fill |
| `settings.tabToAcceptHint` | tab fills the next field, esc clears suggestions. |
| `settings.statusAlerts` | show status on the page |
| `settings.statusAlertsHint` | small status popup in the corner while filling. |
| `settings.borderOpacity` | field outline opacity |
| `settings.borderOpacityHint` | 0% hides outlines. tab still fills. |
| `settings.siteCacheHint` | remembers forms you fill often and replays them from this browser. |
| `settings.profileHint` | used to fill forms. lines like name:, email:, phone:. never passwords or card numbers. |
| `settings.cdpLabel` | debugger input for strict editors |
| `settings.cdpHint` | only for editors like google docs that ignore normal typing. |
| `settings.blockedSites` | blocked sites |
| `settings.blockedSitesHint` | always blocked: banking, crypto, checkout, login, password managers, gov and health, cloud consoles, captchas, adult and weapon sites. |
| `settings.replyLanguage` | reply language |
| `settings.replyLanguageHint` | auto answers in the page's language. |
| `settings.accentColor` | theme color |
| `settings.customAccent` | custom theme color |
| `settings.commands` | keyboard shortcuts |
| `settings.commandsHint` | click a shortcut, then press the new keys. backspace clears it. |
| `settings.privacyFooter` | tabwhisker has no server. keys, chats and profiles stay in this browser and go only to the model provider you pick. password and payment fields are never read or filled. |
| `shortcut.autofillPage.label` | fill whole page |
| `shortcut.autofillPage.hint` | every field on the page, including below the fold. |
| `shortcut.autofill.label` | fill this screen |
| `shortcut.autofill.hint` | only the fields you can see. |
| `shortcut.circleSelect.label` | select an area |
| `shortcut.circleSelect.hint` | drag around part of the page to ask about it. |
| `shortcut.toggleWindow.label` | show / hide tabwhisker |
| `shortcut.capture.label` | capture this tab |
| `shortcut.capture.hint` | adds a capture of the tab to your next message. |
| `shortcut.acceptSuggestion.label` | accept suggestion |
| `shortcut.dismissSuggestion.label` | clear suggestions |
| `shortcut.undoAutofill.label` | undo fill |
| `voice.noSpeech` | didn't catch that. try again. |
| `voice.micNeeded` | allow the mic once to use voice. |

check every placeholder like `{count}`, `{key}`, `{provider}` is kept, and do not add placeholders a key did not have (the code would not fill them).

also rewrite the 4 command descriptions in `public/manifest.json` (`commands.*.description`, shown in `chrome://extensions/shortcuts`) with the same vocabulary: "show / hide tabwhisker", "capture this tab", "fill this screen", "fill whole page".

## where copy must appear (render existing strings)

1. **empty state** (`src/app/tabs/agent.tsx`, `Empty`): `agent.emptyTitle` + `agent.emptyBody`, then the 3 suggestion rows from prompt 1 labelled "capture & ask", "fill this form", "select an area", each with its shortcut.
2. **settings → agent**: show the hint of the selected "before acting" option, always. the first time the user picks "act without asking", show `agent.autoNotice` inline with the `agent.autoNoticeDismiss` button (component state + existing session storage; no new setting).
3. **every settings control with a `*Hint` key**: pass it to the `hint` prop of `Field` / `FieldGroup` (`src/app/components/bits.tsx`).
4. **settings → general**: `settings.privacyFooter` at the bottom, small and subtle.
5. **no-key banner** (`src/app/app.tsx`): neutral info note, not red: `header.noKeyPrefix` + an "add a key" button.
6. **the thread**: the text shown as the user's own message when they trigger an action (today hard-coded english in `agent.tsx` ~l.542-547, ~l.704-706, ~l.872-873, ~l.1366) must come from i18n: "fill whole page", "fill this screen", "read this page", "look at this capture", "autofill: {summary}" → "filled: {summary}".
7. **every aria-label and sr-only text** in `src/app` goes through i18n with the same vocabulary.
8. **context menu** (`src/background/index.ts` ~l.1267-1277): move the 3 titles to chrome `_locales/<lang>/messages.json` with `default_locale: "en"` in `public/manifest.json`: "ask tabwhisker about \"%s\"", "fill whole page", "fill this screen". keep the menu ids. translate in the 9 languages (chrome locale codes: en, fr, es, de, it, pt_BR or pt_PT, ja, ko, zh_CN). update `tests/manifest.test.ts` if it checks manifest keys.

## features that run but are invisible

profiles (read by the agent, `agent-runner.ts` ~l.917) and the site cache (on by default) have no ui. restore their settings ui in settings → autofill using the existing fields (`profiles`, `siteCacheEnabled`) and strings (`settings.profile*`, `settings.newProfile`, `settings.delete`, `settings.siteCache*`, `settings.clear`, `settings.cacheCleared`), with `clearSiteCache()` from `src/shared/site-cache.ts` for the clear button if it can run from the panel. if this needs more than ui work, stop and tell me instead of building it.

## the readme

rewrite `README.md` so it is true today:

1. the one-line promise.
2. **what it does**, in this order: agent (multi-step tasks, "ask before acting" / "act without asking", what always waits for you, max steps), answers (capture, select, @tab, files, voice, web search), fill (whole page / this screen, tab to accept, undo), privacy (no server, keys stay local, blocked site categories), languages.
3. remove: the "solve" / "chat" tabs, `suggest / auto / off`, "rewrite the focused field", extract, debug, "quizzes".
4. shortcut table copied from `DEFAULT_SHORTCUTS` in `src/shared/shortcuts.ts`, using the new labels. `alt+shift+a` and `alt+shift+x` do not exist: remove them.
5. setup and dev sections unchanged.

## clean up

delete every i18n key no longer referenced in `src/` (careful with dynamic keys: `` `shortcut.${id}.label` ``, `` `shortcut.${id}.hint` ``, `` `blockedCat.${…}` ``, `settings.mode.*`). keep the 9 tables identical in keys. add (or keep) a test that fails if a language is missing a key english has.

## done means

- `grep -rniE "say hi|ready when you are|run automatically|ask first|visible area|full page|screen only|0 ms|glowing|orange" src/shared/i18n.ts README.md public/manifest.json` returns nothing.
- `grep -rnE "aria-label=\"[a-z]|>[a-z][a-z ]{3,}<" src/app` returns no hard-coded english.
- typecheck, tests, build and smoke pass.
- final report: a before → after table of the 20 most visible strings, and the list of keys you deleted.
