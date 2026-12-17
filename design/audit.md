# audit ui/ux de tabwhisker

date : 17 décembre 2026 · version auditée : manifest 0.1.6 (commit b89458c « v2 »)

## comment j'ai fait

- j'ai lu tout le code de l'interface : `src/app` (shell, onglet agent, réglages, composants) et les calques posés sur la page dans `src/content` (fenêtre flottante, bordure de l'agent, suggestions d'autofill, sélection en cercle).
- j'ai buildé l'extension et je l'ai fait tourner dans un vrai chrome avec ton harness (`scripts/harness/shim.js`). j'ai pris 13 captures : état vide, outils ouverts, capture d'écran en attente, les 4 sections des réglages, les raccourcis, le cas « pas de clé api », une conversation en sombre et en clair.
- j'ai vérifié les contrastes avec la formule wcag de ton propre `accent.ts`.
- `npm run typecheck` passe. `npm test` passe (347 tests sur 17 fichiers). `npm run build` passe.

## le verdict en une phrase

la base technique est solide, mais l'interface a trois problèmes qui la font passer pour un side project au lieu d'un produit : des **bugs visibles** (couleurs qui n'existent pas, code invisible en mode clair), une **identité de couleur qui part dans tous les sens** (teal + magenta + fond teinté violet + bleu/ambre/orange/vert codés en dur), et un **produit dont les vraies fonctions sont cachées** derrière un bouton « + ».

## ce qui est déjà bien (à garder)

- **tokens de couleur en variables css** (`index.css` l.6-99). tout passe par `--tw-*`, donc on peut corriger le thème à un seul endroit.
- **polices choisies** : bricolage grotesque (titres), host grotesk (texte), spline sans mono (code). ce n'est pas inter/roboto.
- **accessibilité de base sérieuse** : onglets avec `role="tab"` + flèches clavier (`app.tsx` l.567-581), `aria-pressed`, `aria-live` sur les notes, `prefers-reduced-motion` respecté pour les animations css.
- **sécurité** : fenêtre dans un shadow root fermé, panneau vérifié par nonce, csp stricte.
- **le minuscule partout** : c'est un choix de style (dans `SPEC.md`), ça donne une voix. à garder.

---

## p0 · bugs visibles (à corriger en premier)

### 1. les couleurs « danger » n'existent pas
`bg-danger`, `bg-danger-soft`, `border-danger`, `text-danger-foreground` sont utilisés, mais le thème ne définit que `destructive` (`index.css` l.93-95). tailwind ne génère donc rien.
- `agent.tsx` l.1301 : le bouton **stop** pendant que l'agent tourne n'a pas son rouge.
- `agent.tsx` l.1801 et 1822 : le **micro en enregistrement** n'a ni fond rouge ni point rouge.
- `agent-widgets.tsx` l.51 et 226 : l'alerte « cross-site » et le badge « failed » sont sans couleur.

résultat : les deux moments où l'utilisateur doit comprendre « attention » (stop, enregistrement) n'ont pas de signal visuel.

### 2. le code est invisible en mode clair
`markdown.tsx` l.6 importe `highlight.js/styles/github-dark.css` dans tous les cas. en mode clair, le texte du code est `#c9d1d9` sur un fond presque blanc : **contraste 1.22:1** (le minimum lisible est 4.5:1). sur la capture, `hours = 180 / 72` disparaît.

### 3. le bouton « réflexion profonde » ment
`agent.tsx` l.231-232 : l'ampoule s'allume dès que `effort` vaut `high` (c'est la valeur par défaut, `settings.ts` l.149). mais `supportsEffort()` ne renvoie `true` que pour anthropic (`models.ts` l.149-151). avec chrome ai (le fournisseur par défaut), l'ampoule est allumée en magenta et **ne fait rien**. en plus, l'éteindre puis la rallumer écrase un réglage `xhigh` ou `max` par `high`.

### 4. le script de captures est cassé
`node scripts/smoke.mjs` échoue : il cherche 3 onglets (il n'y en a plus que 2), un fournisseur anthropic par défaut (c'est chrome ai), puis plante sur `[data-autofill-mode="auto"]` qui n'existe plus. donc aujourd'hui, rien ne vérifie l'interface de bout en bout.

### 5. le readme décrit une autre interface
le readme parle de sections **solve** et **chat** séparées. l'interface n'a plus qu'un onglet agent et un onglet réglages. quelqu'un qui arrive depuis github sera perdu dès la première minute.

---

## p1 · identité visuelle (c'est ce qui fait « slop »)

### 6. le fond n'est plus noir, il est lie-de-vin
`accent.ts` l.177-194 mélange l'accent dans **toutes** les surfaces : 5,5 % dans le canvas, 8 % dans la surface, jusqu'à 24 % dans les bordures. avec le magenta par défaut, la surface devient `#20121d` (un violet-bordeaux) au lieu du « near-black zinc » que demande ton `SPEC.md`. en mode clair, tout devient rose pâle. la fenêtre a en plus une bordure magenta à 52 % et une ombre magenta (`accent.ts` l.192-193, `inject.ts` l.538-540).

pourquoi c'est grave : un produit sérieux a **des neutres neutres** et **un seul accent, utilisé rarement**. là, l'accent est partout, donc il ne sert plus à rien.

### 7. trop de teintes qui se battent
- teal fixe pour le header (`#024552`) **et** magenta pour l'accent **et** fond teinté magenta.
- bleu tailwind codé en dur pour « agent en cours » et la file d'attente (`agent.tsx` l.1273, `agent-widgets.tsx` l.99-105, 257).
- ambre codé en dur pour « confirmation » (`agent-widgets.tsx` l.30-36, `agent.tsx` l.1289).
- rouge codé en dur pour « site bloqué » (`app.tsx` l.609).
- orange pour le surlignage des actions de l'agent sur la page (`page-border.ts` l.133-135).
- vert `#22c55e` et rouge `#ef4444` codés en dur dans l'overlay d'autofill (`overlay.ts` l.118-232), qui reste sombre (`#141419`) même en mode clair.
- le preset « violet » est `#8b5cf6`, exactement le violet-500 de tailwind, la couleur la plus associée aux interfaces générées par ia (`accent.ts` l.130).

au total : 26 utilisations de palettes tailwind brutes dans `src/app`, et une soixantaine de couleurs hex dans `src/content`.

### 8. la barre d'onglets ressemble à un bug
deux onglets icônes seulement, chacun prend la moitié de la largeur (`app.tsx` l.688-763). l'onglet actif est sombre, l'inactif est teal : on voit un bloc à moitié teal, à moitié bordeaux, avec une ligne magenta au-dessus. l'icône de l'onglet agent est le robot générique de lucide, qui ne dit rien sur le produit.

### 9. trois styles de surface mélangés
- **skeuomorphe** : « milled pocket-instrument bevel », « sculpted physical keycap », « recessed command dock », « precision hardware fader » (`index.css` l.309-457), avec des ombres internes partout.
- **plat** : les bulles de messages et les cartes.
- **décoratif** : une grille de points sur le fond de l'agent **et** des réglages (`index.css` l.362-378), un dégradé sur la poignée de redimensionnement (l.298-307), un « shimmer » sur le chargement (l.502-534).

il faut en choisir un seul.

### 10. pas de système typographique
11 tailles de texte différentes dans `src/app` : 9, 9.5, 10, 10.5, 11, 11.5, 12, 12.5, 13, 15, 16 px. du texte à **9 px** (flèches des `<details>`, badge du sélecteur d'onglets, badge « failed »), illisible. la police « display » est appliquée sur des boutons de 11 px où on ne voit pas sa personnalité. et quatre badges passent en majuscules avec la classe `uppercase` (`agent-widgets.tsx` l.36, 105, 226 ; `agent-section.tsx` l.265), alors que ton `SPEC.md` impose le minuscule partout.

### 11. pas de système d'arrondis
`rounded` (21 fois), `rounded-md` (16), `rounded-lg` (22), `rounded-xl` (11), `rounded-full` (8), plus `rounded-[5px]`, `[6px]`, `[9px]`, `[10px]`, et la fenêtre à 14 px. neuf valeurs pour une fenêtre de 460 px de large.

### 12. les commentaires du code font « écrit par une ia »
`index.css` l.101-104 : « three-voice self-hosted foundry system… sculpted french ink-traps… notched dark-instrument telemetry ». l.380 : « machined 2x3 titlebar grab dots ». c'est open source : les gens qui ouvrent le repo vont le voir tout de suite. un commentaire doit dire **pourquoi**, pas faire de la poésie.

---

## p1 · ux (comment on utilise le produit)

### 13. les fonctions principales sont cachées
la capture d'écran, la sélection en cercle, l'autofill, l'ajout d'onglet, la recherche web, l'upload et la réflexion profonde sont **toutes** derrière un petit bouton « + » (`agent.tsx` l.1520-1751 et l.1774-1788). quand on ouvre le tray, on voit 7 carrés identiques sans texte. un nouvel utilisateur ne sait pas que le produit sait remplir des formulaires.

### 14. l'état vide n'explique rien
« ready when you are. » sous le logo (`agent.tsx` l.1343). l'ancienne version (captures du 9 décembre) montrait au moins les raccourcis. il faut montrer les 2 ou 3 choses à faire tout de suite, avec leur raccourci.

### 15. le slider d'opacité occupe la meilleure place
le titre de la fenêtre contient en permanence « 100% » + un slider (`app.tsx` l.627-644). c'est un réglage qu'on touche une fois. il prend la place de ce qui compte (le nom du produit, le statut, le site actuel).

### 16. les raccourcis sont enterrés
le produit est pensé pour le clavier (alt+shift+g, tab pour accepter), mais les raccourcis sont dans réglages → général → un `<details>` fermé (`general-section.tsx` l.126-140).

### 17. les réglages font semblant d'être des onglets
`settings.tsx` l.166-192 : `role="tablist"` mais pas de `role="tabpanel"`, pas de flèches clavier, `aria-label` en anglais codé en dur. les niveaux d'effort affichent la valeur brute (`low`, `xhigh`, `max`) au lieu d'un texte traduit (l.409).

### 18. la traduction est incomplète
l'interface existe en 9 langues, mais plusieurs textes restent en anglais :
- `agent.tsx` l.542-547, 704-706, 872-873 : « autofill full page », « solve page », « look at this screenshot » apparaissent comme messages de l'utilisateur dans le fil.
- `agent.tsx` l.1366 : « autofill: … ».
- `settings.tsx` l.134 : `` `${outcome.message} saved.` `` (phrase construite à la main).
- textes pour lecteurs d'écran : « api key required » (`app.tsx` l.757), « key saved » (`settings.tsx` l.223), « remove … » (`agent.tsx` l.1497), « copy this code » (`markdown.tsx` l.63), « screenshot preview », « close preview », « close tab picker ».
- l'écran « frame bloquée » est toujours en anglais (`app.tsx` l.321-322).

### 19. le bouton d'envoi et les icônes sont petits
envoyer, micro et « envoyer maintenant » font 26 px de haut (`agent.tsx` l.1799-1860), les icônes du tray 28 px. ça passe le minimum (24 px) mais l'action principale devrait faire 32 px.

### 20. le message « pas de clé » est en rouge
« need a key first. add one » est une `Note tone="bad"` (`app.tsx` l.788-801), donc une alerte rouge avec `role="alert"`. ce n'est pas une erreur, c'est une étape de configuration. le rouge fait peur pour rien.

---

## p2 · motion (les animations)

### 21. les tics d'animation « ia »
- `transition-all` dans 10 endroits (`bits.tsx` l.24, `app.tsx` l.711, `settings.tsx` l.157 et 182, `shots.tsx`, `markdown.tsx` l.58…). ça anime aussi la largeur, le padding, la couleur de bordure en même temps : ça fait mou.
- zoom au survol sur des choses qui ne sont pas des boutons : le logo de l'état vide (`bits.tsx` l.136, `hover:scale-[1.03]`), les miniatures (`shots.tsx` l.100), les pastilles de couleur (`general-section.tsx` l.103, `agent-section.tsx` l.100, `hover:scale-110`).
- `animate-pulse` sur le squelette de chargement (`app.tsx` l.767) et sur le point du micro (`agent.tsx` l.1822).
- bordure qui « respire » en boucle autour de toute la page quand l'agent travaille (`page-border.ts` l.56-66). c'est le seul élément qui bouge sans arrêt, et il est à l'extérieur de la fenêtre.

### 22. ce qui devrait bouger ne bouge pas
- la fenêtre apparaît d'un coup (`display: none` → `block`, `inject.ts` l.542-543). pas d'entrée, pas de sortie.
- le tray d'outils s'ouvre et se ferme d'un coup.
- les messages arrivent sans transition.
- le bouton envoyer ne réagit pas visuellement à l'envoi.

### 23. petits détails
- la croix de fermeture est le caractère `×` (`app.tsx` l.684, `agent.tsx` l.1503) alors que les autres icônes sont des svg.
- 40+ svg copiés-collés à la main, avec des épaisseurs de trait différentes (1.9, 2, 2.2) et des tailles différentes (13, 14, 18).
- une règle css dupliquée dans `inject.ts` l.549-554.

---

## p2 · contrastes mesurés

| texte | fond | contraste | minimum | statut |
| --- | --- | --- | --- | --- |
| code (`#c9d1d9`) en clair | canvas clair | 1.22:1 | 4.5:1 | échoue |
| blanc sur bouton magenta | `#dd2f7f` | 4.39:1 | 4.5:1 | échoue de peu |
| texte `subtle` en clair | canvas clair | 4.22:1 | 4.5:1 | échoue de peu |
| texte `subtle` en sombre | surface | 5.26:1 | 4.5:1 | ok |
| texte `muted` en sombre | surface | 7.06:1 | 4.5:1 | ok |

---

## wording : est-ce que les mots correspondent au produit ?

réponse courte : **non**. les textes décrivent trois produits différents, et aucun n'est celui que tu as vraiment construit.

### ce que tabwhisker fait vraiment (d'après le code)

1. il **lit la page** (capture d'écran, zone sélectionnée, autres onglets, fichiers) et **répond**.
2. il **remplit les formulaires** de la page (suggestions validées avec `tab`, annulables).
3. c'est un **agent** : il enchaîne jusqu'à 25 étapes (par défaut) dans le navigateur, il clique, il écrit, il ouvre des sites, il demande avant les actions risquées et il te rend la main pour les paiements, les mots de passe et les captchas.

le point 3 est le plus impressionnant, et c'est celui que les textes cachent le plus.

### 24. trois descriptions différentes, aucune ne parle de l'agent
- `public/manifest.json` : « your quiet sidekick for reading, answering, and filling any page. »
- `package.json` : « a chrome extension that reads what is on your screen and answers it with an llm, in a floating window »
- `README.md` : « a floating window over your tab that reads the page, gives straight answers, and fills forms or quizzes with `tab`. »

sur le chrome web store, sur github et dans l'app, le produit n'a pas la même promesse. et le mot « agent » n'apparaît que sur un onglet avec une icône de robot.

### 25. l'interface se présente comme un chatbot
l'état vide dit « ready when you are. », et le champ de saisie dit « say hi to tabwhisker » (`i18n.ts` l.344, 348). « dis bonjour », c'est la promesse d'un chatbot, pas d'un outil qui remplit ta page et agit pour toi. un nouvel utilisateur va taper « hi », recevoir « hi », et fermer la fenêtre. la clé `agent.emptyBody` (« tell me a task or pick a shortcut below. ») existe, mais elle n'est affichée nulle part.

### 26. le readme vend des fonctions qui n'ont plus de bouton
- **profils locaux** : le readme dit « configure local profiles ». les profils existent dans les réglages stockés et l'agent les utilise (`agent-runner.ts` l.917), mais il n'y a **plus aucun écran pour les modifier**.
- **cache de sites** : activé par défaut (`settings.ts` l.162), aucun écran pour le voir, le vider ou le couper.
- **modes `suggest` / `auto` / `off`** : le readme en annonce 3. l'interface n'en montre que 2 (« on » / « off », `autofill-section.tsx` l.27-28), et « on » veut dire `suggest`. le mode `auto` n'est plus accessible.
- **« rewrite the focused field »** (refine) : aucun bouton.
- **extract** et **debug** : le code les garde (`agent.tsx` l.174), mais rien ne permet de les lancer.
- **raccourcis** : le readme liste `alt+shift+a` « capture & solve » et `alt+shift+x` « start over ». ils n'existent pas dans `shortcuts.ts`. le vrai raccourci de capture est `alt+shift+s`.
- le readme parle aussi de la sélection en cercle, de `@tab`, de la voix et de 9 langues. ça, c'est vrai.

### 27. les explications ont disparu de l'interface
sur 331 textes anglais, **142 ne sont plus utilisés**, dont presque toutes les explications des réglages. le cas le plus grave :
- l'option **« run automatically »** de l'agent n'a aucune explication à l'écran. le texte qui dit ce qu'elle fait (`settings.agentModeHint.auto` : « runs form writes automatically. payments, passwords, grants, and captchas always ask you. ») et l'avertissement `agent.autoNotice` existent, mais ne sont affichés nulle part. l'utilisateur active un mode où l'agent soumet des formulaires sans savoir ce qu'il autorise.
- la phrase de confidentialité (`settings.privacyFooter` : « tabwhisker has no server… ») n'est affichée nulle part. c'est pourtant ton meilleur argument de confiance.
- les explications de l'autofill, du « tab pour remplir », des sites bloqués et du nombre max d'étapes ne sont pas affichées non plus.

en plus, ces 142 textes morts sont traduits dans 9 langues : environ 1 300 lignes de traduction à maintenir pour rien.

### 28. le même geste a 4 ou 5 noms
| geste | noms utilisés dans l'app |
| --- | --- |
| prendre une capture | screenshot, capture, screenshot tab, capture tab screenshot, shot |
| sélectionner une zone | circle, circle to select, select area, drag around any area… to crop |
| remplir | autofill, fill, press tab to fill, apply |
| toute la page | full page, whole page, entire visible page, all visible fields across the scrollable page |
| l'écran visible | view, visible area, screen only, what is on screen |
| envoyer | send, run, queue, send now |

et une contradiction : « autofill full page » est expliqué comme « fills all **visible** fields… across the **scrollable** page ». est-ce que ça remplit ce qui est visible, ou toute la page ? l'utilisateur ne peut pas savoir.

### 29. des textes liés à un design qui va changer
- « glowing border while working » (`settings.agentBorder`) : les prompts enlèvent la lueur.
- « brief **orange** outline » (`settings.agentHighlightHint`) : les prompts remplacent l'orange par l'accent.
- « theme color » vs « custom accent color » : deux noms pour le même réglage.

### 30. petites fautes de ton
- « replays recurring non-sensitive forms locally in **0 ms** » : c'est faux, rien ne prend 0 ms. un produit sérieux ne promet pas ce qu'il ne peut pas tenir.
- jargon visible : « trusted input fallback (cdp) », « monaco », « literal IP URLs », « LAN » (en majuscules, contre ta règle du minuscule).
- « skip » sur une demande de confirmation de l'agent : on ne sait pas si ça saute l'action ou arrête la tâche.
- « ● rec » : un caractère utilisé comme icône.
- les titres du menu clic droit (« ask tabwhisker about "%s" », « tabwhisker: autofill full page ») sont en anglais en dur dans `background/index.ts` l.1267-1277, donc jamais traduits.

### ce que je propose comme vocabulaire unique
- **la promesse** (partout : manifest, package.json, readme, état vide) : « reads the page you're on, answers, fills forms, and handles multi-step tasks for you. asks before anything risky. »
- **les 4 verbes** : `capture` (capture d'écran), `select` (zone), `fill` (remplir), `ask` (poser une question). rien d'autre.
- **les 2 portées** : `this screen` et `whole page`. partout pareil.
- **les 2 modes de l'agent** : `ask before acting` et `act without asking`, avec leur explication toujours visible en dessous.
- **le champ de saisie** : « ask, or give it a task… » quand c'est vide, « reply… » quand il y a une conversation.

---

## positionnement (avis franc)

le readme vend « fills forms **or quizzes** » et le harness teste sur une page « question 7 ». pour un public yc, « remplir des quiz » se lit comme « outil de triche ». si tu veux que les gens te prennent au sérieux sur x et linkedin, présente-le comme un copilote qui lit la page, répond, et remplit les formulaires répétitifs. la fonction ne change pas, seulement les mots.

---

## ordre de correction conseillé

1. **p0** (bugs 1 à 5) : une après-midi.
2. **identité** (6 à 12) : neutraliser les surfaces, un seul accent, une échelle de tailles, une échelle d'arrondis.
3. **ux** (13 à 20) : remettre les actions principales en vue, état vide utile, header propre.
4. **motion** (21 à 23) : enlever les tics, ajouter les 4 animations qui comptent.
5. **wording** (24 à 30) : une seule promesse, un seul vocabulaire, les explications remises à l'écran, un readme qui dit la vérité.

le fichier `prompt-1-correction.md` couvre les étapes 1 à 4, `prompt-wording.md` couvre l'étape 5. le fichier `prompt-2-yc.md` va plus loin sur le look.
