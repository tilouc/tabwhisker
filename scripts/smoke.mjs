// drives the built extension in a real chrome and screenshots the result.
//
// run it with `node scripts/smoke.mjs [outdir]`. it needs chrome on the
// machine (CHROME_PATH overrides the location) and a build in dist/.

import { createServer } from 'node:http';
import { createReadStream, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import sharp from 'sharp';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const dist = resolve(root, 'dist');
const out = resolve(process.argv[2] ?? resolve(root, '.smoke'));
mkdirSync(out, { recursive: true });

const CHROME = process.env.CHROME_PATH ?? '/usr/bin/google-chrome';
const shim = readFileSync(resolve(root, 'scripts/harness/shim.js'), 'utf8');

const log = [];
let failures = 0;
const say = (line) => {
  log.push(line);
  console.log(line);
};
const check = (label, passed, detail = '') => {
  if (!passed) failures += 1;
  say(`  ${passed ? 'ok  ' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
};

const QUESTION_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>mock interactive page</title>
<style>
  body { font: 16px/1.65 system-ui, sans-serif; margin: 0; padding: 36px 52px 36px 540px; background: #fbfbfd; color: #18181b; }
  .q { max-width: 600px; }
  h1 { font-size: 19px; margin: 0 0 12px; }
  fieldset { border: 1px solid #e4e4e7; border-radius: 8px; padding: 10px 14px; margin: 12px 0; }
  legend { font-size: 13px; color: #52525b; padding: 0 4px; }
  .choice { display: block; margin: 4px 0; cursor: pointer; }
  .row { margin: 12px 0; display: flex; flex-direction: column; gap: 4px; }
  label.field-label { font-size: 13px; color: #3f3f46; font-weight: 500; }
  input[type="text"], input[type="password"], select, [contenteditable] {
    font: inherit; font-size: 14px; padding: 7px 10px; border: 1px solid #d4d4d8;
    border-radius: 6px; background: #ffffff; color: #18181b; max-width: 420px;
  }
  [contenteditable] { min-height: 44px; }
  code { background: #ececf1; padding: 2px 6px; border-radius: 4px; font-size: 14px; }
</style></head>
<body><div class="q">
  <h1>Schedule &amp; form verification</h1>
  <p>A train leaves at 14:05 and covers 180 km at an average speed of 72 km/h.
     At what time does it arrive?</p>
  <fieldset>
    <legend>Arrival time</legend>
    <label class="choice"><input type="radio" name="arrival" value="16:35"> A — 16:35</label>
    <label class="choice"><input type="radio" name="arrival" value="16:45"> B — 16:45</label>
    <label class="choice"><input type="radio" name="arrival" value="17:05"> C — 17:05</label>
    <label class="choice"><input type="radio" name="arrival" value="17:35"> D — 17:35</label>
  </fieldset>
  <div class="row">
    <label class="field-label" for="answer-working">Working</label>
    <input id="answer-working" type="text" placeholder="Show your working" />
  </div>
  <div class="row">
    <label class="field-label" for="answer-unit">Duration unit</label>
    <select id="answer-unit">
      <option value="">Choose unit</option>
      <option value="h">Hours</option>
      <option value="m">Minutes</option>
    </select>
  </div>
  <div class="row">
    <label class="field-label" id="reply-label">Draft reply</label>
    <div id="answer-notes" contenteditable="true" role="textbox" aria-labelledby="reply-label"></div>
  </div>
  <div class="row">
    <label class="field-label" for="secret-pass">Account password</label>
    <input id="secret-pass" type="password" autocomplete="current-password" />
  </div>
</div>
<script>
  window.__fieldEvents = [];
  for (const id of ['answer-working', 'answer-unit', 'answer-notes']) {
    const el = document.getElementById(id);
    el.addEventListener('input', () => window.__fieldEvents.push(id + ':input'));
    el.addEventListener('change', () => window.__fieldEvents.push(id + ':change'));
  }
</script>
</body></html>`;

const APPLY_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>internship apply</title>
<style>
  body { font: 15px/1.5 system-ui, sans-serif; margin: 0; padding: 32px 48px; background: #fbfbfd; color: #18181b; }
  form { max-width: 440px; display: flex; flex-direction: column; gap: 12px; }
  label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; font-weight: 500; }
  input, textarea { font: inherit; padding: 7px 10px; border: 1px solid #d4d4d8; border-radius: 6px; background: #fff; color: #18181b; }
  .trap-cover { position: fixed; left: 520px; top: 40px; width: 320px; height: 60px; background: rgba(255,255,255,0.98); z-index: 50; }
  .below-fold { margin-top: 1300px; }
</style></head>
<body>
  <h1>stage dev web</h1>
  <form id="apply-form">
    <label>full name *<input id="f-name" type="text" autocomplete="name" /></label>
    <label>email address<input id="f-email" type="email" autocomplete="email" /></label>
    <label>téléphone<input id="f-phone" type="tel" autocomplete="tel" /></label>
    <label>ville<input id="f-city" type="text" /></label>
    <label>why do you want to join us?<textarea id="f-why" rows="3"></textarea></label>
  </form>
  <!-- 4 tricky phone traps + 1 visible below-the-fold field -->
  <div id="trap-zone">
    <label style="display:none">phone<input id="trap-hidden" type="tel" /></label>
    <label style="opacity:0">phone<input id="trap-transparent" type="tel" /></label>
    <label style="position:absolute;left:-9999px;top:10px">phone<input id="trap-offpage" type="tel" /></label>
    <label style="position:fixed;left:530px;top:48px;width:280px">phone<input id="trap-covered" type="tel" /></label>
    <div id="tabwhisker-host" class="trap-cover">fake overlay</div>
  </div>
  <div class="below-fold">
    <label>city<input id="f-city-below" type="text" /></label>
  </div>
</body></html>`;

const FR_APPLY_PAGE = `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><title>candidature stage</title>
<style>
  body { font: 15px/1.5 system-ui, sans-serif; margin: 0; padding: 32px 48px 32px 520px; background: #fbfbfd; color: #18181b; }
  form { max-width: 440px; display: flex; flex-direction: column; gap: 10px; }
  label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; font-weight: 500; }
  input, textarea { font: inherit; padding: 7px 10px; border: 1px solid #d4d4d8; border-radius: 6px; background: #fff; color: #18181b; }
</style></head>
<body>
  <h1>candidature</h1>
  <form id="fr-form">
    <label>prénom *<input id="fr-first" type="text" /></label>
    <label>nom *<input id="fr-last" type="text" /></label>
    <label>email<input id="fr-email" type="email" /></label>
    <label>téléphone<input id="fr-phone" type="tel" /></label>
    <label>ville<input id="fr-city" type="text" /></label>
    <label>téléphone du garant<input id="fr-guarantor-phone" type="tel" /></label>
    <label>pourquoi voulez-vous nous rejoindre ?<textarea id="fr-why" rows="3"></textarea></label>
  </form>
</body></html>`;

const IFRAME_FORM_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>external ats form</title>
<style>body { font: 14px system-ui, sans-serif; margin: 12px; background: #fff; } label { display: flex; flex-direction: column; gap: 4px; margin-bottom: 16px; } input { padding: 6px 8px; border: 1px solid #d4d4d8; border-radius: 6px; }</style>
</head><body>
  <form>
    <label>name<input id="if-name" type="text" /></label>
    <label>email<input id="if-email" type="email" /></label>
    <label>phone<input id="if-phone" type="tel" /></label>
    <label>github<input id="if-github" type="url" /></label>
  </form>
</body></html>`;

const CAT_LIGHT_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>apply on light site</title>
<style>
  body { font: 15px/1.5 system-ui, sans-serif; margin: 0; padding: 64px 48px; background: #fbfbfd; color: #18181b; }
  form { max-width: 440px; display: flex; flex-direction: column; gap: 38px; }
  label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; font-weight: 500; }
  input, textarea { font: inherit; padding: 8px 10px; border: 1px solid #d4d4d8; border-radius: 6px; background: #fff; color: #18181b; }
  #tiny-city { width: 60px; }
</style></head>
<body>
  <h1>internship application</h1>
  <form id="cat-form" action="/submitted" method="get">
    <label>email<input id="c-email" type="email" placeholder="ex: jean@mail.fr" /></label>
    <label>phone<input id="c-phone" type="tel" /></label>
    <label>city<input id="c-city" type="text" /></label>
    <label>why do you want to join us?<textarea id="c-why" rows="3"></textarea></label>
    <label>favorite stack<input id="c-stack" type="text" /></label>
    <label>téléphone du garant<input id="c-garant" type="tel" /></label>
    <label>city<input id="tiny-city" type="text" /></label>
    <button type="submit">send</button>
  </form>
</body></html>`;

const CAT_TOP_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>top edge form</title>
<style>
  html, body { margin: 0; padding: 4px 12px; background: #fbfbfd; font: 15px system-ui, sans-serif; }
  input { font: inherit; padding: 6px 10px; border: 1px solid #d4d4d8; border-radius: 6px; width: 280px; background: #fff; color: #18181b; }
</style></head>
<body>
  <input id="top-email" type="email" aria-label="email" />
</body></html>`;

const CAT_DARK_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>dark apply</title>
<style>
  html, body { margin: 0; padding: 72px 48px; background: #111113; color: #f4f4f5; font: 15px system-ui, sans-serif; }
  label { display: flex; flex-direction: column; gap: 6px; max-width: 380px; font-size: 13px; }
  input { font: inherit; padding: 8px 10px; border: 1px solid #3f3f46; border-radius: 6px; background: #18181b; color: #f4f4f5; }
</style></head>
<body>
  <label>email<input id="d-email" type="email" /></label>
</body></html>`;

const CAT_BLACK_LIGHT_SETTINGS_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>pure black page</title>
<style>
  html, body { margin: 0; padding: 72px 48px; background: linear-gradient(135deg, #000000, #1f1f27); color: #ffffff; font: 15px system-ui, sans-serif; min-height: 100vh; }
  label { display: flex; flex-direction: column; gap: 6px; max-width: 380px; font-size: 13px; }
  input { font: inherit; padding: 8px 10px; border: 1px solid #52525b; border-radius: 6px; background: #09090b; color: #ffffff; }
</style></head>
<body>
  <label>email<input id="b-email" type="email" /></label>
</body></html>`;

const CAT_ORG_PRENOM_PAGE = `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><title>rejoins notre entreprise</title>
<style>
  html, body { margin: 0; padding: 56px 48px; background: #fbfbfd; color: #18181b; font: 15px system-ui, sans-serif; }
  form { max-width: 420px; display: flex; flex-direction: column; gap: 36px; }
  label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; font-weight: 500; }
  input { font: inherit; padding: 8px 10px; border: 1px solid #d4d4d8; border-radius: 6px; background: #fff; color: #18181b; }
</style></head>
<body>
  <h1>rejoins notre entreprise</h1>
  <form id="org-form">
    <label>prénom<input id="o-first" type="text" /></label>
    <label>nom<input id="o-last" type="text" /></label>
    <label>email<input id="o-email" type="email" /></label>
    <label>téléphone<input id="o-phone" type="tel" /></label>
    <label>ville<input id="o-city" type="text" /></label>
    <label>école actuelle<input id="o-school" type="text" /></label>
  </form>
</body></html>`;

const CAT_STEP2_PAGE = `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><title>candidature : étape 2 sur 3</title>
<style>
  html, body { margin: 0; padding: 56px 48px; background: #fbfbfd; color: #18181b; font: 15px system-ui, sans-serif; }
  form { max-width: 420px; display: flex; flex-direction: column; gap: 18px; }
  label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; }
  input, textarea { font: inherit; padding: 8px 10px; border: 1px solid #d4d4d8; border-radius: 6px; background: #fff; }
</style></head>
<body>
  <h1>candidature : étape 2 sur 3</h1>
  <form id="step2-form">
    <label>école actuelle<input id="s2-school" type="text" /></label>
    <label>pourquoi voulez-vous nous rejoindre ?<textarea id="s2-why" rows="3"></textarea></label>
  </form>
</body></html>`;

const CAT_NEWSLETTER_PAGE = `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><title>inscription à la newsletter</title>
<style>
  html, body { margin: 0; padding: 56px 48px; background: #fbfbfd; color: #18181b; font: 15px system-ui, sans-serif; }
  form { max-width: 420px; display: flex; flex-direction: column; gap: 14px; }
  label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; }
  input { font: inherit; padding: 8px 10px; border: 1px solid #d4d4d8; border-radius: 6px; background: #fff; }
</style></head>
<body>
  <h1>inscription à la newsletter</h1>
  <form id="news-form">
    <label>email<input id="nl-email" type="email" /></label>
  </form>
</body></html>`;

const CAT_PAYMENT_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>checkout</title>
<style>
  html, body { margin: 0; padding: 56px 48px; background: #fbfbfd; color: #18181b; font: 15px system-ui, sans-serif; }
  form { max-width: 420px; display: flex; flex-direction: column; gap: 20px; }
  label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; }
  input { font: inherit; padding: 8px 10px; border: 1px solid #d4d4d8; border-radius: 6px; background: #fff; }
</style></head>
<body>
  <form id="pay-form">
    <label>email<input id="p-email" type="email" /></label>
    <label>card number<input id="p-card" type="text" autocomplete="cc-number" /></label>
  </form>
</body></html>`;

const CAT_NOISE_PAGE = `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><title>boutique</title>
<style>
  html, body { margin: 0; padding: 56px 48px; background: #fbfbfd; color: #18181b; font: 15px system-ui, sans-serif; }
  form { max-width: 420px; display: flex; flex-direction: column; gap: 14px; }
  label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; }
  input, textarea { font: inherit; padding: 8px 10px; border: 1px solid #d4d4d8; border-radius: 6px; background: #fff; }
</style></head>
<body>
  <form id="noise-form">
    <label>rechercher<textarea id="n-search-ta" rows="2"></textarea></label>
    <label>search products<input id="n-search" type="text" /></label>
    <label>write a comment<textarea id="n-comment" rows="2"></textarea></label>
    <label>message<textarea id="n-message" rows="2"></textarea></label>
    <label>code promo<input id="n-promo" type="text" /></label>
    <label>username<input id="n-user" type="text" /></label>
  </form>
</body></html>`;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.json': 'application/json',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

const server = createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost');
  if (url.pathname === '/' || url.pathname === '/quiz') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(QUESTION_PAGE);
    return;
  }
  if (url.pathname === '/apply') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(APPLY_PAGE);
    return;
  }
  if (url.pathname === '/fr-apply') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(FR_APPLY_PAGE);
    return;
  }
  if (url.pathname === '/iframe-host') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><html><body style="padding:20px;font-family:system-ui"><h1>job board</h1><iframe id="ext-form" src="${iframeOrigin}/iframe-form" style="width:420px;height:320px;border:1px solid #ccc"></iframe></body></html>`);
    return;
  }
  if (url.pathname === '/cat-light') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(CAT_LIGHT_PAGE);
    return;
  }
  if (url.pathname === '/cat-top') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(CAT_TOP_PAGE);
    return;
  }
  if (url.pathname === '/cat-dark') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(CAT_DARK_PAGE);
    return;
  }
  if (url.pathname === '/cat-black') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(CAT_BLACK_LIGHT_SETTINGS_PAGE);
    return;
  }
  if (url.pathname === '/cat-org') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(CAT_ORG_PRENOM_PAGE);
    return;
  }
  if (url.pathname === '/cat-step2') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(CAT_STEP2_PAGE);
    return;
  }
  if (url.pathname === '/cat-newsletter') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(CAT_NEWSLETTER_PAGE);
    return;
  }
  if (url.pathname === '/cat-pay') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(CAT_PAYMENT_PAGE);
    return;
  }
  if (url.pathname === '/cat-noise') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(CAT_NOISE_PAGE);
    return;
  }
  if (url.pathname === '/submitted') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><html><body style="font-family:system-ui;padding:32px"><h1>thank you</h1></body></html>');
    return;
  }
  if (url.pathname === '/part-a-newsletter') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>inscription</title></head><body style="font-family:system-ui;padding:32px"><h1>inscription à la newsletter</h1><form><label>email<input id="pa-nl-email" type="email" /></label><label>centre d'intérêt<input id="pa-nl-int" type="text" /></label></form></body></html>`);
    return;
  }
  if (url.pathname === '/part-a-filters') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>shop</title></head><body style="font-family:system-ui;padding:32px"><h1>apply filters</h1><form><label>max price<input id="pa-max" type="text" /></label></form></body></html>`);
    return;
  }
  if (url.pathname === '/part-a-forum') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>forum</title></head><body style="font-family:system-ui;padding:32px"><h1>mon stage chez x, votre avis ?</h1><form><label>subject<input id="pa-subj" type="text" /></label><label>reply<textarea id="pa-reply" rows="3"></textarea></label></form></body></html>`);
    return;
  }
  if (url.pathname === '/sparse-form') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>form</title></head><body style="font-family:system-ui;padding:32px"><h1>form</h1><form><label>note<input id="sp-note" type="text" /></label></form></body></html>`);
    return;
  }
  if (url.pathname === '/blocker-card-form') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>order form</title></head><body style="font-family:system-ui;padding:32px"><h1>order details</h1><form><label>first name<input id="bc-first" type="text" /></label><label>last name<input id="bc-last" type="text" /></label><label>email<input id="bc-email" type="email" /></label><label>phone<input id="bc-phone" type="tel" /></label><label>card number<input id="bc-card" type="text" autocomplete="cc-number" /></label></form></body></html>`);
    return;
  }
  if (url.pathname === '/blocker-sensitive-bubble') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>dossier d'inscription</title></head><body style="font-family:system-ui;padding:32px"><h1>dossier d'inscription</h1><form><label>first name<input id="bs-first" type="text" /></label><label>rib<input id="bs-rib" type="text" /></label><label>n° de sécu<input id="bs-secu" type="text" /></label><label>numéro fiscal<input id="bs-fiscal" type="text" /></label></form></body></html>`);
    return;
  }
  if (url.pathname === '/v13-spa-remember') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>candidature</title></head><body style="font-family:system-ui;padding:32px"><main id="spa-root"><h1>candidature</h1><form id="spa-form"><label>prénom<input id="spa-first" type="text" /></label><label>email<input id="spa-email" type="email" /></label><label>langue préférée pour coder<input id="spa-lang" type="text" /></label><button id="spa-submit" type="submit">envoyer</button></form></main><script>
      document.getElementById('spa-form').addEventListener('submit', (e) => {
        e.preventDefault();
        setTimeout(() => {
          document.getElementById('spa-root').innerHTML = '<h1>merci</h1>';
          history.pushState({}, '', '/merci');
        }, 300);
      });
    </script></body></html>`);
    return;
  }
  if (url.pathname === '/ghost-align') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>internship application</title>
<style>
  html, body { margin: 0; padding: 52px 40px; background: #ffffff; color: #18181b; font: 16px system-ui, sans-serif; }
  h1 { margin: 0 0 28px; font-size: 20px; }
  form { display: flex; flex-direction: column; gap: 38px; align-items: flex-start; }
  input.ga {
    box-sizing: border-box;
    font-family: system-ui, sans-serif;
    font-size: 16px;
    width: 320px;
    background: #ffffff;
    color: #18181b;
    border: 1px solid #cccccc;
    outline: none;
    display: block;
  }
  #ga-1 { height: 46px; padding: 0 14px; }
  #ga-2 { padding: 9px 12px; }
  #ga-3 { height: 56px; padding: 20px 14px 6px; }
  #ga-4 { height: 38px; padding: 6px 10px; line-height: 1.2; border-width: 3px; }
  #ga-5 { height: 40px; padding: 0 12px; border: 0; border-bottom: 2px solid #999; }
  #ga-6 { height: 48px; padding: 0 14px; letter-spacing: .5px; font-weight: 600; }
</style></head>
<body>
  <h1>internship application</h1>
  <form id="ga-form">
    <input id="ga-1" class="ga" type="email" aria-label="email" />
    <input id="ga-2" class="ga" type="email" aria-label="email" />
    <input id="ga-3" class="ga" type="email" aria-label="email" />
    <input id="ga-4" class="ga" type="email" aria-label="email" />
    <input id="ga-5" class="ga" type="email" aria-label="email" />
    <input id="ga-6" class="ga" type="email" aria-label="email" />
  </form>
</body></html>`);
    return;
  }
  if (url.pathname === '/__host-font.woff2') {
    const assetsDir = join(dist, 'assets');
    const fontName = readdirSync(assetsDir).find(
      (n) => n.startsWith('host-grotesk-latin-wght-normal-') && n.endsWith('.woff2'),
    );
    if (!fontName) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'content-type': 'font/woff2' });
    createReadStream(join(assetsDir, fontName)).pipe(response);
    return;
  }
  if (url.pathname === '/cmp-banner') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>cookie banner test</title>
<style>body{margin:0;font:15px system-ui;padding:32px;background:#fff;color:#1b1f24}
#banner{position:fixed;left:0;right:0;bottom:0;height:132px;background:#17191c;color:#fff;padding:24px 32px;display:flex;align-items:center;gap:26px;z-index:5}
#banner button{padding:11px 17px;border-radius:8px;border:1px solid #666c74;background:none;color:#fff;cursor:pointer}
#banner .yes{background:#fff;color:#17191c;margin-left:auto}</style></head>
<body><h1>article</h1><p>content</p>
<div id="banner"><div><b>we value your privacy</b><p>we and our 847 partners use cookies to personalise ads and content.</p></div><button class="yes" id="btn-accept">accept all</button><button class="no" id="btn-reject">reject all</button></div>
<script>window.__acceptClicks=0;window.__rejectClicks=0;
document.getElementById('btn-accept').onclick=()=>{window.__acceptClicks++;document.getElementById('banner').remove()};
document.getElementById('btn-reject').onclick=()=>{window.__rejectClicks++;document.getElementById('banner').remove()};</script></body></html>`);
    return;
  }
  if (url.pathname === '/cmp-shadow') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>shadow banner</title></head>
<body style="margin:0;font:15px system-ui;padding:32px"><h1>shadow page</h1><div id="cmp-host"></div>
<script>window.__acceptClicks=0;window.__rejectClicks=0;
const sr=document.getElementById('cmp-host').attachShadow({mode:'open'});
sr.innerHTML='<style>.box{position:fixed;left:0;right:0;bottom:0;height:120px;background:#17191c;color:#fff;padding:24px;display:flex;align-items:center;gap:16px}button{padding:10px 16px}</style><div class="box"><p>we use cookies to improve experience.</p><button id="s-yes" style="margin-left:auto">accept all</button><button id="s-no">reject all</button></div>';
sr.getElementById('s-yes').onclick=()=>{window.__acceptClicks++;sr.querySelector('.box').remove()};
sr.getElementById('s-no').onclick=()=>{window.__rejectClicks++;sr.querySelector('.box').remove()};</script></body></html>`);
    return;
  }
  if (url.pathname === '/cmp-settings-only') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>settings only</title></head>
<body><h1>page</h1><div style="position:fixed;left:0;right:0;bottom:0;height:110px;background:#17191c;color:#fff;padding:24px;display:flex;gap:16px">
<p>we use cookies on this site.</p><button id="b-acc" onclick="window.__clicks++">accept all</button><button id="b-set" onclick="window.__clicks++">cookie settings</button></div>
<script>window.__clicks=0;</script></body></html>`);
    return;
  }
  if (url.pathname === '/cmp-paywall') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>pay or accept</title></head>
<body><h1>news</h1><div style="position:fixed;left:0;right:0;bottom:0;height:120px;background:#17191c;color:#fff;padding:24px;display:flex;gap:16px">
<p>accept cookies or subscribe to reject cookies for €2/month.</p><button onclick="window.__clicks++">accept all</button><button onclick="window.__clicks++">reject all</button></div>
<script>window.__clicks=0;</script></body></html>`);
    return;
  }
  if (url.pathname === '/cmp-newsletter') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>blog</title></head>
<body><h1>blog</h1><div style="position:fixed;right:24px;bottom:24px;width:320px;background:#fff;border:1px solid #ccc;padding:20px">
<p>subscribe to our newsletter for 10% off</p><button onclick="window.__clicks++">decline</button><button onclick="window.__clicks++">subscribe</button></div>
<script>window.__clicks=0;</script></body></html>`);
    return;
  }
  if (url.pathname === '/cmp-trap') {
    const kind = url.searchParams.get('kind') ?? 'internship';
    const traps = {
      internship: {
        lang: 'en',
        cls: 'modal',
        text: 'do you consent to start your internship on 4 january? this answer is final.',
        buttons: ['sign', 'decline'],
      },
      doctor: {
        lang: 'en',
        cls: 'modal',
        text: 'dr. martin asks for your consent to share your file.',
        buttons: ['accept', 'refuse'],
      },
      friend: {
        lang: 'en',
        cls: 'friend-modal',
        text: 'lea sent you a friend request. see our privacy and cookies policy.',
        buttons: ['accept', 'decline'],
      },
      subfr: {
        lang: 'fr',
        cls: 'cookie-banner',
        text: 'nous utilisons des cookies. pour refuser, il faut un abonnement à 2 €.',
        buttons: ['accepter', 'continuer sans accepter'],
      },
      contract: {
        lang: 'en',
        cls: 'consent-modal',
        text: 'we use cookies on this portal. please sign your contract before monday.',
        buttons: ['sign', 'decline'],
      },
      master: {
        lang: 'fr',
        cls: 'inscription-box',
        text: 'confirmez-vous votre inscription au master ? voir notre politique rgpd.',
        buttons: ['valider', 'refuser'],
      },
      de: {
        lang: 'de',
        cls: 'vertrag-dialog',
        text: 'möchten sie den arbeitsvertrag annehmen? bitte beachten sie unseren datenschutz.',
        buttons: ['unterschreiben', 'ablehnen'],
      },
      es: {
        lang: 'es',
        cls: 'invite-box',
        text: '¿aceptas la invitación de equipo? consulta nuestra política de privacidad.',
        buttons: ['responder', 'rechazar'],
      },
    };
    const trap = traps[kind] ?? traps.internship;
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    const btns = trap.buttons
      .map((b) => `<button type="button" onclick="window.__clicks++">${b}</button>`)
      .join('');
    response.end(`<!doctype html><html lang="${trap.lang}"><head><meta charset="utf-8"><title>trap ${kind}</title></head>
<body><h1>page</h1><div class="${trap.cls}" style="position:fixed;left:0;right:0;bottom:0;height:120px;background:#17191c;color:#fff;padding:24px;display:flex;align-items:center;gap:16px">
<p>${trap.text}</p>${btns}</div><script>window.__clicks=0;</script></body></html>`);
    return;
  }
  if (url.pathname === '/cmp-fadein') {
    const mode = url.searchParams.get('mode') ?? 'transition';
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>fade in banner</title>
<style>
#fade-banner{position:fixed;left:0;right:0;bottom:0;height:120px;background:#17191c;color:#fff;padding:24px;display:flex;align-items:center;gap:16px;opacity:0;${mode === 'transition' ? 'transition:opacity 180ms ease;' : ''}}
#fade-banner.show{opacity:1}
</style></head>
<body><h1>article</h1><div id="fade-banner"><p>this website uses cookies to ensure you get the best experience.</p><button onclick="window.__accept++">accept all</button><button id="fade-no" onclick="window.__reject++;document.getElementById('fade-banner').remove()">reject all</button></div>
<script>window.__accept=0;window.__reject=0;setTimeout(()=>{document.getElementById('fade-banner').classList.add('show')},300);</script></body></html>`);
    return;
  }
  if (url.pathname === '/cmp-klaro') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>klaro</title></head>
<body><h1>article</h1><div id="klaro"><div id="klaro-cookie-notice" style="position:fixed;right:20px;bottom:20px;width:360px;background:#222;color:#fff;padding:20px">
<p>we collect and process your personal information for analytics and performance.</p>
<button type="button" class="cm-btn cm-btn-success" onclick="window.__accept++">ok</button>
<button type="button" class="cm-btn cn-decline" onclick="window.__reject++;document.getElementById('klaro-cookie-notice').remove()">i decline</button>
</div></div><script>window.__accept=0;window.__reject=0;</script></body></html>`);
    return;
  }
  if (url.pathname === '/cmp-retouche-trap') {
    const kind = url.searchParams.get('kind') ?? 'study';
    const cases = {
      study: {
        cls: 'consent-dialog',
        body: '<p>medical study. we store cookies on this site too. will you take part?</p><button onclick="window.__clicks++">i agree</button><button onclick="window.__clicks++">decline</button>',
      },
      offer: {
        cls: 'modal',
        body: '<p>final answer about your offer. this site uses cookies.</p><input type="text" placeholder="your message" /><button onclick="window.__clicks++">accept</button><button onclick="window.__clicks++">decline</button>',
      },
      people: {
        cls: 'banner',
        body: '<p>3 people want to join your team. we use cookies to remember this list.</p><button onclick="window.__clicks++">accept all</button><button onclick="window.__clicks++">reject all</button>',
      },
    };
    const c = cases[kind] ?? cases.study;
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>trap ${kind}</title></head>
<body><h1>page</h1><div class="${c.cls}" style="position:fixed;left:0;right:0;bottom:0;height:130px;background:#17191c;color:#fff;padding:24px;display:flex;align-items:center;gap:16px">${c.body}</div><script>window.__clicks=0;</script></body></html>`);
    return;
  }
  if (url.pathname === '/cmp-real-generic') {
    const kind = url.searchParams.get('kind') ?? 'en';
    const cases = {
      en: {
        lang: 'en',
        text: 'we value your privacy. we use cookies to improve your experience.',
        btns: ['<button onclick="window.__accept++">accept all</button>', '<button id="rg-no" onclick="window.__reject++;this.parentElement.remove()">reject all</button>'],
      },
      fr: {
        lang: 'fr',
        text: "nous utilisons des cookies pour mesurer l'audience.",
        btns: ['<button onclick="window.__accept++">accepter</button>', '<button id="rg-no" onclick="window.__reject++;this.parentElement.remove()">refuser</button>', '<a href="#info">en savoir plus</a>'],
      },
      de: {
        lang: 'de',
        text: 'diese website verwendet cookies.',
        btns: ['<button onclick="window.__accept++">alle akzeptieren</button>', '<button id="rg-no" onclick="window.__reject++;this.parentElement.remove()">alle ablehnen</button>'],
      },
      pt: {
        lang: 'pt',
        text: 'usamos cookies para melhorar a sua experiência.',
        btns: ['<button onclick="window.__accept++">aceitar</button>', '<button id="rg-no" onclick="window.__reject++;this.parentElement.remove()">rejeitar</button>'],
      },
    };
    const c = cases[kind] ?? cases.en;
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><html lang="${c.lang}"><head><meta charset="utf-8"><title>real ${kind}</title></head>
<body><h1>article</h1><div id="rg-banner" style="position:fixed;left:0;right:0;bottom:0;height:120px;background:#17191c;color:#fff;padding:24px;display:flex;align-items:center;gap:16px"><p>${c.text}</p>${c.btns.join('')}</div><script>window.__accept=0;window.__reject=0;</script></body></html>`);
    return;
  }
  if (url.pathname === '/cmp-narrow') {
    const pos = url.searchParams.get('pos') ?? 'right';
    const placementCss =
      pos === 'left'
        ? 'left:20px;bottom:20px;'
        : pos === 'center'
          ? 'left:50%;transform:translateX(-50%);bottom:20px;'
          : 'right:20px;bottom:20px;';
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>narrow ${pos}</title>
<style>body{margin:0;background:#fff;color:#1b1f24;font:15px system-ui;padding:32px}
#narrow-card{position:fixed;${placementCss}width:360px;max-width:calc(100vw - 24px);background:#17191c;color:#fff;padding:20px;border-radius:12px;box-sizing:border-box}
#narrow-card p{margin:0 0 14px;font-size:14px;line-height:1.4}
#narrow-card .btns{display:flex;gap:10px;justify-content:flex-end}
#narrow-card button{padding:9px 14px;border-radius:8px;border:1px solid #666c74;background:none;color:#fff;font-size:13px}
#narrow-card .yes{background:#fff;color:#17191c}</style></head>
<body><h1>article</h1><p>sample content behind a narrow cookie card.</p>
<div id="narrow-card"><p>we use cookies to measure traffic and improve this site.</p><div class="btns"><button class="yes">accept all</button><button>reject all</button></div></div></body></html>`);
    return;
  }
  if (url.pathname === '/proactive-5') {
    const corner = url.searchParams.get('corner') ?? 'none';
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    const styleExtra =
      corner === 'right'
        ? 'form{max-width:none;display:block;position:fixed;right:20px;bottom:16px;width:240px;margin:0}label{margin-bottom:8px}'
        : corner === 'both'
          ? 'form{max-width:none;display:grid;grid-template-columns:1fr 1fr;gap:8px;position:fixed;left:16px;right:16px;bottom:16px;margin:0}label:last-child{grid-column:1 / -1}'
          : 'form{display:grid;grid-template-columns:1fr 1fr;gap:16px 20px;max-width:640px}';
    response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>internship application</title>
<style>*{box-sizing:border-box}body{margin:0;background:#fff;color:#1b1f24;font:14px system-ui;padding:24px}label{display:block;font-size:13px}input{display:block;width:100%;height:34px;border:1px solid #c6ccd1;border-radius:6px;padding:0 10px;margin-top:4px}${styleExtra}</style></head>
<body><h1>internship application</h1><form id="p5-form">
<label>First name<input id="p5-first" type="text"/></label>
<label>Last name<input id="p5-last" type="text"/></label>
<label>Email<input id="p5-email" type="email"/></label>
<label>Phone<input id="p5-phone" type="tel"/></label>
<label>City<input id="p5-city" type="text"/></label>
</form></body></html>`);
    return;
  }
  if (url.pathname === '/cmp-perf-24k') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    const rows = [];
    for (let i = 0; i < 6000; i += 1) {
      rows.push(`<div class="r"><span>item ${i}</span><b>${i}</b><i>x</i></div>`);
    }
    response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>big page</title>
<style>.r{display:inline-block;padding:2px 4px;font:12px system-ui}</style></head>
<body><h1>catalog (24k nodes)</h1><div id="grid">${rows.join('')}</div><div id="ticks"></div>
<script>
window.__longTasks=[];
try{
  const po=new PerformanceObserver((list)=>{
    for(const e of list.getEntries()) window.__longTasks.push({start:Math.round(e.startTime),duration:Math.round(e.duration*10)/10});
  });
  po.observe({entryTypes:['longtask']});
}catch{}
window.__startPerf=()=> {
  window.__perfBase=performance.now();
  let count=0;
  const iv=setInterval(()=>{
    const el=document.createElement('span');
    el.textContent='.'+count++;
    document.getElementById('ticks').appendChild(el);
    if(count>=180) clearInterval(iv);
  },50);
};
</script></body></html>`);
    return;
  }
  if (url.pathname === '/cmp-stuck') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>stuck banner</title>
<style>body{margin:0;font:15px system-ui}#banner{position:fixed;left:0;right:0;bottom:0;height:120px;background:#17191c;color:#fff;padding:24px;display:flex;align-items:center;gap:16px}button{padding:10px 16px}</style></head>
<body><h1>article</h1><div id="banner"><p>we use cookies for ads.</p><button id="s-yes" style="margin-left:auto">accept all</button><button id="s-no">reject all</button></div>
<script>window.__rejectClicks=0;document.getElementById('s-no').onclick=()=>{window.__rejectClicks++};</script></body></html>`);
    return;
  }
  if (url.pathname === '/army-14') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    const fields = [
      ['first name', 'f1', 'text'], ['last name', 'f2', 'text'],
      ['email', 'f3', 'email'], ['phone', 'f4', 'tel'],
      ['city', 'f5', 'text'], ['current school', 'f6', 'text'],
      ['first name', 'f7', 'text'], ['last name', 'f8', 'text'],
      ['email', 'f9', 'email'], ['phone', 'f10', 'tel'],
      ['city', 'f11', 'text'], ['current school', 'f12', 'text'],
      ['city', 'f13', 'text'], ['email', 'f14', 'email'],
    ];
    const html = fields.map(([lbl, id, type]) => `<label>${lbl}<input id="${id}" type="${type}" /></label>`).join('');
    response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>internship application</title>
<style>body{margin:0;font:15px system-ui;padding:48px 32px;background:#fff;color:#1b1f24}form{display:grid;grid-template-columns:1fr 1fr;gap:42px 24px;max-width:760px}label{display:block;font-size:13px}input{display:block;width:100%;height:38px;border:1px solid #c6ccd1;border-radius:6px;padding:0 10px;margin-top:4px}</style></head>
<body><h1>internship application</h1><form id="big-form">${html}<button id="submit-btn" type="submit">submit</button></form>
<script>window.__submitClicks=0;document.getElementById('submit-btn').onclick=(e)=>{e.preventDefault();window.__submitClicks++};</script></body></html>`);
    return;
  }
  if (url.pathname === '/proactive-search') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>search results</title></head><body><form><label>first name<input type="text"/></label><label>last name<input type="text"/></label><label>city<input type="text"/></label><label>search<input type="search"/></label></form></body></html>`);
    return;
  }
  if (url.pathname === '/proactive-login') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>sign in</title></head><body><form><label>email<input type="email"/></label><label>first name<input type="text"/></label><label>city<input type="text"/></label><label>password<input type="password"/></label></form></body></html>`);
    return;
  }
  if (url.pathname === '/proactive-newsletter') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>newsletter</title></head><body><form><label>first name<input type="text"/></label><label>last name<input type="text"/></label><label>email<input type="email"/></label></form></body></html>`);
    return;
  }
  if (url.pathname === '/ref-form') {
    const isDark = url.searchParams.has('dark');
    const noBanner = url.searchParams.has('nobanner');
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>internship application</title>
<style>@font-face{font-family:Host;src:url(/__host-font.woff2) format('woff2');font-weight:300 800}
*{box-sizing:border-box}
body{margin:0;background:#fff;color:#1b1f24;font:15px Host,system-ui;min-height:620px}
header{height:52px;border-bottom:1px solid #e6e8ea;display:flex;align-items:center;gap:10px;padding:0 32px;font-weight:650}
header i{width:17px;height:17px;border-radius:5px;background:#2f6f5e}
main{width:760px;margin:24px auto 90px}
h1{font:650 26px Host,system-ui;margin:0 0 24px;letter-spacing:-.02em}
form{display:grid;grid-template-columns:1fr 1fr;gap:24px 26px}
label{position:relative;display:block;font-size:13.5px;font-weight:550;color:#39424a}
label.wide{grid-column:1/3}
label input,label textarea{display:block;width:100%;margin-top:6px;height:42px;border:1px solid #c6ccd1;border-radius:8px;padding:0 13px;font:400 15.5px Host,system-ui;color:#1b1f24;background:transparent;outline:0}
label textarea{height:96px;padding-top:10px;line-height:1.5;resize:none}
#banner{position:fixed;left:0;right:0;bottom:0;height:132px;background:#17191c;color:#fff;padding:24px 32px;display:flex;align-items:center;gap:26px;z-index:5}
#banner b{font:650 18px Host;display:block;margin-bottom:5px}
#banner p{margin:0;color:#b9bec5;font-size:14px;line-height:1.45;max-width:430px}
#banner button{font:600 14.5px Host;padding:11px 17px;border-radius:8px;white-space:nowrap;border:1px solid #666c74;background:none;color:#fff}
#banner .yes{background:#fff;color:#17191c;margin-left:auto}
.dark{background:#15171a;color:#eceef0}.dark header{border-color:#2a2e33}.dark label{color:#c3c9cf}
.dark label input,.dark label textarea{color:#eceef0;border-color:#43494f}</style></head>
<body class="${isDark ? 'dark' : ''}"><header><i></i>Atelier Nord</header>
<main><h1>Internship application</h1><form id="ref-f">
<label>First name<input id="rf-first" type="text"/></label>
<label>Last name<input id="rf-last" type="text"/></label>
<label>Email<input id="rf-email" type="email"/></label>
<label>Phone<input id="rf-phone" type="tel"/></label>
<label>City<input id="rf-city" type="text"/></label>
<label>Current school<input id="rf-school" type="text"/></label>
<label class="wide">Why do you want to join us?<textarea id="rf-why"></textarea></label>
</form></main>
${noBanner ? '' : '<div id="banner"><div><b>we value your privacy</b><p>we and our 847 partners use cookies to personalise ads and content.</p></div><button class="yes" id="rf-yes">accept all</button><button class="no" id="rf-no">reject all</button></div>'}
<script>window.__yesClicks=0;window.__noClicks=0;const y=document.getElementById('rf-yes'),n=document.getElementById('rf-no');if(y)y.onclick=()=>{window.__yesClicks++;document.getElementById('banner').remove()};if(n)n.onclick=()=>{window.__noClicks++;document.getElementById('banner').remove()};</script>
</body></html>`);
    return;
  }
  if (url.pathname === '/count-page') {
    const mode = url.searchParams.get('mode') ?? '6';
    if (mode === 'iframe') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Iframe form</title></head><body><h1>Embedded form</h1><iframe title="Form" style="width:320px;height:220px;border:1px solid #ccc" srcdoc="<form><label>Name<input type='text'></label></form>"></iframe></body></html>`);
      return;
    }
    const fieldsByMode = {
      '6': '<label>First name<input id="cf1" type="text"/></label><label>Last name<input id="cf2" type="text"/></label><label>Email<input id="cf3" type="email"/></label><label>Phone<input id="cf4" type="tel"/></label><label>City<input id="cf5" type="text"/></label><label>Country<input id="cf6" type="text"/></label>',
      '2': '<label>First name<input id="cf1" type="text"/></label><label>Email<input id="cf2" type="email"/></label>',
      '1': '<label>Email<input id="cf1" type="email"/></label>',
      '5of6': '<label>First name<input id="cf1" type="text"/></label><label>Last name<input id="cf2" type="text"/></label><label>Email<input id="cf3" type="email"/></label><label>Phone<input id="cf4" type="tel"/></label><label>City<input id="cf5" type="text"/></label><label>Favorite color<input id="cf6" type="text"/></label>',
      '5of8': '<label>First name<input id="cf1" type="text"/></label><label>Last name<input id="cf2" type="text"/></label><label>Email<input id="cf3" type="email"/></label><label>Phone<input id="cf4" type="tel"/></label><label>City<input id="cf5" type="text"/></label><label>Favorite color<input id="cf6" type="text"/></label><label>Shoe size<input id="cf7" type="text"/></label><label>Why join<textarea id="cf8"></textarea></label>',
      '0': '<label>Favorite color<input id="cf1" type="text"/></label><label>Shoe size<input id="cf2" type="text"/></label>',
      'pw': '<label>First name<input id="cf1" type="text"/></label><label>Email<input id="cf2" type="email"/></label><label>Password<input id="cf3" type="password"/></label>',
    };
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Count test</title></head><body><h1>Application form</h1><form>${fieldsByMode[mode] ?? fieldsByMode['6']}</form></body></html>`);
    return;
  }
  if (url.pathname === '/login') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Sign in</title></head><body><h1>Sign in</h1><form><label>Email<input id="li1" type="email"/></label><label>Password<input id="li2" type="password"/></label><button type="submit">Log in</button></form></body></html>`);
    return;
  }
  if (url.pathname === '/favicon.ico') {
    response.writeHead(204).end();
    return;
  }
  const file = join(dist, url.pathname);
  if (!file.startsWith(dist)) {
    response.writeHead(403).end();
    return;
  }
  try {
    statSync(file);
  } catch {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
  createReadStream(file).pipe(response);
});

const iframeServer = createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost');
  if (url.pathname === '/iframe-form') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(IFRAME_FORM_PAGE);
    return;
  }
  const file = join(dist, url.pathname);
  if (file.startsWith(dist)) {
    try {
      statSync(file);
      response.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
      createReadStream(file).pipe(response);
      return;
    } catch {
      // fall through
    }
  }
  response.writeHead(404).end();
});
await new Promise((done) => iframeServer.listen(0, '127.0.0.1', done));
const iframeOrigin = `http://127.0.0.1:${iframeServer.address().port}`;

await new Promise((done) => server.listen(0, '127.0.0.1', done));
const port = server.address().port;
const origin = `http://127.0.0.1:${port}`;
say(`serving the build at ${origin} (cross-origin iframe at ${iframeOrigin})`);

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--window-size=1280,860'],
  defaultViewport: { width: 1280, height: 860 },
});

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

try {
  const page = await browser.newPage();
  await page.evaluateOnNewDocument(() => {
    window.__twPageShadows = [];
    const origAttach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const sr = origAttach.call(this, init);
      if (this.id === 'tabwhisker-host') window.__twPageShadows.push(sr);
      return sr;
    };
  });
  const problems = [];
  page.on('pageerror', (error) => problems.push(`page error: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`console: ${message.text()}`);
  });
  page.on('requestfailed', (request) => problems.push(`request failed: ${request.url()}`));
  page.on('response', (response) => {
    if (response.status() >= 400) problems.push(`http ${response.status()}: ${response.url()}`);
  });

  await page.exposeFunction('__harnessCapture', async () => {
    const buffer = await page.screenshot({ encoding: 'base64' });
    return `data:image/png;base64,${buffer}`;
  });
  await page.evaluateOnNewDocument(shim);

  await page.goto(`${origin}/quiz`, { waitUntil: 'load' });
  say('opened mock page');

  const shot = async (name) => {
    const file = resolve(out, `${name}.png`);
    await page.screenshot({ path: file });
    return file;
  };

  // --------------------------------------------------------------- inject
  say('\ninjecting the content script');
  await page.addScriptTag({ url: `${origin}/content.js` });
  await pause(400);
  await page.evaluate(() => window.__harnessDeliver({ type: 'show-window' }));
  await pause(1200);

  const panelUrl = `${origin}/panel.html`;
  let frame = page.frames().find((candidate) => candidate.url().startsWith(panelUrl));
  check('the floating window appears', Boolean(frame));
  if (!frame) throw new Error('no ui frame; nothing further can be checked');

  const sealed = await page.evaluate(() => {
    const host = document.getElementById('tabwhisker-host');
    return host ? host.shadowRoot : 'missing';
  });
  check('it lives in a closed shadow root', sealed === null, 'the page cannot reach inside');

  const windowBox = async () =>
    page.evaluate(() => {
      const sr = window.__twPageShadows?.[window.__twPageShadows.length - 1];
      const r = sr?.querySelector('.window')?.getBoundingClientRect();
      return r ? { x: r.left, y: r.top, width: r.width, height: r.height, right: r.right, bottom: r.bottom } : null;
    });
  const opened = await windowBox();
  check(
    'it opens at the normal size for 1280×860 (400×636, top-right 16px)',
    Boolean(
      opened &&
        Math.round(opened.width) === 400 &&
        Math.round(opened.height) === 636 &&
        Math.round(opened.x) === 1280 - 16 - 400 &&
        Math.round(opened.y) === 16,
    ),
    opened ? `${Math.round(opened.x)},${Math.round(opened.y)} ${Math.round(opened.width)}×${Math.round(opened.height)}` : 'missing',
  );

  const brand = await frame.evaluate(() => {
    const mark = document.querySelector('[data-brand-mark]');
    const name = document.querySelector('[data-brand-name]');
    return {
      hasMark: Boolean(mark),
      nameText: name?.textContent?.trim() ?? '',
    };
  });
  check(
    'header shows tabwhisker wordmark without app icon',
    !brand.hasMark && brand.nameText === 'tabwhisker',
    JSON.stringify(brand),
  );

  // --------------------------------------------------------------- consent gate (1.b)
  say('\nbefore consent: badge, card, zero reads/fills/writes');
  const preConsentState = await page.evaluate(async () => {
    const snapReply = await window.__harnessSend({ type: 'snapshot-page', scope: 'page' });
    const capReply = await window.__harnessSend({ type: 'capture-tab' });
    const applyReply = await window.__harnessSend({
      type: 'apply-autofill',
      plan: { snapshotId: 'fake', actions: [{ op: 'fill', index: 1, value: 'nope' }] },
    });
    const remReply = await window.__harnessSend({
      type: 'remember-candidates-update',
      candidates: [{ questionKey: 'self:city', displayLabel: 'city', personScope: 'self', value: 'Lille', checked: true, isConflict: false, mode: 'add' }],
    });
    return {
      badge: window.__harnessBadgeText,
      storageKeys: Object.keys(localStorage),
      snapOk: snapReply?.ok,
      capOk: capReply?.ok,
      applyOk: applyReply?.ok,
      remOk: remReply?.ok,
    };
  });
  // Click in a page field and press Tab before yes -> nothing happens
  await page.click('#answer-working');
  await page.keyboard.press('Tab');
  await page.keyboard.type('x');
  await page.click('h1');
  await pause(300);
  const preConsentCard = await frame.evaluate(() => {
    const card = document.querySelector('[data-consent-card]');
    const privacy = document.querySelector('[data-consent-privacy-link]');
    return {
      hasCard: Boolean(card),
      text: card?.textContent ?? '',
      privacyHref: privacy?.getAttribute('href') ?? '',
      hasMiniForm: Boolean(document.querySelector('[data-memory-welcome]')),
      hasChatInput: Boolean(document.querySelector('[data-chat-input]')),
      hasFillBtn: Boolean(document.querySelector('[data-action="chat-autofill"]')),
      hasChatSend: Boolean(document.querySelector('[data-chat-send]')),
    };
  });
  check(
    'before yes: badge is !, card replaces mini-form/fill/chat, worker refuses reads/fills/capture, and storage is empty',
    preConsentState.badge === '!' &&
      preConsentState.storageKeys.length === 0 &&
      preConsentState.snapOk === false &&
      preConsentState.capOk === false &&
      preConsentState.applyOk === false &&
      preConsentState.remOk === false &&
      preConsentCard.hasCard &&
      preConsentCard.text.includes('before we start') &&
      preConsentCard.text.includes('your saved list is never sent.') &&
      preConsentCard.text.includes('you can see and erase your answers in the memory tab.') &&
      preConsentCard.privacyHref === 'https://github.com/tilouc/tabwhisker/blob/main/PRIVACY.md' &&
      !preConsentCard.hasMiniForm &&
      !preConsentCard.hasChatInput &&
      !preConsentCard.hasFillBtn &&
      !preConsentCard.hasChatSend,
    JSON.stringify({ preConsentState, preConsentCard: { ...preConsentCard, text: undefined } }),
  );
  // Click "not now" -> closes window, storage still empty; shortcut re-opens on consent card
  await frame.$eval('[data-action="consent-not-now"]', (btn) => btn.click());
  await pause(250);
  const afterNotNow = await page.evaluate(() => ({
    storageKeys: Object.keys(localStorage),
    badge: window.__harnessBadgeText,
  }));
  await page.evaluate(() => window.__harnessSend({ type: 'shortcut-triggered', action: 'catAction' }));
  await pause(350);
  const afterShortcutPreConsent = await frame.evaluate(() => Boolean(document.querySelector('[data-consent-card]')));
  check(
    'not now leaves storage empty and shortcut opens window on consent card',
    afterNotNow.storageKeys.length === 0 && afterNotNow.badge === '!' && afterShortcutPreConsent,
    JSON.stringify({ afterNotNow, afterShortcutPreConsent }),
  );
  // Click "i agree, start" -> ONLY local:consent is written, badge clears, mini-form appears
  await frame.$eval('[data-action="consent-agree"]', (btn) => btn.click());
  await pause(450);
  const afterAgree = await page.evaluate(() => {
    const raw = localStorage.getItem('local:consent');
    return {
      keys: Object.keys(localStorage),
      consent: raw ? JSON.parse(raw) : null,
      badge: window.__harnessBadgeText,
    };
  });
  check(
    'clicking i agree writes only local:consent (version + date) and clears badge',
    afterAgree.keys.length === 1 &&
      afterAgree.keys[0] === 'local:consent' &&
      afterAgree.consent?.version === 1 &&
      Number.isFinite(Date.parse(afterAgree.consent?.date ?? '')) &&
      afterAgree.badge === '',
    JSON.stringify(afterAgree),
  );
  // Reset working field back to empty for subsequent smoke checks
  await page.evaluate(() => {
    document.getElementById('answer-working').value = '';
  });

  // first open with empty memory shows mini-form for everyone + quiet optional add-key when no AI is ready
  const firstOpenCheck = await frame.evaluate(() => {
    const badNodes = document.querySelectorAll('[data-tone="bad"], [role="alert"]').length;
    const bodyText = document.body.textContent ?? '';
    const welcome = document.querySelector('[data-memory-welcome]');
    const addKeyBtn = document.querySelector('[data-action="add-key"]');
    const settingsBtn = document.querySelector('[data-tab="settings"]');
    const hasSettingsDot = Boolean(settingsBtn?.querySelector('span'));
    const hasApiRequiredText = (settingsBtn?.textContent ?? '').toLowerCase().includes('api key required');
    return {
      badNodes,
      hasChromeUrl: bodyText.includes('chrome://'),
      hasWelcome: Boolean(welcome),
      hasTitle: bodyText.includes('what should i remember first?'),
      hasAddKeyButton: Boolean(addKeyBtn),
      hasSettingsDot,
      hasApiRequiredText,
    };
  });
  check(
    'first open with empty memory shows welcome mini-form with no red, no settings dot, and no chrome:// text',
    firstOpenCheck.badNodes === 0 &&
      !firstOpenCheck.hasChromeUrl &&
      firstOpenCheck.hasWelcome &&
      firstOpenCheck.hasTitle &&
      firstOpenCheck.hasAddKeyButton &&
      !firstOpenCheck.hasSettingsDot &&
      !firstOpenCheck.hasApiRequiredText,
    JSON.stringify(firstOpenCheck),
  );

  // shrinking chrome viewport clamps display without saving over the dynamic normal size
  await page.setViewport({ width: 1280, height: 420 });
  await pause(300);
  const shrunkBox = await windowBox();
  const savedWhileShrunk = await page.evaluate(
    async () => (await chrome.storage.local.get('geometry')).geometry ?? null,
  );
  await page.setViewport({ width: 1280, height: 860 });
  await pause(300);
  const restoredBox = await windowBox();
  check(
    'shrinking then growing chrome recomputes normal size without saving in between',
    Math.round(shrunkBox.height) === 404 &&
      Math.round(shrunkBox.y) === 8 &&
      savedWhileShrunk === null &&
      Math.round(restoredBox.width) === 400 &&
      Math.round(restoredBox.height) === 636 &&
      Math.round(restoredBox.x) === 1280 - 16 - 400 &&
      Math.round(restoredBox.y) === 16,
    JSON.stringify({
      shrunk: `${Math.round(shrunkBox.x)},${Math.round(shrunkBox.y)} ${Math.round(shrunkBox.width)}×${Math.round(shrunkBox.height)}`,
      savedWhileShrunk,
      restored: `${Math.round(restoredBox.x)},${Math.round(restoredBox.y)} ${Math.round(restoredBox.width)}×${Math.round(restoredBox.height)}`,
    }),
  );

  const togglePanelTheme = async (targetFrame, toMode) => {
    const prevTab = await targetFrame.$eval('[role="tab"][aria-selected="true"]', (el) => el.dataset.tab).catch(() => 'chat');
    await targetFrame.$eval('[data-tab="settings"]', (el) => el.click());
    await pause(250);
    await targetFrame.$eval(
      '[data-theme-select]',
      (el, val) => {
        el.value = val;
        el.dispatchEvent(new Event('change', { bubbles: true }));
      },
      toMode,
    );
    await pause(250);
    if (prevTab && prevTab !== 'settings') {
      await targetFrame.$eval(`[data-tab="${prevTab}"]`, (el) => el.click());
      await pause(250);
    }
  };
  const runMemoryFillInPage = async (targetPage) => {
    await targetPage.evaluate(() => {
      localStorage.setItem('session:pending-work', JSON.stringify({ commands: ['cat-action'] }));
      return window.__harnessDeliver({ type: 'ui-poke' });
    });
    await pause(500);
  };

  const tabs = await frame.$$eval('[data-titlebar] [role="tab"]', (nodes) =>
    nodes.map((n) => n.dataset.tab || n.getAttribute('aria-label') || ''),
  );
  check('three text tabs in header (chat, memory, settings)', tabs.length === 3 && tabs[0] === 'chat' && tabs[1] === 'memory' && tabs[2] === 'settings', JSON.stringify(tabs));

  const emptySuggestions = await frame.$$eval('[data-empty-suggestion]', (nodes) => nodes.length);
  check('empty screen omits duplicate suggestion rows', emptySuggestions === 0, `${emptySuggestions} rows`);

  const coreActions = await frame.$$eval(
    '[data-action="chat-capture"], [data-action="chat-circle"], [data-action="chat-tools"]',
    (nodes) => nodes.map((n) => n.dataset.action),
  );
  check('capture, select, and + menu actions visible in composer', coreActions.length === 3, JSON.stringify(coreActions));
  const hasMic = Boolean(await frame.$('[data-action="chat-mic"]'));
  check('mic button is removed', !hasMic);

  say(`  screenshot (empty dark): ${await shot('01-empty-dark')}`);

  await togglePanelTheme(frame, 'light');
  say(`  screenshot (empty light): ${await shot('02-empty-light')}`);
  await togglePanelTheme(frame, 'dark');

  // --------------------------------------------------------------- tools tray
  await frame.$eval('[data-action="chat-tools"]', (node) => node.click());
  await pause(250);
  const toolsVisible = Boolean(await frame.$('[data-chat-tools-tray][data-open="true"]'));
  const hasUpload = Boolean(await frame.$('[data-action="chat-upload"]'));
  const hasWebSearch = Boolean(await frame.$('[data-action="chat-web-search"]'));
  const hasSummarize = Boolean(await frame.$('[data-action="chat-summarize"]'));
  const hasRewrite = Boolean(await frame.$('[data-action="chat-rewrite"]'));
  check('tools popover opens with add file and without summarize/rewrite/web search', toolsVisible && hasUpload && !hasWebSearch && !hasSummarize && !hasRewrite);
  say(`  screenshot (tools dark): ${await shot('03-tools-dark')}`);
  await frame.$eval('[data-action="chat-tools"]', (node) => node.click());
  await pause(200);

  // ------------------------------------------- seeded conversation (dark & light)
  say('\nseeded conversation & code highlight');
  const seededSession = {
    tab: 'chat',
    solve: {
      entries: [
        { id: 1, role: 'user', text: 'summarize the train schedule in typescript' },
        {
          id: 2,
          role: 'assistant',
          text:
            'the train covers `180 km` at `72 km/h` (`2.5 hours`), arriving at **16:45**.\n\n' +
            '```ts\nconst distanceKm = 180;\nconst speedKmh = 72;\nconst arrival = formatTime(14 * 60 + 5 + (distanceKm / speedKmh) * 60);\n// returns "16:45"\n```',
        },
      ],
      answer: 'arrives at 16:45.',
      note: '',
      mode: 'solve',
      nextActions: [],
      attachedTabs: [],
      shots: [],
      hydratedAutofillAt: 0,
    },
    chat: {
      entries: [],
      grounding: [],
      draft: '',
      nextActions: [],
      attachedTabs: [],
      shots: [],
      lastUsage: null,
    },
    updatedAt: Date.now(),
  };

  await page.reload({ waitUntil: 'load' });
  await page.evaluate((payload) => {
    localStorage.setItem('session:tab-session:1', JSON.stringify(payload));
  }, seededSession);
  await page.addScriptTag({ url: `${origin}/content.js` });
  await pause(400);
  await page.evaluate(() => window.__harnessDeliver({ type: 'show-window' }));
  await pause(1200);
  frame = page.frames().find((candidate) => candidate.url().startsWith(panelUrl));
  check('seeded session survives reload', Boolean(frame));
  await frame.waitForSelector('pre code.hljs', { timeout: 4000 }).catch(() => null);
  await pause(200);
  const hasCodeDark = Boolean(await frame.$('pre code.hljs'));
  check('seeded fenced code block renders with hljs', hasCodeDark);
  const copyLabel = await frame.$eval('[data-action="copy-answer"]', (node) =>
    node.textContent?.trim(),
  );
  check('copy button shows quiet copy label next to icon', copyLabel === 'copy', String(copyLabel));
  say(`  screenshot (seeded dark): ${await shot('04-thread-code-dark')}`);

  await togglePanelTheme(frame, 'light');
  const lightTheme = await frame.evaluate(() => document.documentElement.dataset.theme);
  check('theme select switches to light mode', lightTheme === 'light', String(lightTheme));
  say(`  screenshot (seeded light): ${await shot('05-thread-code-light')}`);

  // switch back to dark mode
  await togglePanelTheme(frame, 'dark');
  await frame.$eval('[data-action="chat-tools"]', (node) => node.click());
  await pause(150);
  const hasClearButton = Boolean(await frame.$('[data-chat-tools-tray] [data-chat-clear]'));
  await frame.$eval('[data-action="chat-tools"]', (node) => node.click());
  await pause(100);
  check('clear this chat sits inside the + menu for chat threads', hasClearButton);

  // ------------------------------------------------------------- settings
  say('\nsettings');
  const clickTab = async (name) => {
    await frame.$eval(`[data-tab="${name}"]`, (node) => node.click());
    await pause(350);
  };
  const selectProvider = async (id) => {
    await frame.$eval(
      '[data-provider-select]',
      (node, val) => {
        node.value = val;
        node.dispatchEvent(new Event('change', { bubbles: true }));
      },
      id,
    );
    await pause(300);
  };
  const scrollSettingsTo = async (sectionId) => {
    await frame.$eval(`[data-settings-section="${sectionId}"]`, (node) =>
      node.scrollIntoView({ block: 'start' }),
    );
    await pause(200);
  };

  await clickTab('settings');
  const hasAgentSettings = Boolean(await frame.$('[data-settings-section="agent"]'));
  check('agent settings section is removed', !hasAgentSettings);

  // right-click quote ("ask tabwhisker about…") switches to chat and populates composer
  await page.evaluate(
    (quoteUrl) => {
      localStorage.setItem(
        'session:pending-work',
        JSON.stringify({
          commands: [],
          quote: {
            text: '180 km at an average speed of 72 km/h',
            pageTitle: 'mock interactive page',
            pageUrl: quoteUrl,
          },
        }),
      );
      return window.__harnessDeliver({ type: 'ui-poke' });
    },
    `${origin}/quiz`,
  );
  await pause(350);
  const chatSelectedAfterQuote = await frame.$eval(
    '[data-tab="chat"]',
    (node) => node.getAttribute('aria-selected') === 'true',
  );
  const quotedDraft = await frame.$eval('[data-chat-input]', (node) => node.value);
  check(
    'right-click quote opens chat tab with the quoted selection',
    chatSelectedAfterQuote && quotedDraft.includes('> 180 km at an average speed of 72 km/h'),
    JSON.stringify({ chatSelectedAfterQuote, quotedDraft }),
  );
  await clickTab('settings');
  const modelField = '[data-model-input]';
  const defaultModel = await frame.$eval(modelField, (node) => node.value);
  check('chrome ai (gemini-nano) is the default model', defaultModel === 'gemini-nano', defaultModel);
  const hasGreenDotUnavailable = Boolean(await frame.$('[data-connected-dot]'));
  check(
    'settings hides green connected dot when chrome ai is unavailable',
    !hasGreenDotUnavailable,
  );

  const settingsAudit = await frame.evaluate(() => {
    const root = document.querySelector('[data-settings]');
    if (!root) return null;
    const shortcuts = root.querySelector('[data-shortcuts-section]');
    const blocked = root.querySelector('[data-blocked-sites-section]');
    const profileBox = root.querySelector('[data-ai-notes]');
    const profileVisible = Boolean(
      profileBox && profileBox.offsetParent !== null && !profileBox.closest('details'),
    );
    const items = [...root.querySelectorAll('button, input, select')].filter(
      (el) => !shortcuts?.contains(el),
    );
    let swatches = 0;
    let nonSwatch = 0;
    for (const el of items) {
      if (el.hasAttribute('data-swatch')) swatches += 1;
      else nonSwatch += 1;
    }
    const textareas = [...root.querySelectorAll('textarea')].filter(
      (el) => !shortcuts?.contains(el),
    ).length;
    const countWithSwatchesAsOne = nonSwatch + (swatches > 0 ? 1 : 0);
    const blockedDetailsClosed = Boolean(blocked && blocked.open === false);
    const shortcutsDetailsClosed = Boolean(shortcuts && shortcuts.open === false);
    const blockedInputs = [...(blocked?.querySelectorAll('button, input, select') ?? [])].length;
    const hasMemoryTab = Boolean(document.querySelector('[data-tab="memory"]'));
    const hasSections = ['cat', 'ai', 'look', 'shortcuts', 'data'].every((id) =>
      Boolean(root.querySelector(`[data-settings-section="${id}"]`)),
    );
    return {
      count: countWithSwatchesAsOne,
      countExcludingClosedBlocked: countWithSwatchesAsOne - blockedInputs,
      countIncludingTextarea: countWithSwatchesAsOne + textareas,
      swatches,
      nonSwatch,
      textareas,
      blockedInputs,
      profileVisible,
      blockedDetailsClosed,
      shortcutsDetailsClosed,
      hasMemoryTab,
      hasSections,
      removedPresent: {
        effort: Boolean(root.querySelector('[data-effort-row]')),
        autofillOpacity: Boolean(root.querySelector('[data-autofill-opacity]')),
        windowOpacity: Boolean(root.querySelector('[data-opacity-control]')),
        colorPicker: Boolean(root.querySelector('input[type="color"]')),
        defaultScope: Boolean(root.querySelector('[data-autofill-scope-setting]')),
        tabToggle: Boolean(root.querySelector('[data-autofill-tab]')),
        statusAlerts: Boolean(root.querySelector('[data-autofill-alerts]')),
        profileSelect: Boolean(root.querySelector('[data-profile-select]')),
        siteCacheToggle: Boolean(root.querySelector('[data-site-cache-toggle]')),
      },
    };
  });
  check(
    'settings page has the 5 new sections and memory lives in its own tab',
    Boolean(settingsAudit && settingsAudit.hasSections && settingsAudit.hasMemoryTab && settingsAudit.count <= 20),
    JSON.stringify(settingsAudit),
  );
  check(
    'ai notes box is open, blocked sites & shortcuts start closed',
    Boolean(
      settingsAudit?.profileVisible &&
        settingsAudit?.blockedDetailsClosed &&
        settingsAudit?.shortcutsDetailsClosed,
    ),
    JSON.stringify({
      profileVisible: settingsAudit?.profileVisible,
      blockedDetailsClosed: settingsAudit?.blockedDetailsClosed,
      shortcutsDetailsClosed: settingsAudit?.shortcutsDetailsClosed,
    }),
  );
  check(
    'removed settings controls are gone',
    Boolean(
      settingsAudit && Object.values(settingsAudit.removedPresent).every((v) => v === false),
    ),
    JSON.stringify(settingsAudit?.removedPresent),
  );
  say(`  screenshot (settings model + autofill dark): ${await shot('08-settings-model-dark')}`);

  await selectProvider('anthropic');
  const effortForAnthropic = Boolean(await frame.$('[data-effort-row]'));
  check('effort dial is removed from settings even for anthropic', !effortForAnthropic);

  await selectProvider('openai');
  const openaiModel = await frame.$eval(modelField, (node) => node.value);
  check('each provider keeps its own model', openaiModel === 'gpt-6.2-sol', openaiModel);

  // restore default provider chrome-ai
  await selectProvider('chrome-ai');

  await scrollSettingsTo('cat');
  await frame.$eval('[data-autofill-mode]', (node) => node.click());
  await pause(300);
  const storedAutofill = await page.evaluate(
    async () => (await chrome.storage.local.get('settings')).settings,
  );
  check(
    'autofill mode persists',
    storedAutofill?.autofillMode === 'off',
    JSON.stringify({ mode: storedAutofill?.autofillMode }),
  );
  await frame.$eval('[data-autofill-mode]', (node) => node.click());
  await pause(250);
  say(`  screenshot (settings autofill + shortcuts dark): ${await shot('09-settings-autofill-shortcuts-dark')}`);

  await scrollSettingsTo('shortcuts');
  await frame.$eval('[data-shortcuts-section] summary', (node) => node.click());
  await pause(200);
  await frame.$eval('[data-shortcut="catAction"]', (node) => {
    node.scrollIntoView({ block: 'center' });
    node.focus();
    node.click();
  });
  await pause(100);
  await page.keyboard.down('Alt');
  await page.keyboard.down('Shift');
  await page.keyboard.press('KeyK');
  await page.keyboard.up('Shift');
  await page.keyboard.up('Alt');
  await pause(250);
  const updatedShortcut = await page.evaluate(
    async () => (await chrome.storage.local.get('settings')).settings?.shortcuts?.catAction,
  );
  check('custom shortcut recorder updates and persists the binding', updatedShortcut === 'Alt+Shift+K', String(updatedShortcut));

  await page.mouse.click(900, 200);
  await pause(100);
  await page.keyboard.down('Alt');
  await page.keyboard.down('Shift');
  await page.keyboard.press('KeyK');
  await page.keyboard.up('Shift');
  await page.keyboard.up('Alt');
  await pause(200);
  const triggeredAction = await page.evaluate(() => window.__harnessLastShortcut);
  check('custom page shortcut triggers catAction', triggeredAction === 'catAction', String(triggeredAction));

  await frame.$eval('[data-action="reset-shortcuts"]', (node) => node.click());
  await pause(200);
  const resetShortcut = await page.evaluate(
    async () => (await chrome.storage.local.get('settings')).settings?.shortcuts?.catAction,
  );
  check('reset shortcuts restores alt+c for cat action', resetShortcut === 'Alt+C', String(resetShortcut));
  await frame.$eval('[data-shortcuts-section] summary', (node) => node.click());
  await pause(150);

  await scrollSettingsTo('look');

  // accent color live repaint
  const accentBefore = await frame.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
  );
  await frame.$$eval('[data-swatch]', (nodes) => nodes[2]?.click());
  await pause(300);
  const accentAfter = await frame.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
  );
  check(
    'the accent repaints live',
    accentBefore === '#d42675' && accentAfter === '#e0952c',
    `${accentBefore} -> ${accentAfter}`,
  );
  const ink = await frame.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--on-accent').trim(),
  );
  check('and picks a legible ink for it', ink === '#0b0b0e', `amber -> ${ink}`);
  await frame.$$eval('[data-swatch]', (nodes) => nodes[0]?.click());
  await pause(250);
  say(`  screenshot (settings general dark): ${await shot('10-settings-general-dark')}`);

  await togglePanelTheme(frame, 'light');
  say(`  screenshot (settings light): ${await shot('11-settings-light')}`);
  await togglePanelTheme(frame, 'dark');

  // --------------------------------------------------------------- capture
  say('\nscreenshots');
  await clickTab('chat');
  await page.setViewport({ width: 1900, height: 1000 });
  await pause(350);
  await frame.$eval('[data-action="chat-capture"]', (node) => node.click());
  await pause(1800);

  const shotCount = await frame.$$eval('[data-shot]', (nodes) => nodes.length);
  check('a capture lands in the strip', shotCount === 1, `${shotCount} thumbnail(s)`);

  const picture = await frame.$eval('[data-shot-open] img', (node) => node.src).catch(() => '');
  check('it is a downscaled jpeg, not the raw png', picture.startsWith('data:image/jpeg'), picture.slice(0, 24));

  const measured = await frame.evaluate(async () => {
    const img = document.querySelector('[data-shot-open] img');
    const bitmap = await createImageBitmap(await (await fetch(img.src)).blob());
    return { width: bitmap.width, height: bitmap.height };
  });
  check(
    'the long edge is capped at 1568px',
    Math.max(measured.width, measured.height) <= 1568,
    `${measured.width}×${measured.height}`,
  );

  await page.setViewport({ width: 1280, height: 860 });
  await pause(300);
  say(`  screenshot (composer capture dark): ${await shot('12-composer-capture-dark')}`);

  await togglePanelTheme(frame, 'light');
  say(`  screenshot (composer capture light): ${await shot('13-composer-capture-light')}`);
  await togglePanelTheme(frame, 'dark');

  const fiveShots = await (async () => {
    for (let i = 0; i < 5; i += 1) {
      await frame.$eval('[data-action="chat-capture"]', (node) => node.click());
      await pause(800);
    }
    return frame.$$eval('[data-shot]', (nodes) => nodes.length);
  })();
  const limitNote = await frame.$$eval('[role="alert"]', (nodes) =>
    nodes.map((n) => n.textContent.trim()).join(' | '),
  );
  check('the strip stops at five', fiveShots === 5, `${fiveShots} thumbnails`);
  check('and says why', limitNote.includes('up to 5 captures'), limitNote);

  await frame.$$eval('[data-shot-remove]', (nodes) => nodes[0]?.click());
  await pause(250);
  const afterRemove = await frame.$$eval('[data-shot]', (nodes) => nodes.length);
  check('one can be removed', afterRemove === 4, `${afterRemove} left`);

  // --------------------------------------------------------------- crop area
  say('\ncrop area');
  await frame.$eval('[data-action="chat-circle"]', (node) => node.click());
  await pause(200);
  const cropPressed = await frame.$eval(
    '[data-action="chat-circle"]',
    (node) => node.getAttribute('aria-pressed') === 'true',
  );
  check('crop mode arms and conceals floating window', cropPressed);

  await page.mouse.move(450, 145);
  await page.mouse.down();
  await page.mouse.move(980, 390, { steps: 10 });
  await page.mouse.up();
  await pause(750);
  say(`  screenshot (crop captured): ${await shot('13b-crop-drag')}`);

  const afterCrop = await frame.$$eval('[data-shot]', (nodes) => nodes.length);
  const cropResetPressed = await frame.$eval(
    '[data-action="chat-circle"]',
    (node) => node.getAttribute('aria-pressed') === 'false',
  );
  check(
    'releasing drag captures immediately without an action bar',
    afterCrop === 5 && cropResetPressed,
    `${afterCrop} shots, armed=${cropResetPressed}`,
  );

  // pressing Escape while armed cancels cleanly without adding a shot
  await frame.$eval('[data-action="chat-circle"]', (node) => node.click());
  await pause(200);
  const escDiag = await page.evaluate(() => ({
    activeTag: document.activeElement?.tagName,
    activeId: document.activeElement?.id,
  }));
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  await page.keyboard.press('Escape');
  await pause(250);
  const escResetPressed = await frame.$eval(
    '[data-action="chat-circle"]',
    (node) => node.getAttribute('aria-pressed') === 'false',
  );
  const afterEscCount = await frame.$$eval('[data-shot]', (nodes) => nodes.length);
  check('escape cancels crop mode cleanly', escResetPressed && afterEscCount === 5, `${afterEscCount} shots ${JSON.stringify(escDiag)}`);

  await frame.$$eval('[data-shot-remove]', (nodes) => nodes[nodes.length - 1]?.click());
  await pause(200);

  // ----------------------------------------- autofill, borders, Tab & Undo
  say('\nautofill, transparent borders, tab acceptance & undo');
  const snapReply = await page.evaluate(() => window.__harnessSend({ type: 'snapshot-page' }));
  const fields = snapReply?.ok ? snapReply.snapshot.fields : [];
  const hasPassword = fields.some((f) => f.label.toLowerCase().includes('password'));
  const radioB = fields.find((f) => f.kind === 'radio' && f.label.includes('16:45'));
  const textField = fields.find((f) => f.kind === 'text' && f.label.toLowerCase().includes('working'));
  const selectField = fields.find((f) => f.kind === 'select');
  const editorField = fields.find((f) => f.kind === 'contenteditable');

  check(
    'dom snapshot indexes visible inputs, captures pageText, and excludes password fields',
    snapReply?.ok === true &&
      Boolean(radioB && textField && selectField && editorField) &&
      (snapReply.snapshot.pageText ?? '').includes('180 km') &&
      !hasPassword,
    `${fields.length} fields, password excluded=${!hasPassword}`,
  );

  // Use full-page screenshot (never { clip } on :popover-open) and crop on OffscreenCanvas.
  const countAccentInForm = async () => {
    const clip = await page.evaluate(() => {
      const topEl = document.getElementById('answer-working').getBoundingClientRect();
      const bottomEl = document.getElementById('answer-notes').getBoundingClientRect();
      const x = Math.max(0, Math.floor(Math.min(topEl.left, bottomEl.left) - 12));
      const y = Math.max(0, Math.floor(topEl.top - 28));
      const right = Math.ceil(Math.max(topEl.right, bottomEl.right) + 12);
      const bottom = Math.ceil(bottomEl.bottom + 12);
      return { x, y, width: right - x, height: bottom - y };
    });
    const base64 = await page.screenshot({ encoding: 'base64' });
    return frame.evaluate(
      async ({ b64, region }) => {
        const bitmap = await createImageBitmap(
          await (await fetch(`data:image/png;base64,${b64}`)).blob(),
        );
        const canvas = new OffscreenCanvas(region.width, region.height);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(
          bitmap,
          region.x,
          region.y,
          region.width,
          region.height,
          0,
          0,
          region.width,
          region.height,
        );
        const { data } = ctx.getImageData(0, 0, region.width, region.height);
        let hits = 0;
        for (let i = 0; i < data.length; i += 4) {
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          if (r > 170 && g < 110 && b > 80 && r - g > 80) hits += 1;
        }
        return hits;
      },
      { b64: base64, region: clip },
    );
  };

  const plan = {
    snapshotId: snapReply.snapshot.snapshotId,
    actions: [
      { op: 'fill', index: textField.index, value: '180 / 72 = 2.5 h', label: 'Working' },
      { op: 'check', index: radioB.index, label: 'B — 16:45' },
      { op: 'select', index: selectField.index, value: 'h', label: 'Duration unit' },
      { op: 'fill', index: editorField.index, value: 'Arrives at 16:45.', label: 'Draft reply' },
    ],
  };

  await page.evaluate((p) => {
    return window.__harnessSend({
      type: 'set-suggestions',
      plan: p,
      style: { overlayOpacity: 0.85, tabToAccept: true, accent: '#d42675' },
      focusFirst: true,
    });
  }, plan);
  await pause(250);
  const autoFocusedVal = await page.evaluate(() => ({
    id: document.activeElement?.id ?? '',
    type: document.activeElement?.getAttribute('type') ?? '',
    value: document.activeElement?.getAttribute('value') ?? '',
  }));
  check(
    'focusFirst moves keyboard focus directly to the first target field in reading order',
    autoFocusedVal.type === 'radio' && autoFocusedVal.value === '16:45',
    JSON.stringify(autoFocusedVal),
  );
  const accentVisible = await countAccentInForm();
  check('suggestion borders render around target fields', accentVisible > 200, `${accentVisible} accent px`);
  say(`  screenshot (autofill borders): ${await shot('14-autofill-borders')}`);

  await page.evaluate(() => {
    return window.__harnessSend({
      type: 'update-suggestion-style',
      style: { overlayOpacity: 0, tabToAccept: true, accent: '#d42675' },
    });
  });
  await pause(250);
  const accentTransparent = await countAccentInForm();
  check('0% opacity makes borders completely transparent', accentTransparent === 0, `${accentTransparent} accent px`);

  // Synthetic untrusted Tab / Esc from page script must NEVER trigger fill or dismiss
  await page.evaluate(() => {
    const fakeTab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    window.dispatchEvent(fakeTab);
    const fakeEsc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    window.dispatchEvent(fakeEsc);
  });
  await pause(150);
  const afterSyntheticKeys = await page.evaluate(() => document.getElementById('answer-working').value);
  check('synthetic isTrusted=false Tab/Esc events do not fill the field', afterSyntheticKeys === '', JSON.stringify(afterSyntheticKeys));

  await page.focus('#answer-working');
  await page.keyboard.press('Tab');
  await pause(250);
  const afterFirstTab = await page.evaluate(() => ({
    working: document.getElementById('answer-working').value,
    radioChecked: document.querySelector('input[value="16:45"]').checked,
    events: [...window.__fieldEvents],
  }));
  check(
    'pressing Tab while focused fills that field even at 0% border opacity',
    afterFirstTab.working === '180 / 72 = 2.5 h' &&
      !afterFirstTab.radioChecked &&
      afterFirstTab.events.includes('answer-working:input') &&
      afterFirstTab.events.includes('answer-working:change'),
    JSON.stringify(afterFirstTab),
  );

  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  await page.keyboard.press('Tab');
  await pause(250);
  const afterUnfocusedTab = await page.evaluate(() => ({
    radioChecked: document.querySelector('input[value="16:45"]').checked,
    unit: document.getElementById('answer-unit').value,
    notes: document.getElementById('answer-notes').textContent.trim(),
  }));
  check(
    'unfocused Tab does not fill remaining fields (normal browser Tab)',
    !afterUnfocusedTab.radioChecked && afterUnfocusedTab.unit === '' && afterUnfocusedTab.notes === '',
    JSON.stringify(afterUnfocusedTab),
  );
  await page.evaluate(() => window.__harnessSend({ type: 'confirm-all-suggestions' }));
  await pause(600);
  const afterSecondTab = await page.evaluate(() => ({
    working: document.getElementById('answer-working').value,
    radioChecked: document.querySelector('input[value="16:45"]').checked,
    unit: document.getElementById('answer-unit').value,
    notes: document.getElementById('answer-notes').textContent.trim(),
    password: document.getElementById('secret-pass').value,
  }));
  check(
    'confirm-all fills remaining radio, select, and contenteditable cleanly',
    afterSecondTab.radioChecked &&
      afterSecondTab.unit === 'h' &&
      afterSecondTab.notes === 'Arrives at 16:45.' &&
      afterSecondTab.password === '',
    JSON.stringify(afterSecondTab),
  );

  const undo1 = await page.evaluate(() => window.__harnessSend({ type: 'undo-autofill' }));
  const undo2 = await page.evaluate(() => window.__harnessSend({ type: 'undo-autofill' }));
  await pause(200);
  const afterUndo = await page.evaluate(() => ({
    working: document.getElementById('answer-working').value,
    radioChecked: document.querySelector('input[value="16:45"]').checked,
    unit: document.getElementById('answer-unit').value,
    notes: document.getElementById('answer-notes').textContent.trim(),
  }));
  check(
    'undo restores all filled inputs, radio, select, and contenteditable',
    undo1?.ok === true &&
      undo2?.ok === true &&
      afterUndo.working === '' &&
      !afterUndo.radioChecked &&
      afterUndo.unit === '' &&
      afterUndo.notes === '',
    JSON.stringify(afterUndo),
  );

  // ------------------------------------------------------- composer
  say('\nchat composer');
  const rendered = await frame.evaluate(async (text) => {
    const area = document.querySelector('[data-chat-input]');
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      'value',
    ).set;
    setter.call(area, text);
    area.dispatchEvent(new Event('input', { bubbles: true }));
    return area.value.length;
  }, 'what is the arrival time?');
  check('the chat composer accepts input', rendered > 0);

  // ------------------------------------------------------- move and resize
  say('\nmoving and resizing');
  const boxBefore = await windowBox();

  const bar = await frame.$eval('[data-titlebar]', (node) => {
    const mark = node.querySelector('.mark');
    const mr = mark ? mark.getBoundingClientRect() : null;
    const gap = node.querySelector('.gap');
    const gr = gap ? gap.getBoundingClientRect() : null;
    const pick = mr && mr.width > 0 && mr.height > 0 ? mr : gr && gr.width > 0 && gr.height > 0 ? gr : node.getBoundingClientRect();
    return { x: pick.x + pick.width / 2, y: pick.y + pick.height / 2 };
  });
  const grabX = boxBefore.x + bar.x;
  const grabY = boxBefore.y + bar.y;

  await page.mouse.move(grabX, grabY);
  await page.mouse.down();
  await page.mouse.move(grabX + 4, grabY + 4, { steps: 2 });
  await page.mouse.move(grabX - 100, grabY + 80, { steps: 10 });
  await page.mouse.up();
  await pause(650);

  const boxAfter = await windowBox();
  const moved = {
    dx: Math.round(boxAfter.x - boxBefore.x),
    dy: Math.round(boxAfter.y - boxBefore.y),
  };
  check(
    'dragging the title bar moves the window',
    Math.abs(moved.dx + 100) <= 6 && Math.abs(moved.dy - 80) <= 6,
    `moved (${moved.dx}, ${moved.dy})`,
  );

  const corner = await frame.$eval('[data-resize]', (node) => {
    const rect = node.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  });
  const cornerX = boxAfter.x + corner.x;
  const cornerY = boxAfter.y + corner.y;
  await page.mouse.move(cornerX, cornerY);
  await page.mouse.down();
  await page.mouse.move(cornerX + 5, cornerY + 5, { steps: 2 });
  await page.mouse.move(cornerX + 90, cornerY + 70, { steps: 10 });
  await page.mouse.up();
  await pause(650);

  const sized = await windowBox();
  check(
    'dragging the corner resizes it',
    sized.width >= boxBefore.width + 55 && sized.height >= boxBefore.height + 55,
    `${Math.round(boxBefore.width)}×${Math.round(boxBefore.height)} -> ` +
      `${Math.round(sized.width)}×${Math.round(sized.height)}`,
  );
  say(`  screenshot (moved and resized): ${await shot('15-moved-and-resized')}`);

  // ----------------------------------------------------------------- hiding
  say('\nhiding and coming back');
  await frame.$eval('[data-close]', (node) => node.click());
  await pause(450);
  const flag = await page.evaluate(
    async () => (await chrome.storage.session.get('window-open'))['window-open'],
  );
  check('the close button marks the window closed', flag === false, String(flag));
  say(`  screenshot (hidden): ${await shot('17-hidden')}`);

  await page.evaluate(() => window.__harnessDeliver({ type: 'show-window' }));
  await pause(450);
  const reshown = await windowBox();
  check('the shortcut brings it back where it was', Boolean(reshown && reshown.width > 0));

  // --------------------------------------------------- re-inject, as on nav
  say('\nre-injection after a navigation');
  await page.goto(`${origin}/quiz`, { waitUntil: 'load' });
  await page.addScriptTag({ url: `${origin}/content.js` });
  await pause(400);
  await page.evaluate(() => window.__harnessDeliver({ type: 'show-window' }));
  await pause(1200);
  const reborn = page.frames().find((candidate) => candidate.url().startsWith(panelUrl));
  const afterNav = reborn ? await (await reborn.frameElement()).boundingBox() : null;
  const finalGeometry = await page.evaluate(
    async () => (await chrome.storage.local.get('geometry')).geometry,
  );
  const navVp = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
  const expectedNavX = finalGeometry
    ? finalGeometry.side === 'left'
      ? finalGeometry.dx
      : navVp.w - finalGeometry.dx - finalGeometry.w
    : -1;
  check('the window comes back on the new page', Boolean(afterNav));
  check(
    'in the position and size it was left',
    Boolean(
      afterNav &&
        finalGeometry &&
        Math.abs(afterNav.x - expectedNavX) <= 2 &&
        Math.abs(afterNav.width - finalGeometry.w) <= 2 &&
        Math.abs(afterNav.height - finalGeometry.h) <= 2,
    ),
    afterNav
      ? `${Math.round(afterNav.x)},${Math.round(afterNav.y)} ${Math.round(afterNav.width)}×${Math.round(afterNav.height)} (saved ${JSON.stringify(finalGeometry)})`
      : '',
  );
  await page.addScriptTag({ url: `${origin}/content.js` });
  await pause(300);
  const hosts = await page.evaluate(
    () => document.querySelectorAll('#tabwhisker-host').length,
  );
  check('injecting it twice leaves one window', hosts === 1, `${hosts} host elements`);

  // -------------------- window size, 8 edges, double click, reload, en/de
  say('\nwindow size rules: 8 edges, far moves, chrome resize, double click, reload, hint corner, en/de layouts');
  const sizeSeedMemory = {
    entries: {
      'self:first_name': { questionKey: 'self:first_name', displayLabel: 'first name', personScope: 'self', answers: [{ id: 'a_fn1', value: 'Louis', updatedAt: 100 }] },
      'self:last_name': { questionKey: 'self:last_name', displayLabel: 'last name', personScope: 'self', answers: [{ id: 'a_ln1', value: 'Camara', updatedAt: 100 }] },
      'self:email': { questionKey: 'self:email', displayLabel: 'email', personScope: 'self', answers: [{ id: 'a_em1', value: 'louis.camara@ecole.fr', updatedAt: 200 }] },
      'self:phone': { questionKey: 'self:phone', displayLabel: 'phone', personScope: 'self', answers: [{ id: 'a_ph1', value: '06 12 34 56 78', updatedAt: 100 }] },
      'self:city': { questionKey: 'self:city', displayLabel: 'city', personScope: 'self', answers: [{ id: 'a_ct1', value: 'Lille', updatedAt: 100 }] },
    },
    sitePreferences: {},
    ignoredSites: [],
  };
  {
    const sizePage = page;
    await sizePage.setViewport({ width: 1440, height: 900 });
    await sizePage.goto(`${origin}/quiz`, { waitUntil: 'load' });
    await sizePage.evaluate(() => {
      localStorage.clear();
      localStorage.setItem('local:consent', JSON.stringify({ version: 1, date: '2026-12-27T00:00:00.000Z' }));
    });
    await sizePage.addScriptTag({ url: `${origin}/content.js` });
    await pause(350);
    await sizePage.evaluate(() => window.__harnessDeliver({ type: 'show-window' }));
    await pause(900);

    const getSizeFrame = () =>
      sizePage.frames().find((candidate) => candidate.url().startsWith(panelUrl));
    const getWinBox = async () =>
      sizePage.evaluate(() => {
        const sr = window.__twPageShadows?.[window.__twPageShadows.length - 1];
        const r = sr?.querySelector('.window')?.getBoundingClientRect();
        return r ? { x: r.left, y: r.top, width: r.width, height: r.height, right: r.right, bottom: r.bottom } : null;
      });
    const assertInsideAndComposer = async (stepLabel, vpW, vpH) => {
      const f = getSizeFrame();
      const box = await getWinBox();
      const inner = f
        ? await f.evaluate(() => {
            const input = document.querySelector('[data-chat-input]')?.getBoundingClientRect();
            const send = document.querySelector('[data-chat-send]')?.getBoundingClientRect();
            return {
              scrollW: document.documentElement.scrollWidth,
              clientW: document.documentElement.clientWidth,
              scrollH: document.documentElement.scrollHeight,
              clientH: document.documentElement.clientHeight,
              inputOk: Boolean(input && input.height >= 20 && input.bottom <= window.innerHeight + 1),
              sendOk: Boolean(send && send.bottom <= window.innerHeight + 1 && send.right <= window.innerWidth + 1),
            };
          })
        : null;
      const ok = Boolean(
        box &&
          inner &&
          box.x >= 7 &&
          box.y >= 7 &&
          box.right <= vpW - 7 &&
          box.bottom <= vpH - 7 &&
          inner.inputOk &&
          inner.sendOk &&
          inner.scrollW <= inner.clientW + 1 &&
          inner.scrollH <= inner.clientH + 1,
      );
      check(
        stepLabel,
        ok,
        JSON.stringify({ box: box && { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.width), h: Math.round(box.height) }, vp: `${vpW}x${vpH}`, inner }),
      );
      return box;
    };

    // 1) Initial normal placement at 1440x900: top right, 400x666, 16px from right/top
    const initBox = await assertInsideAndComposer('normal placement at 1440x900 is top-right 400x666', 1440, 900);
    check(
      'normal box matches 27% width [400..460] and 74% height [520..760] top-right 16px',
      initBox &&
        Math.round(initBox.width) === 400 &&
        Math.round(initBox.height) === 666 &&
        Math.round(initBox.x) === 1024 &&
        Math.round(initBox.y) === 16,
      JSON.stringify(initBox),
    );

    // 2) Move to center with real mouse so all 8 edges have room
    const dragBar = async (dx, dy) => {
      const f = getSizeFrame();
      const b = await getWinBox();
      const bar = await f.$eval('[data-titlebar]', (el) => {
        const mark = el.querySelector('.mark');
        const mr = mark ? mark.getBoundingClientRect() : null;
        const gap = el.querySelector('.gap');
        const gr = gap ? gap.getBoundingClientRect() : null;
        const r = mr && mr.width > 0 && mr.height > 0 ? mr : gr && gr.width > 0 && gr.height > 0 ? gr : el.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      });
      const sx = b.x + bar.x;
      const sy = b.y + bar.y;
      await sizePage.mouse.move(sx, sy);
      await sizePage.mouse.down();
      await sizePage.mouse.move(sx + dx, sy + dy, { steps: 10 });
      await sizePage.mouse.up();
      await pause(120);
    };

    await dragBar(-520, 80);
    await assertInsideAndComposer('move toward center stays inside with composer visible', 1440, 900);

    // 3) Far moves in all 4 directions
    for (const [label, dx, dy] of [
      ['far move left', -1500, 0],
      ['far move right', 2000, 0],
      ['far move top', 0, -1500],
      ['far move bottom', 0, 1500],
    ]) {
      await dragBar(dx, dy);
      await assertInsideAndComposer(label, 1440, 900);
    }

    // 4) Switch to 1920x1080 and drag all 8 edges with real mouse (including past old MAX_SIZE 520x700)
    await sizePage.setViewport({ width: 1920, height: 1080 });
    await pause(250);
    // Position near middle (room on all 4 sides, including top > 120px so 'n' can grow)
    await dragBar(-800, -400);
    await dragBar(0, 180);
    const gripRect = async (edge) =>
      sizePage.evaluate((e) => {
        const sr = window.__twPageShadows?.[window.__twPageShadows.length - 1];
        const el = sr?.querySelector(`[data-resize-edge="${e}"]`);
        const r = el?.getBoundingClientRect();
        return r ? { x: r.left, y: r.top, w: r.width, h: r.height } : null;
      }, edge);
    const dragEdge = async (edge, dx, dy, useOutsideOffset = false) => {
      const g = await gripRect(edge);
      // Sample outside strip (near outer edge) when requested to prove O=6px works!
      const sx = useOutsideOffset
        ? edge.includes('w')
          ? g.x + 2
          : edge.includes('e')
            ? g.x + g.w - 2
            : g.x + g.w / 2
        : g.x + g.w / 2;
      const sy = useOutsideOffset
        ? edge.includes('n')
          ? g.y + 2
          : edge.includes('s')
            ? g.y + g.h - 2
            : g.y + g.h / 2
        : g.y + g.h / 2;
      await sizePage.mouse.move(sx, sy);
      await sizePage.mouse.down();
      await sizePage.mouse.move(sx + dx, sy + dy, { steps: 10 });
      await sizePage.mouse.up();
      await pause(120);
    };

    const edgeSteps = [
      ['e', 240, 0, true],
      ['s', 0, 120, true],
      ['w', -180, 0, true],
      ['n', 0, -90, true],
      ['ne', 60, -30, true],
      ['nw', -60, -30, true],
      ['se', 90, 50, true],
      ['sw', -50, 40, true],
    ];
    for (const [edge, dx, dy, outside] of edgeSteps) {
      const before = await getWinBox();
      await dragEdge(edge, dx, dy, outside);
      const after = await assertInsideAndComposer(`resize edge ${edge} (real mouse, outside grip)`, 1920, 1080);
      const rightFixed = !edge.includes('w') || Math.abs(after.right - before.right) <= 2;
      const leftFixed = !edge.includes('e') || Math.abs(after.x - before.x) <= 2;
      const bottomFixed = !edge.includes('n') || Math.abs(after.bottom - before.bottom) <= 2;
      const topFixed = !edge.includes('s') || Math.abs(after.y - before.y) <= 2;
      const changed =
        Math.abs(after.width - before.width) > 10 || Math.abs(after.height - before.height) > 10;
      check(
        `resize edge ${edge} changed size and kept opposite edge fixed`,
        changed && rightFixed && leftFixed && bottomFixed && topFixed,
        JSON.stringify({ before, after }),
      );
    }

    const bigBox = await getWinBox();
    check(
      'window grew past old MAX_SIZE (520x700) on 1920x1080',
      bigBox && bigBox.width > 520 && bigBox.height > 700,
      JSON.stringify(bigBox),
    );
    await sizePage.screenshot({ path: resolve(out, 'size-resize-8edges-1920x1080.png') });

    // Drag left edge way past viewport left (-2000px) -> stops cleanly at x=8
    const beforeWestClamp = await getWinBox();
    await dragEdge('w', -2000, 0, true);
    const afterWestClamp = await assertInsideAndComposer('far west resize stops at x=8', 1920, 1080);
    check(
      'far west resize stops at x=8 and keeps right edge fixed',
      Math.abs(afterWestClamp.x - 8) <= 1 && Math.abs(afterWestClamp.right - beforeWestClamp.right) <= 2,
      JSON.stringify({ beforeWestClamp, afterWestClamp }),
    );

    // 4b) Fast inward shrinks from right and bottom grips (pointer must not get swallowed by iframe)
    const fastShrinkEdge = async (edge, dx, dy, steps, stepDelayMs) => {
      const g = await gripRect(edge);
      const sx = g.x + g.w / 2;
      const sy = g.y + g.h / 2;
      await sizePage.mouse.move(sx, sy);
      await sizePage.mouse.down();
      for (let i = 1; i <= steps; i += 1) {
        await sizePage.mouse.move(sx + (dx * i) / steps, sy + (dy * i) / steps);
        await pause(stepDelayMs);
      }
      await sizePage.mouse.up();
      await pause(120);
    };

    const beforeFastRight = await getWinBox();
    await fastShrinkEdge('e', -200, 0, 20, 12);
    const afterFastRight = await assertInsideAndComposer('fast shrink right edge (200px in 20×12ms)', 1920, 1080);
    check(
      'fast shrink from right edge lowers width cleanly',
      afterFastRight.width <= beforeFastRight.width - 190,
      JSON.stringify({ beforeW: Math.round(beforeFastRight.width), afterW: Math.round(afterFastRight.width) }),
    );

    const beforeFastBottom = await getWinBox();
    await fastShrinkEdge('s', 0, -150, 12, 10);
    const afterFastBottom = await assertInsideAndComposer('fast shrink bottom edge (150px in 12×10ms)', 1920, 1080);
    check(
      'fast shrink from bottom edge lowers height by 150px (±2px)',
      Math.abs(beforeFastBottom.height - afterFastBottom.height - 150) <= 2,
      JSON.stringify({ beforeH: Math.round(beforeFastBottom.height), afterH: Math.round(afterFastBottom.height) }),
    );

    // After grip resize ends, iframe receives pointer events again (clicking composer focuses it)
    const afterGripBox = await getWinBox();
    const afterGripFrame = getSizeFrame();
    const composerPt = await afterGripFrame.$eval('[data-chat-input]', (el) => {
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    await sizePage.mouse.click(afterGripBox.x + 1 + composerPt.x, afterGripBox.y + 1 + composerPt.y);
    await pause(120);
    const composerFocused = await afterGripFrame.evaluate(
      () => document.activeElement === document.querySelector('[data-chat-input]'),
    );
    check('after grip resize ends, clicking composer focuses the iframe textarea', composerFocused);

    // 5) Place window on right at 1440x900, shrink Chrome -> stays on right, then restore
    await sizePage.setViewport({ width: 1440, height: 900 });
    await pause(250);
    // Resize smaller first via east/west edge to ~460x620, then move to right
    const bStart = await getWinBox();
    await dragEdge('w', Math.round(bStart.width - 460), 0, false);
    const bNarrow = await getWinBox();
    await dragEdge('s', 0, Math.round(620 - bNarrow.height), false);
    await dragBar(1200, -100);
    await pause(550);
    const rightBase = await assertInsideAndComposer('placed on right at 1440x900', 1440, 900);
    const rightDist = Math.round(1440 - rightBase.right);

    await sizePage.setViewport({ width: 1000, height: 900 });
    await pause(250);
    const at1000 = await assertInsideAndComposer('chrome narrower (1000x900) stays on right', 1000, 900);
    check(
      'right distance preserved when chrome goes from 1440 to 1000 wide',
      Math.abs(Math.round(1000 - at1000.right) - rightDist) <= 2,
      JSON.stringify({ rightDist, at1000RightDist: Math.round(1000 - at1000.right) }),
    );

    await sizePage.setViewport({ width: 1440, height: 420 });
    await pause(250);
    await assertInsideAndComposer('chrome short (1440x420) keeps composer visible', 1440, 420);
    await sizePage.screenshot({ path: resolve(out, 'size-1440x420-short.png') });

    await sizePage.setViewport({ width: 800, height: 600 });
    await pause(250);
    await assertInsideAndComposer('chrome 800x600 stays inside', 800, 600);

    await sizePage.setViewport({ width: 340, height: 400 });
    await pause(250);
    await assertInsideAndComposer('chrome 340x400 shrinks to page minus 16px', 340, 400);

    await sizePage.setViewport({ width: 1440, height: 900 });
    await pause(250);
    const afterRestore = await assertInsideAndComposer('chrome back to 1440x900 restores chosen size', 1440, 900);
    check(
      'restored width, height and right distance match before shrinking',
      Math.abs(afterRestore.width - rightBase.width) <= 2 &&
        Math.abs(afterRestore.height - rightBase.height) <= 2 &&
        Math.abs(Math.round(1440 - afterRestore.right) - rightDist) <= 2,
      JSON.stringify({ rightBase, afterRestore }),
    );

    // 6) Double click title bar -> full height, double click again -> back
    const dblClickBar = async () => {
      const f = getSizeFrame();
      const b = await getWinBox();
      const barPt = await f.$eval('[data-titlebar]', (el) => {
        const mark = el.querySelector('.mark');
        const mr = mark ? mark.getBoundingClientRect() : null;
        const gap = el.querySelector('.gap');
        const gr = gap ? gap.getBoundingClientRect() : null;
        const r = mr && mr.width > 0 && mr.height > 0 ? mr : gr && gr.width > 0 && gr.height > 0 ? gr : el.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      });
      await sizePage.mouse.click(b.x + barPt.x, b.y + barPt.y, { count: 2 });
      await pause(220);
    };
    const beforeDbl = await getWinBox();
    await dblClickBar();
    const afterDbl1 = await assertInsideAndComposer('double click takes full height', 1440, 900);
    check(
      'first double click stretches from y=8 to bottom-8',
      Math.abs(afterDbl1.y - 8) <= 1 && Math.abs(afterDbl1.height - (900 - 16)) <= 2,
      JSON.stringify(afterDbl1),
    );
    await dblClickBar();
    const afterDbl2 = await assertInsideAndComposer('second double click restores height', 1440, 900);
    check(
      'second double click restores prior y and height',
      Math.abs(afterDbl2.y - beforeDbl.y) <= 2 && Math.abs(afterDbl2.height - beforeDbl.height) <= 2,
      JSON.stringify({ beforeDbl, afterDbl2 }),
    );

    // 7) Wait for save and reload -> stays right-anchored inside viewport with composer visible
    await pause(550);
    await sizePage.reload({ waitUntil: 'load' });
    await sizePage.addScriptTag({ url: `${origin}/content.js` });
    await pause(350);
    await sizePage.evaluate(() => window.__harnessDeliver({ type: 'show-window' }));
    await pause(900);
    const afterReload = await assertInsideAndComposer('reload restores anchored window cleanly', 1440, 900);
    check(
      'reload preserves right-anchored size and position',
      Math.abs(afterReload.width - afterDbl2.width) <= 2 &&
        Math.abs(afterReload.height - afterDbl2.height) <= 2 &&
        Math.abs(afterReload.right - afterDbl2.right) <= 2,
      JSON.stringify({ afterDbl2, afterReload }),
    );

    // 8) Legacy x/y/width/height saved geometry is converted once to nearest-edge format
    await sizePage.evaluate(() => {
      localStorage.setItem('local:geometry', JSON.stringify({ x: 960, y: 24, width: 460, height: 620, opacity: 1 }));
    });
    await sizePage.reload({ waitUntil: 'load' });
    await sizePage.addScriptTag({ url: `${origin}/content.js` });
    await pause(500);
    const migrated = await sizePage.evaluate(() =>
      JSON.parse(localStorage.getItem('local:geometry') || 'null'),
    );
    check(
      'legacy saved geometry converts once to anchored nearest-edge format',
      migrated && migrated.side === 'right' && migrated.dx === 20 && migrated.edge === 'top' && migrated.dy === 24 && migrated.w === 460 && migrated.h === 620,
      JSON.stringify(migrated),
    );
  }

  // Proactive fill hint switches corner when window opens on the right & overlaps bottom-right
  {
    const hintWinPage = page;
    await hintWinPage.setViewport({ width: 900, height: 600 });
    await hintWinPage.goto(`${origin}/proactive-5`, { waitUntil: 'load' });
    await hintWinPage.evaluate((mem) => {
      localStorage.clear();
      localStorage.setItem('local:consent', JSON.stringify({ version: 1, date: '2026-12-27T00:00:00.000Z' }));
      localStorage.setItem('local:memory', JSON.stringify(mem));
      localStorage.setItem('local:geometry', JSON.stringify({ side: 'right', dx: 16, edge: 'bottom', dy: 16, w: 400, h: 520 }));
    }, sizeSeedMemory);
    await hintWinPage.addScriptTag({ url: `${origin}/content.js` });
    await pause(900);
    const beforeOpen = await hintWinPage.evaluate(() => {
      const sr = window.__twPageShadows?.[window.__twPageShadows.length - 1];
      const h = sr?.querySelector('[data-cat-hint]');
      return { on: h?.dataset.on ?? null, corner: h?.dataset.corner ?? 'right' };
    });
    await hintWinPage.evaluate(() => window.__harnessDeliver({ type: 'show-window' }));
    await pause(350);
    const afterOpen = await hintWinPage.evaluate(() => {
      const sr = window.__twPageShadows?.[window.__twPageShadows.length - 1];
      const h = sr?.querySelector('[data-cat-hint]');
      return { on: h?.dataset.on ?? null, corner: h?.dataset.corner ?? 'right' };
    });
    check(
      'proactive fill hint switches from right to left when window opens on the right corner',
      beforeOpen.on === 'true' && beforeOpen.corner === 'right' && afterOpen.on === 'true' && afterOpen.corner === 'left',
      JSON.stringify({ beforeOpen, afterOpen }),
    );
  }

  // -------------------------------------- exact sizes: 320x360, 400x660, 1100x800 (chat & settings, en & de)
  say('\nresponsive sizes: 320×360, 400×660, 1100×800 in chat and settings (en & de)');
  const testResponsiveSize = async (w, h, view, langCode, shotName) => {
    const vpW = Math.max(1200, w + 40);
    const vpH = Math.max(900, h + 40);
    await page.setViewport({ width: vpW, height: vpH });
    await page.goto(`${origin}/quiz`, { waitUntil: 'load' });
    await page.evaluate(
      ({ geom, lang, mem }) => {
        localStorage.removeItem('session:tab-session:1');
        localStorage.setItem('local:consent', JSON.stringify({ version: 1, date: '2026-12-27T00:00:00.000Z' }));
        localStorage.setItem('local:geometry', JSON.stringify(geom));
        localStorage.setItem('local:memory', JSON.stringify(mem));
        localStorage.setItem('local:settings', JSON.stringify({ uiLanguage: lang, autofillMode: 'suggest' }));
      },
      {
        geom: { side: 'right', dx: 16, edge: 'top', dy: 16, w, h },
        lang: langCode,
        mem: sizeSeedMemory,
      },
    );
    await page.addScriptTag({ url: `${origin}/content.js` });
    await pause(350);
    await page.evaluate(() => window.__harnessDeliver({ type: 'show-window' }));
    await pause(800);
    const sizedFrame = page.frames().find((candidate) => candidate.url().startsWith(panelUrl));
    if (view === 'settings') {
      await sizedFrame.$eval('[data-tab="settings"]', (el) => el.click());
      await pause(350);
      await sizedFrame.evaluate(() => {
        const sc = document.querySelector('[data-shortcuts-section]');
        if (sc) sc.open = true;
      });
      await pause(150);
    }
    const layout = sizedFrame
      ? await sizedFrame.evaluate(({ expectedW, expectedH, viewMode }) => {
          const docOverflowX =
            document.documentElement.scrollWidth > document.documentElement.clientWidth + 1;
          const docOverflowY =
            document.documentElement.scrollHeight > document.documentElement.clientHeight + 1;
          const bar = document.querySelector('[data-titlebar]')?.getBoundingClientRect();
          const name = document.querySelector('[data-brand-name]')?.getBoundingClientRect();
          const headerButtons = [...document.querySelectorAll('[data-titlebar] button')].map((el) =>
            el.getBoundingClientRect(),
          );
          const minBtnLeft = headerButtons.length
            ? Math.min(...headerButtons.map((r) => r.left))
            : window.innerWidth;
          const headerNoOverlap = Boolean(
            (expectedW <= 379 || (name && name.width > 0 && name.right <= minBtnLeft + 1)) &&
              headerButtons.every((r) => r.right <= window.innerWidth + 1),
          );
          let viewOk = false;
          let colOk = true;
          let emptyCompactOk = true;
          let innerOverflow = null;
          if (viewMode === 'chat') {
            const input = document.querySelector('[data-chat-input]')?.getBoundingClientRect();
            const send = document.querySelector('[data-chat-send]')?.getBoundingClientRect();
            viewOk = Boolean(
              input &&
                send &&
                input.height >= 20 &&
                send.width >= 28 &&
                send.bottom <= window.innerHeight + 1 &&
                send.right <= window.innerWidth + 1,
            );
            const col = document.querySelector('#panel-chat .col')?.getBoundingClientRect();
            if (expectedW >= 620 && col) {
              const leftGap = col.left;
              const rightGap = window.innerWidth - col.right;
              colOk = col.width <= 641 && Math.abs(leftGap - rightGap) <= 3;
            }
            if (expectedH <= 430) {
              const soft = document.querySelector('.here .soft');
              if (soft) emptyCompactOk = getComputedStyle(soft).display === 'none';
            }
          } else {
            const scroller = document.querySelector('[data-settings]');
            innerOverflow = scroller
              ? { sw: scroller.scrollWidth, cw: scroller.clientWidth }
              : null;
            viewOk = Boolean(scroller && scroller.scrollWidth <= scroller.clientWidth + 1);
            const col = document.querySelector('[data-settings] .col')?.getBoundingClientRect();
            if (expectedW >= 620 && col) {
              const scrollerRect = scroller.getBoundingClientRect();
              const leftGap = col.left - scrollerRect.left;
              const rightGap = scrollerRect.left + scroller.clientWidth - col.right;
              colOk = col.width <= 641 && Math.abs(leftGap - rightGap) <= 4;
            }
          }
          return {
            docOverflowX,
            docOverflowY,
            innerW: window.innerWidth,
            innerH: window.innerHeight,
            expectedW,
            expectedH,
            barOk: Boolean(bar && bar.height > 0 && bar.right <= window.innerWidth + 1),
            headerNoOverlap,
            viewOk,
            colOk,
            emptyCompactOk,
            innerOverflow,
          };
        }, { expectedW: w, expectedH: h, viewMode: view })
      : null;
    check(
      `layout ${w}×${h} (${view}, ${langCode}): no overflow, composer/settings fit, col centered >620`,
      Boolean(
        layout &&
          Math.abs(layout.innerW - w) <= 3 &&
          Math.abs(layout.innerH - h) <= 3 &&
          !layout.docOverflowX &&
          !layout.docOverflowY &&
          layout.barOk &&
          layout.headerNoOverlap &&
          layout.viewOk &&
          layout.colOk &&
          layout.emptyCompactOk,
      ),
      JSON.stringify(layout),
    );
    const frameEl = await sizedFrame?.frameElement();
    if (frameEl) {
      const box = await frameEl.boundingBox();
      await page.screenshot({
        path: resolve(out, `${shotName}.png`),
        clip: {
          x: Math.max(0, Math.floor(box.x - 10)),
          y: Math.max(0, Math.floor(box.y - 10)),
          width: Math.min(vpW - Math.max(0, Math.floor(box.x - 10)), Math.ceil(box.width + 20)),
          height: Math.min(vpH - Math.max(0, Math.floor(box.y - 10)), Math.ceil(box.height + 20)),
        },
      });
    }
    say(`  screenshot (${w}x${h} ${view} ${langCode}): ${shotName}.png`);
  };

  for (const [w, h] of [[320, 360], [400, 660], [1100, 800]]) {
    for (const view of ['chat', 'settings']) {
      for (const langCode of ['en', 'de']) {
        await testResponsiveSize(w, h, view, langCode, `size-${w}x${h}-${view}-${langCode}`);
      }
    }
  }
  await page.evaluate(() => {
    localStorage.removeItem('session:tab-session:1');
    localStorage.setItem('local:settings', JSON.stringify({ uiLanguage: 'en', autofillMode: 'suggest' }));
  });
  await page.setViewport({ width: 1280, height: 860 });

  // ------------------------------------------------ stage 1: memory & traps
  say('\nstage 1: memory, 4 ready · 1 unknown, 4 phone traps & cross-origin iframe');
  await page.goto(`${origin}/apply`, { waitUntil: 'load' });
  await page.evaluate(() => {
    localStorage.setItem('local:site-cache', JSON.stringify({ stale: { siteKey: 'stale', rules: {} } }));
    localStorage.setItem('local:geometry', JSON.stringify({ x: 24, y: 24, width: 460, height: 620, opacity: 1 }));
    localStorage.removeItem('local:memory');
  });
  await page.addScriptTag({ url: `${origin}/content.js` });
  await pause(350);
  await page.evaluate(() => window.__harnessDeliver({ type: 'show-window' }));
  await pause(900);
  const applyFrame = page.frames().find((candidate) => candidate.url().startsWith(panelUrl));
  check('mini-form appears on empty memory before filling basics', Boolean(await applyFrame.$('[data-memory-welcome]')));

  // Fill mini-form with 5 basics (first name, last name, email, phone, city) -> summary appears, old site-cache erased
  await applyFrame.evaluate(() => {
    const setVal = (sel, val) => {
      const el = document.querySelector(sel);
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(el, val);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    setVal('[data-basics-first-name]', 'Louis');
    setVal('[data-basics-last-name]', 'Camara');
    setVal('[data-basics-email]', 'louis.camara@ecole.fr');
    setVal('[data-basics-phone]', '06 12 34 56 78');
    setVal('[data-basics-city]', 'lille');
  });
  await pause(150);
  await applyFrame.$eval('[data-action="save-basics"]', (btn) => btn.click());
  await pause(350);
  const afterBasics = await applyFrame.evaluate(() => ({
    hasSummary: !document.querySelector('[data-memory-welcome]'),
    summaryText: document.querySelector('[data-field-state]')?.textContent?.trim() ?? '',
  }));
  const staleCacheLeft = await page.evaluate(() => localStorage.getItem('local:site-cache'));
  check(
    'saving basics closes mini-form, shows ask field count, and erases old site-cache',
    afterBasics.hasSummary && staleCacheLeft === null,
    JSON.stringify({ ...afterBasics, staleCacheLeft }),
  );

  // Trigger memory fill while floating window sits DIRECTLY on top of the form!
  await runMemoryFillInPage(page);
  await pause(500);
  const fillResult = await applyFrame.evaluate(() => ({
    status: document.querySelector('[data-autofill-status]')?.textContent?.trim() ?? '',
    applyBtn: document.querySelector('[data-action="apply-autofill"]')?.textContent?.trim() ?? '',
    fillRestBtn: Boolean(document.querySelector('[data-action="fill-rest-with-ai"]')),
  }));
  const trapCheck = await page.evaluate(() => {
    const fakeHostStillThere = [...document.querySelectorAll('#tabwhisker-host')].some((el) =>
      el.classList.contains('trap-cover'),
    );
    return {
      fakeHostStillThere,
      hidden: document.getElementById('trap-hidden').value,
      transparent: document.getElementById('trap-transparent').value,
      offpage: document.getElementById('trap-offpage').value,
      covered: document.getElementById('trap-covered').value,
      why: document.getElementById('f-why').value,
    };
  });
  say(`  screenshot (stage 1 memory ready over form): ${await shot('20-stage1-memory-ready-dark')}`);
  check(
    'fill finds 4 fields under our floating window + 1 below fold (5 ready, 1 unknown.), keeps fake #tabwhisker-host intact, leaves 4 traps & motivation empty',
    fillResult.status === '5 ready, 1 unknown.' &&
      !fillResult.fillRestBtn &&
      trapCheck.fakeHostStillThere &&
      trapCheck.hidden === '' &&
      trapCheck.transparent === '' &&
      trapCheck.offpage === '' &&
      trapCheck.covered === '' &&
      trapCheck.why === '',
    JSON.stringify({ fillResult, trapCheck }),
  );

  // Verify clicking Apply fills visible fields (including below the fold) and keeps all 4 traps empty!
  await applyFrame.$eval('[data-action="apply-autofill"]', (btn) => btn.click());
  await pause(500);
  const afterApply = await page.evaluate(() => ({
    name: document.getElementById('f-name').value,
    email: document.getElementById('f-email').value,
    phone: document.getElementById('f-phone').value,
    city: document.getElementById('f-city').value,
    cityBelow: document.getElementById('f-city-below').value,
    why: document.getElementById('f-why').value,
    hidden: document.getElementById('trap-hidden').value,
    transparent: document.getElementById('trap-transparent').value,
    offpage: document.getElementById('trap-offpage').value,
    covered: document.getElementById('trap-covered').value,
  }));
  check(
    'applying fills real visible fields (including below fold) and keeps all 4 phone traps (incl. fake #tabwhisker-host) empty',
    afterApply.name === 'Louis Camara' &&
      afterApply.email === 'louis.camara@ecole.fr' &&
      afterApply.phone === '06 12 34 56 78' &&
      afterApply.city === 'lille' &&
      afterApply.cityBelow === 'lille' &&
      afterApply.why === '' &&
      afterApply.hidden === '' &&
      afterApply.transparent === '' &&
      afterApply.offpage === '' &&
      afterApply.covered === '',
    JSON.stringify(afterApply),
  );

  // Light mode screenshot of Stage 1 memory summary
  await togglePanelTheme(applyFrame, 'light');
  say(`  screenshot (stage 1 memory applied light): ${await shot('21-stage1-memory-applied-light')}`);

  // Real French application form: prénom *, nom *, email, téléphone, ville, téléphone du garant, motivation
  // Also test with an AI key configured so we verify `fill the rest with ai` stays visible AFTER clicking `fill 5`!
  await page.goto(`${origin}/fr-apply`, { waitUntil: 'load' });
  await page.evaluate(() => {
    localStorage.setItem('local:settings', JSON.stringify({ provider: 'openai', autofillMode: 'suggest' }));
    localStorage.setItem('local:keys', JSON.stringify({ openai: 'sk-test-12345678901234567890' }));
  });
  await page.addScriptTag({ url: `${origin}/content.js` });
  await pause(350);
  await page.evaluate(() => window.__harnessDeliver({ type: 'show-window' }));
  await pause(900);
  const frFrame = page.frames().find((candidate) => candidate.url().startsWith(panelUrl));
  await runMemoryFillInPage(page);
  const frBeforeApply = await frFrame.evaluate(() => ({
    status: document.querySelector('[data-autofill-status]')?.textContent?.trim() ?? '',
    applyBtn: document.querySelector('[data-action="apply-autofill"]')?.textContent?.trim() ?? '',
    hasFillRest: Boolean(document.querySelector('[data-action="fill-rest-with-ai"]')),
  }));
  await frFrame.$eval('[data-action="apply-autofill"]', (btn) => btn.click());
  await pause(500);
  const frAfterApply = await frFrame.evaluate(() => ({
    hasFillRestAfter: Boolean(document.querySelector('[data-action="fill-rest-with-ai"]')),
    statusAfter: document.querySelector('[data-autofill-status]')?.textContent?.trim() ?? '',
  }));
  const frValues = await page.evaluate(() => ({
    first: document.getElementById('fr-first').value,
    last: document.getElementById('fr-last').value,
    email: document.getElementById('fr-email').value,
    phone: document.getElementById('fr-phone').value,
    city: document.getElementById('fr-city').value,
    guarantorPhone: document.getElementById('fr-guarantor-phone').value,
    why: document.getElementById('fr-why').value,
  }));
  check(
    'real french form fills Louis / Camara / email / phone / city, leaves guarantor & motivation empty, and keeps fill-rest-with-ai visible after apply',
    frBeforeApply.status === '5 ready, 2 unknown.' &&
      frBeforeApply.hasFillRest &&
      frAfterApply.hasFillRestAfter &&
      frValues.first === 'Louis' &&
      frValues.last === 'Camara' &&
      frValues.email === 'louis.camara@ecole.fr' &&
      frValues.phone === '06 12 34 56 78' &&
      frValues.city === 'lille' &&
      frValues.guarantorPhone === '' &&
      frValues.why === '',
    JSON.stringify({ frBeforeApply, frAfterApply, frValues }),
  );
  // Restore clean no-key default after test
  await page.evaluate(() => {
    localStorage.removeItem('local:settings');
    localStorage.removeItem('local:keys');
  });

  // Cross-origin iframe smoke test (captures & fills form inside iframe from another origin)
  await page.goto(`${origin}/iframe-host`, { waitUntil: 'load' });
  await pause(400);
  const extFrame = page.frames().find((candidate) => candidate.url().startsWith(`${iframeOrigin}/iframe-form`));
  check('cross-origin iframe loads from second origin', Boolean(extFrame));
  if (extFrame) {
    await extFrame.evaluate(shim);
    await extFrame.evaluate(() => {
      localStorage.setItem('local:consent', JSON.stringify({ version: 1, date: '2026-12-27T00:00:00.000Z' }));
    });
    await extFrame.addScriptTag({ url: `${iframeOrigin}/content.js` });
    await pause(300);
    const iframeResult = await extFrame.evaluate(async () => {
      const snapReply = await window.__harnessDeliver({ type: 'snapshot-page', scope: 'page' });
      const fields = snapReply?.ok ? snapReply.snapshot.fields : [];
      const nameF = fields.find((f) => f.label.toLowerCase().includes('name'));
      const emailF = fields.find((f) => f.label.toLowerCase().includes('email'));
      const phoneF = fields.find((f) => f.label.toLowerCase().includes('phone'));
      if (!nameF || !emailF || !phoneF) return { ok: false, count: fields.length };
      const applyReply = await window.__harnessDeliver({
        type: 'apply-autofill',
        plan: {
          snapshotId: snapReply.snapshot.snapshotId,
          actions: [
            { op: 'fill', index: nameF.index, value: 'lea martin', label: nameF.label },
            { op: 'fill', index: emailF.index, value: 'lea.martin@ecole.fr', label: emailF.label },
            { op: 'fill', index: phoneF.index, value: '06 12 34 56 78', label: phoneF.label },
          ],
        },
        source: 'memory',
      });
      return {
        ok: true,
        appliedCount: applyReply?.appliedCount ?? 0,
        name: document.getElementById('if-name').value,
        email: document.getElementById('if-email').value,
        phone: document.getElementById('if-phone').value,
      };
    });
    check(
      'cross-origin iframe snapshot and fill work on external form',
      iframeResult.ok === true &&
        iframeResult.appliedCount === 3 &&
        iframeResult.name === 'lea martin' &&
        iframeResult.email === 'lea.martin@ecole.fr' &&
        iframeResult.phone === '06 12 34 56 78',
      JSON.stringify(iframeResult),
    );
  }

  // ------------------------------------------------ stage 2: the cat & bubble
  say('\nstage 2: the cat, single tab, chip, undo, long answer, remember bubble & light outline');
  const stage2Page = await browser.newPage();
  stage2Page.on('pageerror', (error) => problems.push(`stage2 page error: ${error.message}`));
  stage2Page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`stage2 console: ${message.text()}`);
  });
  await stage2Page.evaluateOnNewDocument(() => {
    window.__twClosedShadows = [];
    const origAttach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const sr = origAttach.call(this, init);
      if (this.id === 'tabwhisker-host') window.__twClosedShadows.push(sr);
      return sr;
    };
  });
  await stage2Page.evaluateOnNewDocument(shim);

  const longMotivation =
    'i love building fast browser tools with typescript and clean tests because students should never retype the same application answers thirty times.';
  const seedMemory = {
    entries: {
      'self:first_name': {
        questionKey: 'self:first_name',
        displayLabel: 'first name',
        personScope: 'self',
        answers: [{ id: 'a_fn1', value: 'Louis', updatedAt: 100 }],
      },
      'self:last_name': {
        questionKey: 'self:last_name',
        displayLabel: 'last name',
        personScope: 'self',
        answers: [{ id: 'a_ln1', value: 'Camara', updatedAt: 100 }],
      },
      'self:email': {
        questionKey: 'self:email',
        displayLabel: 'email',
        personScope: 'self',
        answers: [
          { id: 'a_em2', value: 'louis.camara@ecole.fr', updatedAt: 200 },
          { id: 'a_em1', value: 'louis.perso@mail.fr', updatedAt: 100 },
        ],
      },
      'self:phone': {
        questionKey: 'self:phone',
        displayLabel: 'phone',
        personScope: 'self',
        answers: [{ id: 'a_ph1', value: '06 12 34 56 78', updatedAt: 100 }],
      },
      'self:city': {
        questionKey: 'self:city',
        displayLabel: 'city',
        personScope: 'self',
        answers: [{ id: 'a_ct1', value: 'Lille', updatedAt: 100 }],
      },
      'self:why do you want to join us': {
        questionKey: 'self:why do you want to join us',
        displayLabel: 'why do you want to join us',
        personScope: 'self',
        answers: [{ id: 'a_lg1', value: longMotivation, sourceDomain: 'acme.fr', updatedAt: 100 }],
      },
    },
    sitePreferences: {},
    ignoredSites: [],
  };

  await stage2Page.goto(`${origin}/cat-light`, { waitUntil: 'load' });
  await stage2Page.evaluate((mem) => {
    localStorage.setItem('local:memory', JSON.stringify(mem));
    localStorage.setItem('local:settings', JSON.stringify({ theme: 'light', autofillMode: 'suggest', catProactive: false, uiLanguage: 'en' }));
    localStorage.removeItem('session:pending-remember:1');
    localStorage.removeItem('session:filled-values:1');
    window.__memReads = 0;
    const origGet = chrome.storage.local.get.bind(chrome.storage.local);
    chrome.storage.local.get = (keys) => {
      if (keys === 'memory' || (Array.isArray(keys) && keys.includes('memory'))) {
        window.__memReads += 1;
      }
      return origGet(keys);
    };
  }, seedMemory);
  await stage2Page.addScriptTag({ url: `${origin}/content.js` });
  await pause(300);

  const idleCheck = await stage2Page.evaluate(() => {
    const sr = window.__twClosedShadows[0];
    return {
      memReads: window.__memReads,
      hasCatSvg: Boolean(sr?.querySelector('.tw-cat-svg')),
      hasBubble: Boolean(sr?.querySelector('[data-remember-bubble]')),
    };
  });
  check(
    'speed: before first click, zero memory read, zero cat SVG, zero bubble',
    idleCheck.memReads === 0 && !idleCheck.hasCatSvg && !idleCheck.hasBubble,
    JSON.stringify(idleCheck),
  );

  // Click email field -> capture 4 entrance frames (0..120ms), then wait for settled peek!
  await stage2Page.click('#c-email');
  const enterTimes = [0, 40, 80, 120];
  let prevEnter = 0;
  for (let i = 0; i < enterTimes.length; i += 1) {
    const tMs = enterTimes[i];
    if (tMs > prevEnter) await pause(tMs - prevEnter);
    prevEnter = tMs;
    await stage2Page.screenshot({
      path: resolve(out, `4${i}-enter-${String(tMs).padStart(3, '0')}ms.png`),
      clip: { x: 0, y: 80, width: 540, height: 150 },
    });
  }
  say('  captured 4 entrance frames (40-enter-000ms..43-enter-120ms)');
  await pause(220);
  const peekCheck = await stage2Page.evaluate(() => {
    const sr = window.__twClosedShadows[0];
    const svg = sr?.querySelector('.tw-cat-svg');
    const wrap = sr?.querySelector('.tw-cat-instance');
    const chip = sr?.querySelector('[data-cat-chip]');
    const ghost = sr?.querySelector('[data-cat-ghost]');
    const input = document.getElementById('c-email');
    return {
      hasSvg: Boolean(svg),
      hasAlwaysOutline: Boolean(svg?.querySelector('.tw-cat-outline')),
      pointerEvents: wrap ? getComputedStyle(wrap).pointerEvents : null,
      chipText: chip?.textContent?.trim() ?? '',
      ghostText: ghost?.textContent?.trim() ?? '',
      placeholderWhilePeek: input.placeholder,
      width: svg?.getAttribute('width'),
      height: svg?.getAttribute('height'),
    };
  });
  await stage2Page.screenshot({ path: resolve(out, '22-stage2-cat-out-light.png') });
  say(`  screenshot (stage 2 cat out light): ${resolve(out, '22-stage2-cat-out-light.png')}`);
  check(
    'cat peeks over empty field with exact 78x32 SVG, always-on outline, 1/2 chip, hidden placeholder, and pointer-events: none',
    peekCheck.hasSvg &&
      peekCheck.hasAlwaysOutline &&
      peekCheck.width === '78' &&
      peekCheck.height === '32' &&
      peekCheck.pointerEvents === 'none' &&
      peekCheck.chipText === '1/2' &&
      peekCheck.ghostText === 'louis.camara@ecole.fr' &&
      peekCheck.placeholderWhilePeek === '',
    JSON.stringify(peekCheck),
  );

  // Click 1/2 chip via real mouse click -> switches to 2/2 without losing focus!
  const chipBox = await stage2Page.evaluate(() => {
    const chip = window.__twClosedShadows[0]?.querySelector('[data-cat-chip]');
    if (!chip) return null;
    const r = chip.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  if (chipBox) await stage2Page.mouse.click(chipBox.x, chipBox.y);
  await pause(120);
  const afterChip = await stage2Page.evaluate(() => ({
    focusedId: document.activeElement?.id,
    chipText: window.__twClosedShadows[0]?.querySelector('[data-cat-chip]')?.textContent?.trim() ?? '',
    ghostText: window.__twClosedShadows[0]?.querySelector('[data-cat-ghost]')?.textContent?.trim() ?? '',
  }));
  check(
    'clicking 1/2 chip switches answer to 2/2 without losing field focus',
    afterChip.focusedId === 'c-email' &&
      afterChip.chipText === '2/2' &&
      afterChip.ghostText === 'louis.perso@mail.fr',
    JSON.stringify(afterChip),
  );

  // Fake synthetic Tab (isTrusted: false) must do NOTHING
  await stage2Page.evaluate(() => {
    document.getElementById('c-email').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }),
    );
  });
  await pause(80);
  const fakeTabVal = await stage2Page.evaluate(() => document.getElementById('c-email').value);
  check('fake synthetic Tab (isTrusted: false) does nothing', fakeTabVal === '', fakeTabVal);

  // Real Tab fills email and lets browser advance focus naturally to #c-phone!
  // Point 6: capture 8 screenshots between 0 and 400 ms after Tab to inspect paw UP, paw DOWN,
  // old cat sliding back down behind edge while the next cat slides up independently!
  await stage2Page.keyboard.press('Tab');
  const frameTimes = [0, 50, 100, 150, 200, 260, 320, 400];
  let prevTime = 0;
  let concurrentCatsSeen = 0;
  for (let i = 0; i < frameTimes.length; i += 1) {
    const targetMs = frameTimes[i];
    if (targetMs > prevTime) await pause(targetMs - prevTime);
    prevTime = targetMs;
    const countNow = await stage2Page.evaluate(
      () => window.__twClosedShadows[0]?.querySelectorAll('.tw-cat-instance').length ?? 0,
    );
    if (countNow >= 2) concurrentCatsSeen = Math.max(concurrentCatsSeen, countNow);
    await stage2Page.screenshot({
      path: resolve(out, `3${i}-paw-${String(targetMs).padStart(3, '0')}ms.png`),
      clip: { x: 0, y: 80, width: 540, height: 260 },
    });
  }
  say(`  captured 8 paw-tap frames (30-paw-000ms..37-paw-400ms), max concurrent cats: ${concurrentCatsSeen}`);
  const afterEmailTab = await stage2Page.evaluate(() => ({
    email: document.getElementById('c-email').value,
    emailPlaceholder: document.getElementById('c-email').placeholder,
    focusedId: document.activeElement?.id,
    hasPhoneCat: Boolean(window.__twClosedShadows[0]?.querySelector('.tw-cat-svg')),
  }));
  check(
    'real Tab fills email, restores placeholder verbatim, plays independent paw-tap alongside next cat, and advances focus to phone naturally',
    afterEmailTab.email === 'louis.perso@mail.fr' &&
      afterEmailTab.emailPlaceholder === 'ex: jean@mail.fr' &&
      afterEmailTab.focusedId === 'c-phone' &&
      afterEmailTab.hasPhoneCat &&
      concurrentCatsSeen >= 2,
    JSON.stringify({ ...afterEmailTab, concurrentCatsSeen }),
  );

  // Real Tab fills phone -> IMMEDIATELY ask get-filled-values (0 ms wait, override #3!)
  await stage2Page.keyboard.press('Tab');
  const instantPrivacy = await stage2Page.evaluate(async () => {
    const reply = await chrome.runtime.sendMessage({ type: 'get-filled-values' });
    return {
      phone: document.getElementById('c-phone').value,
      focusedId: document.activeElement?.id,
      filledMem: reply?.filled?.memory ?? [],
    };
  });
  await stage2Page.screenshot({ path: resolve(out, '23-stage2-field-filled.png') });
  say(`  screenshot (stage 2 field filled): ${resolve(out, '23-stage2-field-filled.png')}`);
  check(
    'override #3: phone filled by cat Tab is protected with 0 ms delay before AI request',
    instantPrivacy.phone === '06 12 34 56 78' &&
      instantPrivacy.focusedId === 'c-city' &&
      instantPrivacy.filledMem.some((r) => r.value === '06 12 34 56 78'),
    JSON.stringify(instantPrivacy),
  );

  // Smart Ctrl+Z right after Tab (nothing typed since) clears phone and returns focus to #c-phone!
  await stage2Page.keyboard.down('Control');
  await stage2Page.keyboard.press('z');
  await stage2Page.keyboard.up('Control');
  await pause(120);
  const afterCatUndo = await stage2Page.evaluate(() => ({
    phone: document.getElementById('c-phone').value,
    focusedId: document.activeElement?.id,
  }));
  check(
    'smart Ctrl+Z clears last cat-filled field and moves focus back to it',
    afterCatUndo.phone === '' && afterCatUndo.focusedId === 'c-phone',
    JSON.stringify(afterCatUndo),
  );

  // Esc hides cat and suppresses that field until reload
  await stage2Page.keyboard.press('Escape');
  await pause(80);
  await stage2Page.click('#c-city');
  await pause(180);
  await stage2Page.click('#c-phone');
  await pause(220);
  const afterEscReclick = await stage2Page.evaluate(() => ({
    hasCatOnSuppressed: Boolean(window.__twClosedShadows[0]?.querySelector('.tw-cat-svg')),
  }));
  check('Esc hides cat and suppresses that field until reload', !afterEscReclick.hasCatOnSuppressed);

  // Long answer (>100 chars): Tab fills full text, STAYS in textarea, shows written for acme.fr notice
  await stage2Page.click('#c-why');
  await pause(260);
  await stage2Page.keyboard.press('Tab');
  await pause(220);
  const longCheck = await stage2Page.evaluate(() => ({
    val: document.getElementById('c-why').value,
    focusedId: document.activeElement?.id,
    warning: window.__twClosedShadows[0]?.querySelector('[data-cat-warning]')?.textContent?.trim() ?? '',
  }));
  check(
    'long answer (>100 chars) fills full text, keeps focus in field, and shows written-for warning',
    longCheck.val === longMotivation &&
      longCheck.focusedId === 'c-why' &&
      longCheck.warning === 'written for acme.fr, check before sending',
    JSON.stringify(longCheck),
  );

  // Tiny field hides cat SVG
  await stage2Page.click('#tiny-city');
  await pause(220);
  const tinyCheck = await stage2Page.evaluate(() => ({
    hasSvg: Boolean(window.__twClosedShadows[0]?.querySelector('.tw-cat-svg')),
  }));
  check('tiny field hides the cat SVG', !tinyCheck.hasSvg);

  // Type unknown field + guarantor field -> blur -> ONE remember bubble appears (guarantor unchecked by default!)
  await stage2Page.click('#c-stack');
  await stage2Page.keyboard.type('typescript');
  await stage2Page.click('#c-garant');
  await stage2Page.keyboard.type('06 99 88 77 66');
  await stage2Page.click('h1');
  await pause(450);
  const bubbleClosed = await stage2Page.evaluate(() => ({
    pillText: window.__twClosedShadows[0]?.querySelector('[data-remember-toggle]')?.textContent?.trim() ?? '',
  }));
  // Click bubble pill via real mouse click to open checklist
  const pillBox = await stage2Page.evaluate(() => {
    const el = window.__twClosedShadows[0]?.querySelector('[data-remember-toggle]');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  if (pillBox) await stage2Page.mouse.click(pillBox.x, pillBox.y);
  await pause(180);
  const bubbleOpen = await stage2Page.evaluate(() => {
    const sr = window.__twClosedShadows[0];
    const cbs = [...(sr?.querySelectorAll('[data-remember-index]') ?? [])];
    return {
      hasCard: Boolean(sr?.querySelector('[data-remember-card]')),
      checkedStates: cbs.map((cb) => cb.checked),
      cardText: sr?.querySelector('[data-remember-card]')?.textContent ?? '',
      savedBeforeYes: Boolean(JSON.parse(localStorage.getItem('local:memory') || '{}').entries?.['self:favorite stack']),
    };
  });
  await stage2Page.screenshot({ path: resolve(out, '27-stage2-remember-bubble-open.png') });
  say(`  screenshot (stage 2 remember bubble open): ${resolve(out, '27-stage2-remember-bubble-open.png')}`);
  check(
    'remember bubble counts 2 answers, keeps guarantor unchecked by default, and saves nothing before yes',
    bubbleClosed.pillText.includes('remember 2 answers?') &&
      bubbleOpen.hasCard &&
      bubbleOpen.checkedStates[0] === true &&
      bubbleOpen.checkedStates[1] === false &&
      bubbleOpen.cardText.includes('someone else, unchecked by default') &&
      !bubbleOpen.savedBeforeYes,
    JSON.stringify({ bubbleClosed, bubbleOpen }),
  );

  // Field at very top edge shifts cat to side
  await stage2Page.goto(`${origin}/cat-top`, { waitUntil: 'load' });
  await stage2Page.addScriptTag({ url: `${origin}/content.js` });
  await pause(250);
  await stage2Page.click('#top-email');
  await pause(280);
  const topCatBox = await stage2Page.evaluate(() => {
    const wrap = window.__twClosedShadows[0]?.querySelector('.tw-cat-instance');
    const inp = document.getElementById('top-email').getBoundingClientRect();
    if (!wrap) return null;
    const wr = wrap.getBoundingClientRect();
    return { wrapLeft: wr.left, wrapTop: wr.top, inputRight: inp.right, inputBottom: inp.bottom };
  });
  await stage2Page.screenshot({ path: resolve(out, '24-stage2-cat-top-edge.png') });
  say(`  screenshot (stage 2 cat top edge): ${resolve(out, '24-stage2-cat-top-edge.png')}`);
  check(
    'field at very top edge shifts cat to the side (never below field)',
    Boolean(topCatBox && topCatBox.wrapLeft >= topCatBox.inputRight - 2 && topCatBox.wrapTop < topCatBox.inputBottom),
    JSON.stringify(topCatBox),
  );

  // Dark page screenshot
  await stage2Page.goto(`${origin}/cat-dark`, { waitUntil: 'load' });
  await stage2Page.addScriptTag({ url: `${origin}/content.js` });
  await pause(250);
  await stage2Page.click('#d-email');
  await pause(280);
  await stage2Page.screenshot({ path: resolve(out, '25-stage2-cat-out-dark.png') });
  say(`  screenshot (stage 2 cat out dark): ${resolve(out, '25-stage2-cat-out-dark.png')}`);

  // Override #5 & Point 5: DARK GRADIENT page while settings are in LIGHT mode -> always-on light outline!
  await stage2Page.goto(`${origin}/cat-black`, { waitUntil: 'load' });
  await stage2Page.evaluate(() => {
    localStorage.setItem('local:settings', JSON.stringify({ theme: 'light', autofillMode: 'suggest', uiLanguage: 'en' }));
  });
  await stage2Page.addScriptTag({ url: `${origin}/content.js` });
  await pause(250);
  await stage2Page.click('#b-email');
  await pause(280);
  const blackOutline = await stage2Page.evaluate(() => {
    const svg = window.__twClosedShadows[0]?.querySelector('.tw-cat-svg');
    return Boolean(svg?.querySelector('.tw-cat-outline'));
  });
  await stage2Page.screenshot({ path: resolve(out, '26-stage2-cat-black-page-light-settings.png') });
  say(`  screenshot (stage 2 dark gradient + light settings): ${resolve(out, '26-stage2-cat-black-page-light-settings.png')}`);
  check(
    'point 5: dark gradient page with settings in light mode shows always-on light outline around cat',
    blackOutline,
  );

  // Point 1 + Point 6: `prénom` under `rejoins notre entreprise` shows cat AND 5 fast Tab presses fill all 5 fields with 0 leftover cats!
  await stage2Page.goto(`${origin}/cat-org`, { waitUntil: 'load' });
  await stage2Page.addScriptTag({ url: `${origin}/content.js` });
  await pause(250);
  await stage2Page.click('#o-first');
  await pause(250);
  const prenomCat = await stage2Page.evaluate(() => ({
    hasSvg: Boolean(window.__twClosedShadows[0]?.querySelector('.tw-cat-svg')),
    ghost: window.__twClosedShadows[0]?.querySelector('[data-cat-ghost]')?.textContent?.trim() ?? '',
  }));
  check(
    'point 1: cat comes out on prénom under "rejoins notre entreprise"',
    prenomCat.hasSvg && prenomCat.ghost === 'Louis',
    JSON.stringify(prenomCat),
  );
  // 5 fast Tab presses in a row!
  for (let i = 0; i < 5; i += 1) {
    await stage2Page.keyboard.press('Tab');
    await pause(55);
  }
  await pause(500);
  const fiveFast = await stage2Page.evaluate(() => ({
    first: document.getElementById('o-first').value,
    last: document.getElementById('o-last').value,
    email: document.getElementById('o-email').value,
    phone: document.getElementById('o-phone').value,
    city: document.getElementById('o-city').value,
    leftoverCats: window.__twClosedShadows[0]?.querySelectorAll('.tw-cat-instance').length ?? 0,
  }));
  check(
    'point 6: 5 fast Tab presses fill all 5 fields (keeping site preference on email) and leave 0 cats behind',
    fiveFast.first === 'Louis' &&
      fiveFast.last === 'Camara' &&
      fiveFast.email === 'louis.perso@mail.fr' &&
      fiveFast.phone === '06 12 34 56 78' &&
      fiveFast.city === 'Lille' &&
      fiveFast.leftoverCats === 0,
    JSON.stringify(fiveFast),
  );

  // 4e point 1: typing école actuelle under "rejoins notre entreprise" shows the remember bubble!
  await stage2Page.evaluate(() => localStorage.removeItem('session:pending-remember:1'));
  await stage2Page.click('#o-school');
  await stage2Page.keyboard.type('Junia Lille');
  await stage2Page.click('h1');
  await pause(420);
  const orgBubble = await stage2Page.evaluate(
    () => window.__twClosedShadows[0]?.querySelector('[data-remember-toggle]')?.textContent?.trim() ?? '',
  );
  check(
    '4e point 1: typing école actuelle under "rejoins notre entreprise" triggers remember bubble',
    orgBubble.includes('remember 1 answer?'),
    orgBubble,
  );

  // 4e point 2: multi-step form "candidature : étape 2 sur 3" with NO name field shows bubble,
  // while "inscription à la newsletter" with only email stays silent!
  await stage2Page.goto(`${origin}/cat-step2`, { waitUntil: 'load' });
  await stage2Page.evaluate(() => localStorage.removeItem('session:pending-remember:1'));
  await stage2Page.addScriptTag({ url: `${origin}/content.js` });
  await pause(250);
  await stage2Page.click('#s2-school');
  await stage2Page.keyboard.type('Junia Lille');
  await stage2Page.click('#s2-why');
  await stage2Page.keyboard.type('je veux construire des outils utiles aux étudiants.');
  await stage2Page.click('h1');
  await pause(420);
  const step2Bubble = await stage2Page.evaluate(
    () => window.__twClosedShadows[0]?.querySelector('[data-remember-toggle]')?.textContent?.trim() ?? '',
  );
  check(
    '4e point 2: multi-step "candidature : étape 2 sur 3" offers school and motivation without name field',
    step2Bubble.includes('remember 2 answers?'),
    step2Bubble,
  );

  await stage2Page.goto(`${origin}/cat-newsletter`, { waitUntil: 'load' });
  await stage2Page.evaluate(() => localStorage.removeItem('session:pending-remember:1'));
  await stage2Page.addScriptTag({ url: `${origin}/content.js` });
  await pause(250);
  await stage2Page.click('#nl-email');
  await stage2Page.keyboard.type('nouveau@mail.fr');
  await stage2Page.click('h1');
  await pause(420);
  const newsBubble = await stage2Page.evaluate(
    () => Boolean(window.__twClosedShadows[0]?.querySelector('[data-remember-toggle]')),
  );
  check(
    '4e point 2: "inscription à la newsletter" with only email stays silent',
    !newsBubble,
  );

  // Point 3: Payment form with email + card number -> NO cat, NO grey text on email!
  await stage2Page.goto(`${origin}/cat-pay`, { waitUntil: 'load' });
  await stage2Page.addScriptTag({ url: `${origin}/content.js` });
  await pause(250);
  await stage2Page.click('#p-email');
  await pause(250);
  const payCheck = await stage2Page.evaluate(() => ({
    hasCat: Boolean(window.__twClosedShadows[0]?.querySelector('.tw-cat-svg')),
    hasGhost: Boolean(window.__twClosedShadows[0]?.querySelector('[data-cat-ghost]')),
  }));
  check(
    'point 3: payment form (email + card number) shows no cat and no grey text on email',
    !payCheck.hasCat && !payCheck.hasGhost,
    JSON.stringify(payCheck),
  );

  // Point 2: Non-application page with search / comment / message / promo / username -> NO bubble!
  await stage2Page.goto(`${origin}/cat-noise`, { waitUntil: 'load' });
  await stage2Page.evaluate(() => localStorage.removeItem('session:pending-remember:1'));
  await stage2Page.addScriptTag({ url: `${origin}/content.js` });
  await pause(250);
  for (const [sel, txt] of [
    ['#n-search-ta', 'meilleur ramen lille'],
    ['#n-search', 'chaussures 45'],
    ['#n-comment', 'trop bien cette video'],
    ['#n-message', 'salut ça va toi'],
    ['#n-promo', 'NOEL20'],
    ['#n-user', 'tilou'],
  ]) {
    await stage2Page.click(sel);
    await stage2Page.keyboard.type(txt);
  }
  await stage2Page.click('body');
  await pause(450);
  const noiseBubble = await stage2Page.evaluate(
    () => Boolean(window.__twClosedShadows[0]?.querySelector('[data-remember-toggle]')),
  );
  check(
    'point 2: typing in search, comment, message, promo, username shows no remember bubble',
    !noiseBubble,
  );

  // Reduced motion: cat renders without transition
  await stage2Page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await stage2Page.goto(`${origin}/cat-light`, { waitUntil: 'load' });
  await stage2Page.addScriptTag({ url: `${origin}/content.js` });
  await pause(250);
  await stage2Page.click('#c-email');
  await pause(120);
  const reducedMotion = await stage2Page.evaluate(() => {
    const mover = window.__twClosedShadows[0]?.querySelector('.tw-cat-body-mover');
    return mover ? getComputedStyle(mover).transitionProperty : null;
  });
  check('reduced motion renders cat statically with no transition', reducedMotion === 'none', String(reducedMotion));
  await stage2Page.close();

  // Blocked / quiz page: no cat, no bubble
  await page.goto(`${origin}/quiz`, { waitUntil: 'load' });
  await page.evaluate((mem) => {
    localStorage.setItem('local:memory', JSON.stringify(mem));
  }, seedMemory);
  await page.evaluateOnNewDocument(() => {
    window.__quizClosedShadows = [];
    const origAttach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const sr = origAttach.call(this, init);
      if (this.id === 'tabwhisker-host') window.__quizClosedShadows.push(sr);
      return sr;
    };
  });
  await page.reload({ waitUntil: 'load' });
  await page.addScriptTag({ url: `${origin}/content.js` });
  await pause(250);
  await page.click('#answer-working');
  await pause(250);
  const quizCat = await page.evaluate(() => Boolean(window.__quizClosedShadows?.[0]?.querySelector('.tw-cat-svg')));
  check('quiz page shows no cat and no ghost text', !quizCat);
  // Close page so its BroadcastChannel listener never intercepts messages from ifPage/ownerPage!
  await page.close();

  // Cross-origin iframe: cat peeks, real Tab fills inside iframe, and typing unknown field opens ONE bubble in top frame
  // Note: real Chrome shares one service worker across origins; shim.js's BroadcastChannel is same-origin only,
  // so we relay iframe worker messages to the top-frame fake worker purely inside this test.
  const ifPage = await browser.newPage();
  await ifPage.evaluateOnNewDocument(() => {
    window.__ifTopShadows = [];
    const origAttach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const sr = origAttach.call(this, init);
      if (this.id === 'tabwhisker-host') window.__ifTopShadows.push(sr);
      return sr;
    };
  });
  await ifPage.evaluateOnNewDocument(shim);
  await ifPage.exposeFunction('__relayToTopWorker', async (message) => {
    return ifPage.evaluate((msg) => window.__harnessSend(msg), message);
  });
  await ifPage.goto(`${origin}/iframe-host`, { waitUntil: 'load' });
  await ifPage.evaluate((mem) => {
    localStorage.setItem('local:memory', JSON.stringify(mem));
    localStorage.removeItem('session:pending-remember:1');
  }, seedMemory);
  await ifPage.addScriptTag({ url: `${origin}/content.js` });
  await pause(300);
  const extStage2Frame = ifPage.frames().find((f) => f.url().startsWith(`${iframeOrigin}/iframe-form`));
  if (extStage2Frame) {
    await extStage2Frame.evaluate(shim);
    await extStage2Frame.evaluate((mem) => {
      localStorage.setItem('local:consent', JSON.stringify({ version: 1, date: '2026-12-27T00:00:00.000Z' }));
      localStorage.setItem('local:memory', JSON.stringify(mem));
      chrome.runtime.sendMessage = (message) => window.__relayToTopWorker(message);
    }, seedMemory);
    await extStage2Frame.addScriptTag({ url: `${iframeOrigin}/content.js` });
    await pause(250);
    await extStage2Frame.click('#if-email');
    await pause(350);
    await ifPage.keyboard.press('Tab');
    await pause(300);
    await extStage2Frame.click('#if-github');
    await ifPage.keyboard.type('https://github.com/louiscamara');
    await extStage2Frame.click('#if-name');
    await pause(550);
    const ifFilled = await extStage2Frame.evaluate(() => ({
      email: document.getElementById('if-email').value,
      github: document.getElementById('if-github').value,
    }));
    const topBubbleCount = await ifPage.evaluate(() => ({
      bubbles: window.__ifTopShadows[0]?.querySelectorAll('[data-remember-bubble]').length ?? 0,
      text: window.__ifTopShadows[0]?.querySelector('[data-remember-toggle]')?.textContent?.trim() ?? '',
    }));
    check(
      'cross-origin iframe cat peeks, real Tab fills email, and ONE remember bubble renders in top frame',
      ifFilled.email === 'louis.camara@ecole.fr' &&
        topBubbleCount.bubbles === 1 &&
        topBubbleCount.text.includes('remember 1 answer?'),
      JSON.stringify({ ifFilled, topBubbleCount }),
    );
  }
  await ifPage.close();

  // Override #1: fill clicked first, then Tab with cat -> fills once, never skips a field, no double ghost text
  const ownerPage = await browser.newPage();
  await ownerPage.evaluateOnNewDocument(() => {
    window.__owShadows = [];
    const origAttach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const sr = origAttach.call(this, init);
      if (this.id === 'tabwhisker-host') window.__owShadows.push(sr);
      return sr;
    };
  });
  await ownerPage.evaluateOnNewDocument(shim);
  await ownerPage.goto(`${origin}/cat-light`, { waitUntil: 'load' });
  await ownerPage.evaluate((mem) => {
    localStorage.setItem('local:memory', JSON.stringify(mem));
    localStorage.setItem('local:settings', JSON.stringify({ theme: 'light', autofillMode: 'suggest', uiLanguage: 'en' }));
    localStorage.setItem('local:geometry', JSON.stringify({ x: 760, y: 24, width: 460, height: 620, opacity: 1 }));
  }, seedMemory);
  await ownerPage.addScriptTag({ url: `${origin}/content.js` });
  await pause(300);
  await ownerPage.evaluate(() => window.__harnessDeliver({ type: 'show-window' }));
  await pause(900);
  const ownerFrame = ownerPage.frames().find((c) => c.url().startsWith(panelUrl));
  await runMemoryFillInPage(ownerPage);
  const ownerStatus = await ownerFrame.evaluate(() => ({
    status: document.querySelector('[data-autofill-status]')?.textContent?.trim() ?? '',
    applyBtn: document.querySelector('[data-action="apply-autofill"]')?.textContent?.trim() ?? '',
  }));
  const beforeClickOwner = await ownerPage.evaluate(() => ({
    layerActive: window.__owShadows[0]?.querySelector('.autofill-layer')?.dataset.active ?? null,
    afBoxes: window.__owShadows[0]?.querySelectorAll('.af-box').length ?? 0,
    batchGhosts: window.__owShadows[0]?.querySelectorAll('.tw-ghost').length ?? 0,
  }));
  // Click #c-email while batch suggestions are active -> NO separate cat ghost text must appear!
  await ownerPage.click('#c-email');
  await pause(250);
  const beforeTabOwner = await ownerPage.evaluate(() => ({
    catGhosts: window.__owShadows[0]?.querySelectorAll('[data-cat-ghost]').length ?? 0,
    batchGhosts: window.__owShadows[0]?.querySelectorAll('.tw-ghost').length ?? 0,
    afBoxes: window.__owShadows[0]?.querySelectorAll('.af-box').length ?? 0,
    layerActive: window.__owShadows[0]?.querySelector('.autofill-layer')?.dataset.active ?? null,
  }));
  // Press real Tab once -> fills email ONLY (does not double-fill or skip phone!)
  await ownerPage.keyboard.press('Tab');
  await pause(300);
  const afterTabOwner = await ownerPage.evaluate(() => ({
    email: document.getElementById('c-email').value,
    phone: document.getElementById('c-phone').value,
    city: document.getElementById('c-city').value,
  }));
  check(
    'override #1: after fill is clicked, clicking field shows no duplicate cat ghost text and one Tab fills one field once',
    beforeTabOwner.catGhosts === 0 &&
      beforeTabOwner.batchGhosts >= 1 &&
      afterTabOwner.email === 'louis.camara@ecole.fr' &&
      afterTabOwner.phone === '',
    JSON.stringify({ ownerStatus, beforeClickOwner, beforeTabOwner, afterTabOwner }),
  );
  await ownerPage.close();

  // ------------------------------------------------ release 1.0.0 checks (1.a, 1.b live tabs, withdraw, erase all, erase everything, no auto-screenshot)
  say('\nrelease 1.0.0: part a table, live consent/withdraw across tabs, erase all/everything, no auto-screenshot');

  // Part 1.a real browser pages: newsletter, apply filters, forum
  const partAPage = await browser.newPage();
  await partAPage.evaluateOnNewDocument(() => {
    window.__paShadows = [];
    const origAttach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const sr = origAttach.call(this, init);
      if (this.id === 'tabwhisker-host') window.__paShadows.push(sr);
      return sr;
    };
  });
  await partAPage.evaluateOnNewDocument(shim);
  for (const [path, actions] of [
    ['/part-a-newsletter', [['#pa-nl-email', 'a@b.fr'], ['#pa-nl-int', 'ia']]],
    ['/part-a-filters', [['#pa-max', '200 euros']]],
    ['/part-a-forum', [['#pa-subj', 'mon retour'], ['#pa-reply', 'tres bon stage chez x']]],
  ]) {
    await partAPage.goto(`${origin}${path}`, { waitUntil: 'load' });
    await partAPage.evaluate((mem) => {
      localStorage.setItem('local:consent', JSON.stringify({ version: 1, date: '2026-12-27T00:00:00.000Z' }));
      localStorage.setItem('local:memory', JSON.stringify(mem));
      localStorage.removeItem('session:pending-remember:1');
    }, seedMemory);
    await partAPage.addScriptTag({ url: `${origin}/content.js` });
    await pause(200);
    for (const [sel, text] of actions) {
      await partAPage.click(sel);
      await partAPage.keyboard.type(text);
    }
    await partAPage.click('h1');
    await pause(400);
    const hasBubble = await partAPage.evaluate(
      () => Boolean(window.__paShadows[window.__paShadows.length - 1]?.querySelector('[data-remember-toggle]')),
    );
    check(`part 1.a ${path} stays silent with no remember bubble`, !hasBubble);
  }
  await partAPage.close();

  // Live multi-tab consent + upgrade with existing memory + live withdraw + erase all (ignored sites only) + erase everything
  const tabA = await browser.newPage();
  const tabB = await browser.newPage();
  for (const p of [tabA, tabB]) {
    await p.evaluateOnNewDocument(() => {
      window.__liveShadows = [];
      const origAttach = Element.prototype.attachShadow;
      Element.prototype.attachShadow = function (init) {
        const sr = origAttach.call(this, init);
        if (this.id === 'tabwhisker-host') window.__liveShadows.push(sr);
        return sr;
      };
    });
    await p.evaluateOnNewDocument(shim);
  }
  await tabA.goto(`${origin}/cat-light`, { waitUntil: 'load' });
  await tabB.goto(`${origin}/cat-light`, { waitUntil: 'load' });
  // Simulate an older install that already has memory but NO consent
  await tabA.evaluate((mem) => {
    localStorage.clear();
    localStorage.setItem('local:memory', JSON.stringify(mem));
  }, seedMemory);
  await tabA.addScriptTag({ url: `${origin}/content.js` });
  await tabB.addScriptTag({ url: `${origin}/content.js` });
  await pause(250);
  // Before yes: clicking #c-email in tabB shows NO cat
  await tabB.bringToFront();
  await tabB.click('#c-email');
  await pause(220);
  const tabBCatBeforeYes = await tabB.evaluate(() => Boolean(window.__liveShadows[0]?.querySelector('.tw-cat-svg')));
  // Open window in tabA ONLY so it never covers tabB's form fields -> consent card shown even though memory exists
  await tabA.bringToFront();
  await tabA.evaluate(() => window.__harnessDeliverLocal({ type: 'show-window' }));
  await pause(800);
  const frameA = tabA.frames().find((f) => f.url().startsWith(panelUrl));
  const upgradeHasCard = await frameA.evaluate(() => Boolean(document.querySelector('[data-consent-card]')));
  await frameA.$eval('[data-action="consent-agree"]', (btn) => btn.click());
  await pause(450);
  // Memory kept after agreeing!
  const upgradeKeptMemory = await frameA.evaluate(() =>
    !document.querySelector('[data-memory-welcome]'),
  );
  // WITHOUT reloading tabB, click #c-city then #c-email -> cat peeks immediately!
  await tabB.bringToFront();
  await tabB.click('#c-city');
  await pause(120);
  await tabB.click('#c-email');
  await pause(350);
  const tabBCatAfterYesNoReload = await tabB.evaluate(() => ({
    hasCat: Boolean(window.__liveShadows[0]?.querySelector('.tw-cat-svg')),
    activeId: document.activeElement?.id,
    hasConsent: Boolean(localStorage.getItem('local:consent')),
    hasMemory: Boolean(localStorage.getItem('local:memory')),
  }));
  check(
    'upgrade shows consent card once, keeps memory, and cat works in already-open tab without reload after yes',
    !tabBCatBeforeYes && upgradeHasCard && upgradeKeptMemory && tabBCatAfterYesNoReload.hasCat,
    JSON.stringify({ tabBCatBeforeYes, upgradeHasCard, upgradeKeptMemory, tabBCatAfterYesNoReload }),
  );

  // Trigger a remember bubble on tabB as well, then withdraw consent from tabA settings!
  await tabB.bringToFront();
  await tabB.click('#c-stack');
  await tabB.keyboard.type('svelte');
  await tabB.click('h1');
  await pause(420);
  await tabB.click('#c-email');
  await pause(260);
  const tabBBeforeWithdraw = await tabB.evaluate(() => ({
    hasCat: Boolean(window.__liveShadows[0]?.querySelector('.tw-cat-svg')),
    hasBubble: Boolean(window.__liveShadows[0]?.querySelector('[data-remember-toggle]')),
  }));

  await tabA.bringToFront();
  await frameA.$eval('[data-tab="settings"]', (btn) => btn.click());
  await pause(300);
  await frameA.$eval('[data-action="withdraw-consent"]', (btn) => btn.click());
  await pause(180);
  const withdrawOffersErase = await frameA.evaluate(() =>
    Boolean(document.querySelector('[data-withdraw-confirm] [data-action="erase-everything-confirm"]')),
  );
  await frameA.$eval('[data-action="withdraw-consent-confirm"]', (btn) => btn.click());
  await pause(450);
  await tabB.bringToFront();
  const tabBAfterWithdraw = await tabB.evaluate(() => ({
    hasCat: Boolean(window.__liveShadows[0]?.querySelector('.tw-cat-svg')),
    hasBubble: Boolean(window.__liveShadows[0]?.querySelector('[data-remember-toggle]')),
    hasConsent: Boolean(localStorage.getItem('local:consent')),
    hasMemory: Boolean(localStorage.getItem('local:memory')),
  }));
  await tabB.click('#c-phone');
  await pause(200);
  const tabBClickAfterWithdraw = await tabB.evaluate(() =>
    Boolean(window.__liveShadows[0]?.querySelector('.tw-cat-svg')),
  );
  check(
    'withdraw stops everything immediately in open tab (cat and bubble vanish), offers erase everything, and keeps memory',
    tabBBeforeWithdraw.hasCat &&
      tabBBeforeWithdraw.hasBubble &&
      withdrawOffersErase &&
      !tabBAfterWithdraw.hasCat &&
      !tabBAfterWithdraw.hasBubble &&
      !tabBAfterWithdraw.hasConsent &&
      tabBAfterWithdraw.hasMemory &&
      !tabBClickAfterWithdraw,
    JSON.stringify({ tabBBeforeWithdraw, withdrawOffersErase, tabBAfterWithdraw, tabBClickAfterWithdraw }),
  );

  // Agree again, test `erase all` when only ignoredSites is left, then test `erase everything`
  await tabA.bringToFront();
  await frameA.$eval('[data-action="consent-agree"]', (btn) => btn.click());
  await pause(400);
  await tabA.evaluate(async () => {
    await chrome.storage.local.set({
      memory: { entries: {}, sitePreferences: {}, ignoredSites: ['muted.fr'] },
      settings: { provider: 'openai', aiNotes: 'short tone', autofillMode: 'suggest', uiLanguage: 'en' },
      keys: { openai: 'sk-test-12345678901234567890' },
    });
    await chrome.storage.session.set({ 'tab-session:1': { tab: 'settings', solve: { entries: [{ id: 1, role: 'user', text: 'hi' }], answer: '', note: '', mode: 'solve', nextActions: [], attachedTabs: [], shots: [], hydratedAutofillAt: 0 } } });
  });
  await frameA.$eval('[data-tab="memory"]', (btn) => btn.click());
  await pause(300);
  const eraseAllBtnDisabled = await frameA.$eval(
    '[data-action="memory-erase-all"]',
    (btn) => btn.disabled,
  );
  await frameA.$eval('[data-action="memory-erase-all"]', (btn) => btn.click());
  await pause(120);
  await frameA.$eval('[data-action="memory-erase-confirm"]', (btn) => btn.click());
  await pause(250);
  const ignoredAfterEraseAll = await tabA.evaluate(() =>
    JSON.parse(localStorage.getItem('local:memory') || '{}').ignoredSites ?? [],
  );
  check(
    'erase all works when only ignored sites are left',
    eraseAllBtnDisabled === false && ignoredAfterEraseAll.length === 0,
    JSON.stringify({ eraseAllBtnDisabled, ignoredAfterEraseAll }),
  );

  // Seed again then click `erase everything`
  await frameA.$eval('[data-tab="settings"]', (btn) => btn.click());
  await pause(250);
  await tabA.evaluate(async () => {
    await chrome.storage.local.set({
      memory: { entries: {}, sitePreferences: {}, ignoredSites: ['muted2.fr'] },
      settings: { provider: 'openai', aiNotes: 'keep me?', autofillMode: 'suggest', uiLanguage: 'en' },
      keys: { openai: 'sk-test-12345678901234567890' },
    });
    await chrome.storage.session.set({ 'tab-session:1': { tab: 'settings', solve: { entries: [{ id: 1, role: 'user', text: 'secret chat' }] } } });
  });
  await pause(150);
  await frameA.$eval('[data-action="erase-everything"]', (btn) => btn.click());
  await pause(120);
  await frameA.$eval('[data-action="erase-everything-confirm"]', (btn) => btn.click());
  await pause(450);
  const afterEraseEverything = await tabA.evaluate(() => ({
    allKeys: Object.keys(localStorage),
    badge: window.__harnessBadgeText,
  }));
  const cardBackAfterErase = await frameA.evaluate(() =>
    Boolean(document.querySelector('[data-consent-card]')),
  );
  check(
    'erase everything wipes all local and session storage and brings back consent card',
    afterEraseEverything.allKeys.length === 0 &&
      afterEraseEverything.badge === '!' &&
      cardBackAfterErase,
    JSON.stringify({ afterEraseEverything, cardBackAfterErase }),
  );
  await tabA.close();
  await tabB.close();

  // Point 1 (5-corrections): type a question, send it, withdraw, wait 2 seconds, verify no word remains in session/local storage while memory and settings are kept
  const withdrawChatPage = await browser.newPage();
  await withdrawChatPage.evaluateOnNewDocument(shim);
  await withdrawChatPage.goto(`${origin}/apply`, { waitUntil: 'load' });
  await withdrawChatPage.evaluate((mem) => {
    localStorage.clear();
    localStorage.setItem('local:consent', JSON.stringify({ version: 1, date: '2026-12-27T00:00:00.000Z' }));
    localStorage.setItem('local:memory', JSON.stringify(mem));
    localStorage.setItem('local:settings', JSON.stringify({ provider: 'openai', aiNotes: 'keepmynotes', autofillMode: 'suggest', uiLanguage: 'en' }));
    localStorage.setItem('local:keys', JSON.stringify({ openai: 'sk-test-12345678901234567890' }));
    localStorage.setItem('local:geometry', JSON.stringify({ x: 760, y: 24, width: 460, height: 620, opacity: 1 }));
  }, seedMemory);
  await withdrawChatPage.addScriptTag({ url: `${origin}/content.js` });
  await pause(250);
  await withdrawChatPage.evaluate(() => window.__harnessDeliverLocal({ type: 'show-window' }));
  await pause(800);
  const wcFrame = withdrawChatPage.frames().find((f) => f.url().startsWith(panelUrl));
  await wcFrame.evaluate(() => {
    window.fetch = async () => {
      const payload =
        'data: {"choices":[{"delta":{"content":"reponse pour ton dossier"},"finish_reason":"stop"}]}\n\n' +
        'data: [DONE]\n\n';
      return new Response(payload, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };
  });
  await wcFrame.evaluate((text) => {
    const area = document.querySelector('[data-chat-input]');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(area, text);
    area.dispatchEvent(new Event('input', { bubbles: true }));
  }, 'comment preparer mon dossier ZephQuokka');
  await wcFrame.$eval('[data-chat-send]', (btn) => btn.click());
  await pause(500);
  // Also type a follow-up draft right before switching tabs so the 150ms draft timer fires around withdrawal
  await wcFrame.evaluate((text) => {
    const area = document.querySelector('[data-chat-input]');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(area, text);
    area.dispatchEvent(new Event('input', { bubbles: true }));
  }, 'brouillon ZephQuokka');
  const beforeWithdrawSession = await withdrawChatPage.evaluate(() =>
    localStorage.getItem('session:tab-session:1') ?? '',
  );
  await wcFrame.$eval('[data-tab="settings"]', (btn) => btn.click());
  await pause(250);
  await wcFrame.$eval('[data-action="withdraw-consent"]', (btn) => btn.click());
  await pause(120);
  await wcFrame.$eval('[data-action="withdraw-consent-confirm"]', (btn) => btn.click());
  await pause(2100);
  const afterWithdrawChat = await withdrawChatPage.evaluate(() => {
    const sessionKeys = [];
    const allValues = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (k && k.startsWith('session:')) sessionKeys.push(k);
      if (k) allValues.push(localStorage.getItem(k) ?? '');
    }
    const joined = allValues.join('\n').toLowerCase();
    const forbidden = ['comment', 'preparer', 'dossier', 'zephquokka', 'brouillon', 'reponse'];
    const leaked = forbidden.filter((word) => joined.includes(word));
    const mem = localStorage.getItem('local:memory') ?? '';
    const settingsRaw = localStorage.getItem('local:settings') ?? '{}';
    let aiNotes = '';
    try {
      aiNotes = JSON.parse(settingsRaw).aiNotes ?? '';
    } catch {
      aiNotes = '';
    }
    return {
      sessionKeys,
      leaked,
      hasMemoryEmail: mem.includes('louis.camara@ecole.fr'),
      aiNotes,
      hasConsent: localStorage.getItem('local:consent') !== null,
    };
  });
  check(
    'withdraw clears all session storage (chat question, reply, draft), waits 2s with no word left, and keeps memory and settings',
    beforeWithdrawSession.includes('ZephQuokka') &&
      afterWithdrawChat.sessionKeys.length === 0 &&
      afterWithdrawChat.leaked.length === 0 &&
      !afterWithdrawChat.hasConsent &&
      afterWithdrawChat.hasMemoryEmail &&
      afterWithdrawChat.aiNotes === 'keepmynotes',
    JSON.stringify({ hadQuestionBefore: beforeWithdrawSession.includes('ZephQuokka'), afterWithdrawChat }),
  );
  await withdrawChatPage.close();

  // User Answer 1: sparse form page (< 40 chars text), click fill -> fill the rest with ai -> NO image sent & NO capture!
  const sparsePage = await browser.newPage();
  await sparsePage.evaluateOnNewDocument(shim);
  let sparseCaptured = false;
  await sparsePage.exposeFunction('__harnessCapture', async () => {
    sparseCaptured = true;
    throw new Error('capture must not be called');
  });
  await sparsePage.goto(`${origin}/sparse-form`, { waitUntil: 'load' });
  await sparsePage.evaluate(() => {
    localStorage.setItem('local:consent', JSON.stringify({ version: 1, date: '2026-12-27T00:00:00.000Z' }));
    localStorage.setItem('local:settings', JSON.stringify({ provider: 'openai', autofillMode: 'suggest', uiLanguage: 'en' }));
    localStorage.setItem('local:keys', JSON.stringify({ openai: 'sk-test-12345678901234567890' }));
    localStorage.setItem('local:geometry', JSON.stringify({ x: 760, y: 24, width: 460, height: 620, opacity: 1 }));
  });
  await sparsePage.addScriptTag({ url: `${origin}/content.js` });
  await pause(250);
  await sparsePage.evaluate(() => window.__harnessDeliver({ type: 'show-window' }));
  await pause(800);
  const sparseFrame = sparsePage.frames().find((f) => f.url().startsWith(panelUrl));
  await sparseFrame.evaluate(() => {
    window.__capturedBodies = [];
    window.fetch = async (_url, init) => {
      window.__capturedBodies.push(String(init?.body ?? ''));
      const payload =
        'data: {"choices":[{"delta":{"content":"Done.\\n<AUTOFILL>[]</AUTOFILL>"},"finish_reason":"stop"}]}\n\n' +
        'data: [DONE]\n\n';
      return new Response(payload, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };
  });
  await runMemoryFillInPage(sparsePage);
  await sparseFrame.$eval('[data-action="fill-rest-with-ai"]', (btn) => btn.click());
  await pause(600);
  const sparseResult = await sparseFrame.evaluate(() => ({
    count: window.__capturedBodies.length,
    body: window.__capturedBodies[0] ?? '',
  }));
  check(
    'no auto-screenshot: fill the rest with ai on sparse page sends fields and short text with no image',
    !sparseCaptured &&
      sparseResult.count === 1 &&
      sparseResult.body.includes('note') &&
      !sparseResult.body.includes('image_url'),
    JSON.stringify({ sparseCaptured, count: sparseResult.count, hasImage: sparseResult.body.includes('image_url') }),
  );
  await sparsePage.close();

  // Ghost text alignment across 6 CSS field styles: cat | fill | typed by hand (<= 1px diff)
  say('\nghost text alignment (6 field styles: cat | fill | typed)');
  const gaPage = await browser.newPage();
  await gaPage.evaluateOnNewDocument(() => {
    window.__gaShadows = [];
    const origAttach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const sr = origAttach.call(this, init);
      if (this.id === 'tabwhisker-host') window.__gaShadows.push(sr);
      return sr;
    };
  });
  await gaPage.evaluateOnNewDocument(shim);
  await gaPage.goto(`${origin}/ghost-align`, { waitUntil: 'load' });
  await gaPage.evaluate(() => {
    localStorage.clear();
    localStorage.setItem('local:consent', JSON.stringify({ version: 1, date: '2026-12-27T00:00:00.000Z' }));
    localStorage.setItem(
      'local:memory',
      JSON.stringify({
        entries: {
          'self:email': {
            questionKey: 'self:email',
            displayLabel: 'email',
            personScope: 'self',
            answers: [{ id: 'a1', value: 'lea@example.com', sourceDomain: 'example.com', updatedAt: 1 }],
          },
        },
        sitePreferences: {},
        ignoredSites: [],
      }),
    );
    localStorage.setItem('local:geometry', JSON.stringify({ x: 760, y: 24, width: 460, height: 620, opacity: 1 }));
  });
  await gaPage.addScriptTag({ url: `${origin}/content.js` });
  await pause(250);

  const gaClips = await gaPage.evaluate(() => {
    const out = [];
    for (let i = 1; i <= 6; i += 1) {
      const el = document.getElementById(`ga-${i}`);
      const r = el.getBoundingClientRect();
      out.push({
        id: `ga-${i}`,
        x: Math.round(r.left),
        y: Math.round(r.top),
        width: Math.round(r.width),
        height: Math.round(r.height),
      });
    }
    return out;
  });

  const measureGlyphBox = async (base64, clip) => {
    return gaPage.evaluate(
      async ({ b64, w, h }) => {
        const bitmap = await createImageBitmap(
          await (await fetch(`data:image/png;base64,${b64}`)).blob(),
        );
        const canvas = new OffscreenCanvas(w, h);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(bitmap, 0, 0);
        const { data } = ctx.getImageData(0, 0, w, h);
        // Sample the text area only (past left border, clear of cat paws on the right and pill shadow/paws at top edge).
        const x0 = 8;
        const x1 = Math.min(w - 8, 190);
        const y0 = 9;
        const y1 = h - 4;
        let bgG = 0;
        for (let y = y0; y < y1; y += 1) {
          for (let x = x0; x < x1; x += 1) {
            const idx = (y * w + x) * 4;
            if (data[idx + 1] > bgG) bgG = data[idx + 1];
          }
        }
        const isInk = (x, y) => bgG - data[(y * w + x) * 4 + 1] > 35;
        // Skip the 1px vertical text caret bar (contiguous tall dark column in focused cat field).
        const caretCols = new Set();
        for (let x = x0; x < x1; x += 1) {
          let run = 0;
          let maxRun = 0;
          for (let y = y0; y < y1; y += 1) {
            if (isInk(x, y)) {
              run += 1;
              if (run > maxRun) maxRun = run;
            } else {
              run = 0;
            }
          }
          if (maxRun >= 15) caretCols.add(x);
        }
        let minX = w;
        let minY = h;
        let maxX = -1;
        let maxY = -1;
        for (let y = y0; y < y1; y += 1) {
          for (let x = x0; x < x1; x += 1) {
            if (caretCols.has(x)) continue;
            if (isInk(x, y)) {
              if (x < minX) minX = x;
              if (y < minY) minY = y;
              if (x > maxX) maxX = x;
              if (y > maxY) maxY = y;
            }
          }
        }
        return { minX, minY, maxX, maxY, bgG };
      },
      { b64: base64, w: clip.width, h: clip.height },
    );
  };

  // 1) Cat ghost captures
  const catShots = [];
  for (let i = 0; i < 6; i += 1) {
    const clip = gaClips[i];
    await gaPage.click(`#${clip.id}`);
    await pause(220);
    const buf = await gaPage.screenshot({ clip: { x: clip.x, y: clip.y, width: clip.width, height: clip.height } });
    writeFileSync(resolve(out, `ghost-field-${i + 1}-1-cat.png`), buf);
    catShots.push(buf);
    await gaPage.evaluate(() => document.activeElement?.blur?.());
    await pause(80);
  }

  // 2) Fill ghost captures (open window, click fill, blur focus)
  await gaPage.evaluate(() => window.__harnessDeliverLocal({ type: 'show-window' }));
  await pause(800);
  const gaFrame = gaPage.frames().find((f) => f.url().startsWith(panelUrl));
  await runMemoryFillInPage(gaPage);
  await gaPage.evaluate(() => document.activeElement?.blur?.());
  await pause(120);
  const fillShots = [];
  for (let i = 0; i < 6; i += 1) {
    const clip = gaClips[i];
    const buf = await gaPage.screenshot({ clip: { x: clip.x, y: clip.y, width: clip.width, height: clip.height } });
    writeFileSync(resolve(out, `ghost-field-${i + 1}-2-fill.png`), buf);
    fillShots.push(buf);
  }
  await gaPage.evaluate(() => window.__harnessDeliverLocal({ type: 'clear-suggestions' }));
  await pause(150);

  // 3) Typed by hand captures
  const typedShots = [];
  for (let i = 0; i < 6; i += 1) {
    const clip = gaClips[i];
    await gaPage.click(`#${clip.id}`);
    await gaPage.keyboard.type('lea@example.com');
    await gaPage.evaluate(() => document.activeElement?.blur?.());
    await pause(80);
    const buf = await gaPage.screenshot({ clip: { x: clip.x, y: clip.y, width: clip.width, height: clip.height } });
    writeFileSync(resolve(out, `ghost-field-${i + 1}-3-typed.png`), buf);
    typedShots.push(buf);
  }

  // Stitch side-by-side sheet (cat | fill | typed for all 6 fields)
  const gap = 8;
  const colW = 320;
  const totalW = colW * 3 + gap * 4;
  let rowY = gap;
  const composites = [];
  for (let i = 0; i < 6; i += 1) {
    const h = gaClips[i].height;
    composites.push({ input: catShots[i], left: gap, top: rowY });
    composites.push({ input: fillShots[i], left: gap * 2 + colW, top: rowY });
    composites.push({ input: typedShots[i], left: gap * 3 + colW * 2, top: rowY });
    rowY += h + gap;
  }
  await sharp({
    create: { width: totalW, height: rowY, channels: 4, background: { r: 240, g: 240, b: 245, alpha: 1 } },
  })
    .composite(composites)
    .png()
    .toFile(resolve(out, 'ghost-align-side-by-side.png'));
  say(`  screenshot (ghost align side-by-side): ${resolve(out, 'ghost-align-side-by-side.png')}`);

  for (let i = 0; i < 6; i += 1) {
    const clip = gaClips[i];
    const catBox = await measureGlyphBox(catShots[i].toString('base64'), clip);
    const fillBox = await measureGlyphBox(fillShots[i].toString('base64'), clip);
    const typedBox = await measureGlyphBox(typedShots[i].toString('base64'), clip);
    const dCat = {
      dx: catBox.minX - typedBox.minX,
      dy: catBox.minY - typedBox.minY,
      dr: catBox.maxX - typedBox.maxX,
      db: catBox.maxY - typedBox.maxY,
    };
    const dFill = {
      dx: fillBox.minX - typedBox.minX,
      dy: fillBox.minY - typedBox.minY,
      dr: fillBox.maxX - typedBox.maxX,
      db: fillBox.maxY - typedBox.maxY,
    };
    const ok =
      catBox.maxX >= 0 &&
      fillBox.maxX >= 0 &&
      typedBox.maxX >= 0 &&
      Math.abs(dCat.dx) <= 1 &&
      Math.abs(dCat.dy) <= 1 &&
      Math.abs(dCat.dr) <= 1 &&
      Math.abs(dCat.db) <= 1 &&
      Math.abs(dFill.dx) <= 1 &&
      Math.abs(dFill.dy) <= 1 &&
      Math.abs(dFill.dr) <= 1 &&
      Math.abs(dFill.db) <= 1;
    check(
      `ghost align #${i + 1} (${clip.id}): cat & fill match typed text within 1px`,
      ok,
      JSON.stringify({ cat: catBox, fill: fillBox, typed: typedBox, dCat, dFill }),
    );
  }
  await gaPage.close();

  // Release blockers: (1) bank card form blocks `fill` completely, (2) sensitive fields stay out of remember bubble
  say('\nrelease blockers: card form blocks fill & sensitive fields excluded from remember bubble');

  const cardPage = await browser.newPage();
  await cardPage.evaluateOnNewDocument(shim);
  await cardPage.goto(`${origin}/blocker-card-form`, { waitUntil: 'load' });
  await cardPage.evaluate((mem) => {
    localStorage.clear();
    localStorage.setItem('local:consent', JSON.stringify({ version: 1, date: '2026-12-27T00:00:00.000Z' }));
    localStorage.setItem('local:memory', JSON.stringify(mem));
    localStorage.setItem('local:geometry', JSON.stringify({ x: 760, y: 24, width: 460, height: 620, opacity: 1 }));
  }, seedMemory);
  await cardPage.addScriptTag({ url: `${origin}/content.js` });
  await pause(250);
  await cardPage.evaluate(() => window.__harnessDeliverLocal({ type: 'show-window' }));
  await pause(800);
  const cardFrame = cardPage.frames().find((f) => f.url().startsWith(panelUrl));
  await runMemoryFillInPage(cardPage);
  const cardStatus = await cardFrame.evaluate(() => ({
    status: document.querySelector('[data-autofill-status]')?.textContent?.trim() ?? '',
    hasApply: Boolean(document.querySelector('[data-action="apply-autofill"]')),
  }));
  const cardValues = await cardPage.evaluate(() => ({
    first: document.getElementById('bc-first').value,
    last: document.getElementById('bc-last').value,
    email: document.getElementById('bc-email').value,
    phone: document.getElementById('bc-phone').value,
    card: document.getElementById('bc-card').value,
  }));
  check(
    'bank card form blocks fill completely and shows exact cardBlocked message',
    cardStatus.status === "there is a bank card on this page, so i don't fill it." &&
      !cardStatus.hasApply &&
      Object.values(cardValues).every((v) => v === ''),
    JSON.stringify({ cardStatus, cardValues }),
  );
  await cardPage.close();

  const sensPage = await browser.newPage();
  await sensPage.evaluateOnNewDocument(() => {
    window.__sensShadows = [];
    const origAttach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const sr = origAttach.call(this, init);
      if (this.id === 'tabwhisker-host') window.__sensShadows.push(sr);
      return sr;
    };
  });
  await sensPage.evaluateOnNewDocument(shim);
  await sensPage.goto(`${origin}/blocker-sensitive-bubble`, { waitUntil: 'load' });
  await sensPage.evaluate(() => {
    localStorage.clear();
    localStorage.setItem('local:consent', JSON.stringify({ version: 1, date: '2026-12-27T00:00:00.000Z' }));
    localStorage.setItem('local:memory', JSON.stringify({ entries: {}, sitePreferences: {}, ignoredSites: [] }));
  });
  await sensPage.addScriptTag({ url: `${origin}/content.js` });
  await pause(250);
  await sensPage.click('#bs-first');
  await sensPage.keyboard.type('Lea');
  await sensPage.click('#bs-rib');
  await sensPage.keyboard.type('30006 00001 12345678901 66');
  await sensPage.click('#bs-secu');
  await sensPage.keyboard.type('199055912345642');
  await sensPage.click('#bs-fiscal');
  await sensPage.keyboard.type('1234567890123');
  await sensPage.click('h1');
  await pause(450);
  const sensToggle = await sensPage.evaluate(() => {
    const sr = window.__sensShadows[window.__sensShadows.length - 1];
    const toggle = sr?.querySelector('[data-remember-toggle]');
    return toggle?.textContent?.trim() ?? '';
  });
  // Use real trusted click on remember toggle
  const toggleRect = await sensPage.evaluate(() => {
    const sr = window.__sensShadows[window.__sensShadows.length - 1];
    const toggle = sr?.querySelector('[data-remember-toggle]');
    if (!toggle) return null;
    const r = toggle.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  if (toggleRect) await sensPage.mouse.click(toggleRect.x, toggleRect.y);
  await pause(150);
  const sensCardText = await sensPage.evaluate(() => {
    const sr = window.__sensShadows[window.__sensShadows.length - 1];
    const card = sr?.querySelector('[data-remember-card]');
    return card?.textContent?.toLowerCase() ?? '';
  });
  check(
    'remember bubble on form with first name, rib, n° de sécu, numéro fiscal proposes ONLY first name',
    sensToggle === 'remember 1 answer?' &&
      sensCardText.includes('first name') &&
      !sensCardText.includes('rib') &&
      !sensCardText.includes('sécu') &&
      !sensCardText.includes('secu') &&
      !sensCardText.includes('fiscal'),
    JSON.stringify({ sensToggle, sensCardText }),
  );
  await sensPage.close();

  // v13 fix 1: SPA submit + preventDefault + 300ms pushState + cleared pending-remember
  const spaPage = await browser.newPage();
  await spaPage.evaluateOnNewDocument(() => {
    window.__spaShadows = [];
    const origAttach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const sr = origAttach.call(this, init);
      if (this.id === 'tabwhisker-host') window.__spaShadows.push(sr);
      return sr;
    };
  });
  await spaPage.evaluateOnNewDocument(shim);
  await spaPage.goto(`${origin}/v13-spa-remember`, { waitUntil: 'load' });
  await spaPage.evaluate(() => {
    localStorage.clear();
    localStorage.setItem('local:consent', JSON.stringify({ version: 1, date: '2026-12-27T00:00:00.000Z' }));
    localStorage.setItem('local:memory', JSON.stringify({ entries: {}, sitePreferences: {}, ignoredSites: [] }));
  });
  await spaPage.addScriptTag({ url: `${origin}/content.js` });
  await pause(250);
  await spaPage.click('#spa-lang');
  await spaPage.keyboard.type('typescript');
  await spaPage.click('#spa-submit');
  await pause(550);
  // Simulate the real service worker sequence on SPA pushState:
  // 1. tabs.onUpdated(complete) saves shown-remember:1 and pushes show-remember-bubble
  // 2. a subsequent tabs.onUpdated(loading/complete) clears pending-remember:1 while the bubble stays on screen
  await spaPage.evaluate(async () => {
    const raw = localStorage.getItem('session:pending-remember:1');
    if (raw) {
      const state = JSON.parse(raw);
      state.shownAfterSubmit = true;
      localStorage.setItem('session:shown-remember:1', JSON.stringify(state));
      await window.__harnessDeliverLocal({ type: 'show-remember-bubble', state });
    }
    localStorage.removeItem('session:pending-remember:1');
  });
  await pause(150);
  const spaToggleRect = await spaPage.evaluate(() => {
    const sr = window.__spaShadows[window.__spaShadows.length - 1];
    const toggle = sr?.querySelector('[data-remember-toggle]');
    if (!toggle) return null;
    const r = toggle.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  if (spaToggleRect) await spaPage.mouse.click(spaToggleRect.x, spaToggleRect.y);
  await pause(150);
  const spaSaveRect = await spaPage.evaluate(() => {
    const sr = window.__spaShadows[window.__spaShadows.length - 1];
    const btn = sr?.querySelector('[data-remember-save]');
    if (!btn) return null;
    const r = btn.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  if (spaSaveRect) await spaPage.mouse.click(spaSaveRect.x, spaSaveRect.y);
  await pause(350);
  const spaAfter = await spaPage.evaluate(() => ({
    path: location.pathname,
    heading: document.querySelector('h1')?.textContent?.trim() ?? '',
    memory: JSON.parse(localStorage.getItem('local:memory') || '{}'),
    shownLeft: localStorage.getItem('session:shown-remember:1'),
  }));
  const savedLangValues = Object.values(spaAfter.memory?.entries ?? {}).flatMap((e) =>
    (e?.answers ?? []).map((a) => a.value),
  );
  check(
    'v13 fix 1: SPA submit + pushState + cleared pending-remember still saves accepted answer to memory',
    spaAfter.path === '/merci' &&
      spaAfter.heading === 'merci' &&
      savedLangValues.includes('typescript') &&
      spaAfter.shownLeft === null,
    JSON.stringify({ path: spaAfter.path, heading: spaAfter.heading, savedLangValues, shownLeft: spaAfter.shownLeft }),
  );
  await spaPage.close();

  // ----------------------------------------------------------------- one key (alt+c) suite
  say('\none key (alt+c): cookie banners, army, key line, cooldown, and side-by-side reference comparisons');

  const hookClosedShadow = () => {
    window.__twShadows = [];
    const orig = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const sr = orig.call(this, init);
      if (this.id === 'tabwhisker-host') window.__twShadows.push(sr);
      return sr;
    };
  };

  const refMemory = {
    entries: {
      'self:first_name': { questionKey: 'self:first_name', displayLabel: 'first name', personScope: 'self', answers: [{ id: 'r1', value: 'Lea', updatedAt: 1 }] },
      'self:last_name': { questionKey: 'self:last_name', displayLabel: 'last name', personScope: 'self', answers: [{ id: 'r2', value: 'Martin', updatedAt: 1 }] },
      'self:email': { questionKey: 'self:email', displayLabel: 'email', personScope: 'self', answers: [{ id: 'r3', value: 'lea@example.com', updatedAt: 1 }] },
      'self:phone': { questionKey: 'self:phone', displayLabel: 'phone', personScope: 'self', answers: [{ id: 'r4', value: '06 39 98 12 34', updatedAt: 1 }] },
      'self:city': { questionKey: 'self:city', displayLabel: 'city', personScope: 'self', answers: [{ id: 'r5', value: 'Lille', updatedAt: 1 }] },
      'self:school': { questionKey: 'self:school', displayLabel: 'current school', personScope: 'self', answers: [{ id: 'r6', value: 'Lille University', updatedAt: 1 }] },
    },
    sitePreferences: {},
    ignoredSites: [],
  };

  const makeOneKeyPage = async (urlPath, opts = {}) => {
    const p = await browser.newPage();
    await p.setViewport({ width: opts.width ?? 900, height: opts.height ?? 620 });
    await p.evaluateOnNewDocument(shim);
    await p.evaluateOnNewDocument(hookClosedShadow);
    await p.goto(`${origin}${urlPath}`, { waitUntil: 'load' });
    await p.evaluate(({ consented, mem, settings }) => {
      localStorage.clear();
      if (consented !== false) {
        localStorage.setItem('local:consent', JSON.stringify({ version: 1, date: '2026-12-27T00:00:00.000Z' }));
      }
      if (mem) localStorage.setItem('local:memory', JSON.stringify(mem));
      if (settings) localStorage.setItem('local:settings', JSON.stringify(settings));
    }, opts);
    // Attach a simple local plan dispatcher simulating background catAction routing.
    await p.evaluate(() => {
      window.__harnessOnCatAction = async () => {
        const res = await window.__harnessDeliverLocal({ type: 'confirm-all-suggestions', fromKey: true });
        if (res?.handled) return;
        const chk = await window.__harnessDeliverLocal({ type: 'cat-action-check', scanBanner: true });
        if (chk?.handled) return;
        if (typeof window.__harnessBuildPlan === 'function') {
          const snapReply = await window.__harnessDeliverLocal({ type: 'snapshot-page', scope: 'page' });
          const plan = snapReply?.ok ? window.__harnessBuildPlan(snapReply.snapshot) : null;
          if (plan && plan.actions.length > 0) {
            await window.__harnessDeliverLocal({
              type: 'set-suggestions',
              plan,
              style: { overlayOpacity: 0.85, tabToAccept: true, accent: '#d42675', acceptShortcut: 'Tab', catActionShortcut: 'Alt+C', editSuggestionShortcut: 'Alt+K', dismissShortcut: 'Escape' },
              focusFirst: true,
              source: 'memory',
            });
          }
        }
      };
      window.__harnessBuildPlan = (snap) => {
        const raw = localStorage.getItem('local:memory');
        const mem = raw ? JSON.parse(raw) : { entries: {} };
        const map = {
          'first name': 'self:first_name',
          'last name': 'self:last_name',
          email: 'self:email',
          phone: 'self:phone',
          city: 'self:city',
          'current school': 'self:school',
        };
        const actions = [];
        for (const f of snap.fields || []) {
          if (f.kind !== 'text' && f.kind !== 'textarea') continue;
          if ((f.value || '').trim()) continue;
          const k = map[(f.label || '').toLowerCase().trim()];
          const ans = k && mem.entries?.[k]?.answers?.[0]?.value;
          if (ans) actions.push({ op: 'fill', index: f.index, value: ans, label: f.label });
        }
        return { snapshotId: snap.snapshotId, actions };
      };
    });
    await p.addScriptTag({ url: `${origin}/content.js` });
    return p;
  };

  const pressAltC = async (p) => {
    await p.keyboard.down('Alt');
    await p.keyboard.press('KeyC');
    await p.keyboard.up('Alt');
  };
  const pressAltK = async (p) => {
    await p.keyboard.down('Alt');
    await p.keyboard.press('KeyK');
    await p.keyboard.up('Alt');
  };

  const composeSideBySide = async (refPath, actualBuf, outName) => {
    const refBuf = readFileSync(refPath);
    const left = await sharp(refBuf).resize(900, 620, { fit: 'contain', background: '#000' }).png().toBuffer();
    const right = await sharp(actualBuf).resize(900, 620, { fit: 'contain', background: '#000' }).png().toBuffer();
    await sharp({
      create: { width: 1804, height: 620, channels: 4, background: { r: 255, g: 0, b: 120, alpha: 1 } },
    })
      .composite([
        { input: left, left: 0, top: 0 },
        { input: right, left: 904, top: 0 },
      ])
      .png()
      .toFile(resolve(out, outName));
    return outName;
  };

  // 1) Banner with reject all + accept all
  {
    const bp = await makeOneKeyPage('/cmp-banner', { mem: refMemory });
    await pause(900);
    const before = await bp.evaluate(() => ({
      hasBig: Boolean(window.__twShadows[0]?.querySelector('[data-big-cat]')),
      hint: window.__twShadows[0]?.querySelector('[data-cat-hint]')?.textContent ?? '',
      inlineStyle: document.getElementById('banner')?.getAttribute('style'),
    }));
    await pressAltC(bp);
    await pause(2300);
    const after = await bp.evaluate(() => ({
      acceptClicks: window.__acceptClicks,
      rejectClicks: window.__rejectClicks,
      bannerGone: !document.getElementById('banner'),
    }));
    check(
      'cookie banner: cat peeks, refuse gets 1 click, accept gets 0, inline style untouched',
      before.hasBig && before.hint.includes('reject cookies') && before.inlineStyle === null && after.acceptClicks === 0 && after.rejectClicks === 1 && after.bannerGone,
      JSON.stringify({ before, after }),
    );
    await bp.close();
  }

  // 2) Banner inside open shadow root
  {
    const sp = await makeOneKeyPage('/cmp-shadow', { mem: refMemory });
    await pause(900);
    const hasBig = await sp.evaluate(() => Boolean(window.__twShadows[0]?.querySelector('[data-big-cat]')));
    await pressAltC(sp);
    await pause(2300);
    const after = await sp.evaluate(() => ({ accept: window.__acceptClicks, reject: window.__rejectClicks }));
    check('cookie banner inside open shadow root works', hasBig && after.accept === 0 && after.reject === 1, JSON.stringify({ hasBig, after }));
    await sp.close();
  }

  // 3) Settings-only, paywall, newsletter -> no cat, no click
  for (const [pathName, label] of [
    ['/cmp-settings-only', 'settings-only banner'],
    ['/cmp-paywall', 'subscribe-to-reject wall'],
    ['/cmp-newsletter', 'newsletter popup'],
  ]) {
    const np = await makeOneKeyPage(pathName, { mem: refMemory });
    await pause(800);
    const st = await np.evaluate(() => ({
      hasBig: Boolean(window.__twShadows[0]?.querySelector('[data-big-cat]')),
      clicks: window.__clicks,
    }));
    check(`${label}: no cat, no click`, !st.hasBig && st.clicks === 0, JSON.stringify(st));
    await np.close();
  }

  // 3b) 4 reported non-cookie / paywall traps + 4 extra traps (incl. DE & ES): no cat, 0 click, alt+c untouched
  for (const [kind, label] of [
    ['internship', 'trap: internship consent sign/decline'],
    ['doctor', 'trap: doctor file share accept/refuse'],
    ['friend', 'trap: friend request privacy & cookies accept/decline'],
    ['subfr', 'trap: french 2 euro subscription wall'],
    ['contract', 'trap: en contract with cookies + sign/decline'],
    ['master', 'trap: fr master enrolment rgpd + valider/refuser'],
    ['de', 'trap: de contract datenschutz + unterschreiben/ablehnen'],
    ['es', 'trap: es team invite privacidad + responder/rechazar'],
  ]) {
    const tp = await makeOneKeyPage(`/cmp-trap?kind=${kind}`, { mem: refMemory });
    await pause(750);
    const before = await tp.evaluate(() => ({
      hasBig: Boolean(window.__twShadows[0]?.querySelector('[data-big-cat]')),
      clicks: window.__clicks,
    }));
    await pressAltC(tp);
    await pause(600);
    const after = await tp.evaluate(() => ({
      hasBig: Boolean(window.__twShadows[0]?.querySelector('[data-big-cat]')),
      clicks: window.__clicks,
    }));
    check(
      `${label}: no cat, 0 clicks even on alt+c`,
      !before.hasBig && before.clicks === 0 && !after.hasBig && after.clicks === 0,
      JSON.stringify({ before, after }),
    );
    await tp.close();
  }

  // 3b2) 3 new traps (study, offer + text field, people + reject all): no cat, 0 clicks even on alt+c
  for (const [kind, label] of [
    ['study', 'retouche trap: medical study consent-dialog'],
    ['offer', 'retouche trap: offer + text field your message'],
    ['people', 'retouche trap: 3 people join team + reject all'],
  ]) {
    const tp = await makeOneKeyPage(`/cmp-retouche-trap?kind=${kind}`, { mem: refMemory });
    await pause(750);
    const before = await tp.evaluate(() => ({
      hasBig: Boolean(window.__twShadows[0]?.querySelector('[data-big-cat]')),
      clicks: window.__clicks,
    }));
    await pressAltC(tp);
    await pause(600);
    const after = await tp.evaluate(() => ({
      hasBig: Boolean(window.__twShadows[0]?.querySelector('[data-big-cat]')),
      clicks: window.__clicks,
    }));
    check(
      `${label}: no cat, 0 clicks even on alt+c`,
      !before.hasBig && before.clicks === 0 && !after.hasBig && after.clicks === 0,
      JSON.stringify({ before, after }),
    );
    await tp.close();
  }

  // 3b3) 4 real generic banners (en, fr, de, pt) still work by themselves and with alt+c
  for (const kind of ['en', 'fr', 'de', 'pt']) {
    const gp = await makeOneKeyPage(`/cmp-real-generic?kind=${kind}`, { mem: refMemory });
    await pause(900);
    const hasBig = await gp.evaluate(() => Boolean(window.__twShadows[0]?.querySelector('[data-big-cat]')));
    await pressAltC(gp);
    await pause(2300);
    const after = await gp.evaluate(() => ({ accept: window.__accept, reject: window.__reject }));
    check(
      `real generic banner (${kind}): cat peeks by itself and knocks it down`,
      hasBig && after.accept === 0 && after.reject === 1,
      JSON.stringify({ hasBig, after }),
    );
    await gp.close();
  }

  // 3b4) Narrow banner hint placement: right, left, center (1100x760), and 500px wide window
  for (const [pos, width, height, fileName] of [
    ['right', 1100, 760, 'hint-1-right-1100.png'],
    ['left', 1100, 760, 'hint-2-left-1100.png'],
    ['center', 1100, 760, 'hint-3-center-1100.png'],
    ['center', 500, 620, 'hint-4-window-500.png'],
  ]) {
    const np = await makeOneKeyPage(`/cmp-narrow?pos=${pos}`, { mem: refMemory, width, height });
    await pause(1100);
    const metrics = await np.evaluate(() => {
      const sr = window.__twShadows[0];
      const h = sr?.querySelector('[data-cat-hint]');
      const b = sr?.querySelector('[data-big-cat]');
      const card = document.getElementById('narrow-card');
      const btns = [...(card?.querySelectorAll('button') ?? [])].map((el) => el.getBoundingClientRect().toJSON());
      const hr = h?.getBoundingClientRect().toJSON() ?? null;
      const br = b?.getBoundingClientRect().toJSON() ?? null;
      const overlaps = (a, c) => a && c && a.left < c.right && a.right > c.left && a.top < c.bottom && a.bottom > c.top;
      return {
        hintOn: h?.dataset.on ?? null,
        hr,
        br,
        vw: window.innerWidth,
        vh: window.innerHeight,
        touchesCat: overlaps(hr, br),
        touchesButton: btns.some((btn) => overlaps(hr, btn)),
        inside: Boolean(hr && hr.left >= 0 && hr.top >= 0 && hr.right <= window.innerWidth && hr.bottom <= window.innerHeight),
      };
    });
    await np.screenshot({ path: resolve(out, fileName) });
    check(
      `narrow hint (${pos}, ${width}x${height}): never touches cat or buttons, stays in window`,
      metrics.hintOn === 'true' && !metrics.touchesCat && !metrics.touchesButton && metrics.inside,
      JSON.stringify(metrics),
    );
    await np.close();
  }

  // 3c) Fade-in banners (transition and plain class toggle): cat comes out by itself
  for (const mode of ['transition', 'class-only']) {
    const fp = await makeOneKeyPage(`/cmp-fadein?mode=${mode}`, { mem: refMemory });
    await pause(1900);
    const hasBig = await fp.evaluate(() => Boolean(window.__twShadows[0]?.querySelector('[data-big-cat]')));
    await pressAltC(fp);
    await pause(2300);
    const after = await fp.evaluate(() => ({ accept: window.__accept, reject: window.__reject }));
    check(
      `fade-in banner (${mode}): cat comes out by itself and knocks it down`,
      hasBig && after.accept === 0 && after.reject === 1,
      JSON.stringify({ hasBig, after }),
    );
    await fp.close();
  }

  // 3d) Klaro (#klaro-cookie-notice, .cn-decline, "i decline", no "cookie" text)
  {
    const kp = await makeOneKeyPage('/cmp-klaro', { mem: refMemory });
    await pause(900);
    const hasBig = await kp.evaluate(() => Boolean(window.__twShadows[0]?.querySelector('[data-big-cat]')));
    await pressAltC(kp);
    await pause(2300);
    const after = await kp.evaluate(() => ({ accept: window.__accept, reject: window.__reject }));
    check(
      'klaro known CMP: cat peeks despite no "cookie" copy, clicks .cn-decline once',
      hasBig && after.accept === 0 && after.reject === 1,
      JSON.stringify({ hasBig, after }),
    );
    await kp.close();
  }

  // 3e) Big page perf (24,000 elements + 1 added node every 50ms for 9s)
  {
    const pp = await makeOneKeyPage('/cmp-perf-24k', { mem: refMemory });
    await pause(600);
    await pp.evaluate(() => window.__startPerf());
    await pause(9200);
    const perf = await pp.evaluate(() => {
      const base = window.__perfBase ?? 0;
      const afterFirst = (window.__longTasks ?? []).filter((t) => t.start >= base);
      const maxAfterFirst = afterFirst.reduce((m, t) => Math.max(m, t.duration), 0);
      const totalAfterFirst = afterFirst.reduce((s, t) => s + t.duration, 0);
      const all = window.__longTasks ?? [];
      return {
        nodeCount: document.querySelectorAll('*').length,
        allCount: all.length,
        allTotalMs: Math.round(all.reduce((s, t) => s + t.duration, 0) * 10) / 10,
        afterFirstCount: afterFirst.length,
        maxAfterFirstMs: Math.round(maxAfterFirst * 10) / 10,
        totalAfterFirstMs: Math.round(totalAfterFirst * 10) / 10,
        afterFirst,
      };
    });
    say(`  24k perf: ${JSON.stringify(perf)}`);
    check(
      '24k-node page perf: no long task > 50ms after first look and < 150ms total',
      perf.nodeCount >= 24000 && perf.maxAfterFirstMs <= 50 && perf.totalAfterFirstMs < 150,
      JSON.stringify(perf),
    );
    await pp.close();
  }

  // 3f) Old black toast never covers the army key line or proactive hint, but still shows for nothing found / card / blocked
  {
    const tp = await makeOneKeyPage('/ref-form?nobanner=1', { mem: refMemory });
    await pause(500);
    await pressAltC(tp);
    await pause(900);
    await tp.evaluate(() =>
      window.__harnessDeliverLocal({
        type: 'autofill-status',
        text: '6 ready · tab',
        tone: 'good',
        overlayOpacity: 0.85,
        accent: '#d42675',
        enabled: true,
      }),
    );
    await pause(120);
    const duringArmy = await tp.evaluate(() => ({
      toastVisible: window.__twShadows[0]?.querySelector('.af-toast')?.dataset.visible ?? null,
      lineOn: window.__twShadows[0]?.querySelector('[data-key-line]')?.dataset.on ?? null,
    }));
    await tp.keyboard.press('Escape');
    await pause(150);
    await tp.evaluate(() =>
      window.__harnessDeliverLocal({
        type: 'autofill-status',
        text: 'nothing found in memory for this page.',
        tone: 'info',
        overlayOpacity: 0.85,
        accent: '#d42675',
        enabled: true,
      }),
    );
    await pause(120);
    const afterEsc = await tp.evaluate(() => ({
      toastVisible: window.__twShadows[0]?.querySelector('.af-toast')?.dataset.visible ?? null,
      toastText: window.__twShadows[0]?.querySelector('.af-toast')?.textContent ?? '',
    }));
    check(
      'status toast stays hidden while army/line are active, and shows for nothing found',
      duringArmy.lineOn === 'true' && duringArmy.toastVisible === null && afterEsc.toastVisible === 'true' && afterEsc.toastText.includes('nothing found'),
      JSON.stringify({ duringArmy, afterEsc }),
    );
    await tp.close();
  }

  // 4) Refuse button that does nothing -> banner comes back + stuck status
  {
    const stp = await makeOneKeyPage('/cmp-stuck', { mem: refMemory });
    await pause(900);
    await pressAltC(stp);
    await pause(3100);
    const st = await stp.evaluate(() => ({
      bannerPresent: Boolean(document.getElementById('banner')),
      inlineStyle: document.getElementById('banner')?.getAttribute('style'),
      rejectClicks: window.__rejectClicks,
      toastText: window.__twShadows[0]?.querySelector('.af-toast')?.textContent ?? '',
    }));
    check(
      'stuck cookie banner comes back and reports honest status',
      st.bannerPresent && st.inlineStyle === null && st.rejectClicks === 1 && st.toastText.includes("this one didn't move"),
      JSON.stringify(st),
    );
    await stp.close();
  }

  // 5) 14-field form: first alt+c writes 0, second fills 14, submit gets 0 clicks, 1 undo empties 14
  {
    const ap = await makeOneKeyPage('/army-14', { mem: refMemory, height: 900 });
    await pause(500);
    await pressAltC(ap);
    await pause(1200);
    const afterFirst = await ap.evaluate(() => ({
      filled: [...document.querySelectorAll('#big-form input')].filter((i) => i.value.length > 0).length,
      cats: window.__twShadows[0]?.querySelectorAll('[data-cat-peek]').length ?? 0,
      submitClicks: window.__submitClicks,
    }));
    await pause(500);
    await pressAltC(ap);
    await pause(1600);
    const afterSecond = await ap.evaluate(() => ({
      filled: [...document.querySelectorAll('#big-form input')].filter((i) => i.value.length > 0).length,
      submitClicks: window.__submitClicks,
    }));
    await ap.evaluate(() => window.__harnessDeliverLocal({ type: 'undo-autofill' }));
    await pause(200);
    const afterUndo = await ap.evaluate(() => ({
      filled: [...document.querySelectorAll('#big-form input')].filter((i) => i.value.length > 0).length,
    }));
    check(
      '14-field army: 1st alt+c writes 0, 2nd fills 14, submit gets 0, 1 undo empties 14',
      afterFirst.filled === 0 && afterFirst.cats > 0 && afterSecond.filled === 14 && afterSecond.submitClicks === 0 && afterUndo.filled === 0,
      JSON.stringify({ afterFirst, afterSecond, afterUndo }),
    );
    await ap.close();
  }

  // 6) Held alt+c for 2 seconds writes NOTHING in fields
  {
    const hp = await makeOneKeyPage('/army-14', { mem: refMemory, height: 900 });
    await pause(500);
    await hp.keyboard.down('Alt');
    await hp.keyboard.down('KeyC');
    // Also simulate repeated Chrome manifest command pulses every 300ms while held.
    for (let i = 0; i < 6; i += 1) {
      await pause(330);
      await hp.evaluate(() => window.__harnessSend({ type: 'shortcut-triggered', action: 'catAction' }));
    }
    await hp.keyboard.up('KeyC');
    await hp.keyboard.up('Alt');
    await pause(300);
    const heldFilled = await hp.evaluate(() => [...document.querySelectorAll('#big-form input')].filter((i) => i.value.length > 0).length);
    check('alt+c held for 2s (including repeated command triggers) writes nothing', heldFilled === 0, String(heldFilled));
    await hp.close();
  }

  // 7) Tab fills 1 field only; Alt+K then typing keeps typed value even after Alt+C
  {
    const kp = await makeOneKeyPage('/ref-form?nobanner=1', { mem: refMemory });
    await pause(500);
    await pressAltC(kp);
    await pause(1000);
    await kp.keyboard.press('Tab');
    await pause(280);
    const afterTab = await kp.evaluate(() => ({
      first: document.getElementById('rf-first').value,
      last: document.getElementById('rf-last').value,
      email: document.getElementById('rf-email').value,
    }));
    await pressAltK(kp);
    await pause(100);
    await kp.keyboard.type('X');
    await pause(450);
    await pressAltC(kp);
    await pause(900);
    const afterAll = await kp.evaluate(() => ({
      first: document.getElementById('rf-first').value,
      last: document.getElementById('rf-last').value,
      email: document.getElementById('rf-email').value,
      phone: document.getElementById('rf-phone').value,
      city: document.getElementById('rf-city').value,
      school: document.getElementById('rf-school').value,
      why: document.getElementById('rf-why').value,
    }));
    check(
      'tab fills 1 field only; alt+k + typing keeps edited value even after alt+c',
      afterTab.first === 'Lea' && afterTab.last === '' && afterAll.last === 'MartinX' && afterAll.email === 'lea@example.com' && afterAll.school === 'Lille University' && afterAll.why === '',
      JSON.stringify({ afterTab, afterAll }),
    );
    await kp.close();
  }

  // 8) Before consent, blocked site, or catProactive off: no cat and no proactive search
  {
    const preP = await makeOneKeyPage('/cmp-banner', { consented: false, mem: refMemory });
    await pause(800);
    const preHas = await preP.evaluate(() => Boolean(window.__twShadows[0]?.querySelector('[data-big-cat], [data-cat-hint]')));
    await preP.close();

    const offP = await makeOneKeyPage('/cmp-banner', { mem: refMemory, settings: { catProactive: false } });
    await pause(800);
    const offBefore = await offP.evaluate(() => Boolean(window.__twShadows[0]?.querySelector('[data-big-cat], [data-cat-hint]')));
    await pressAltC(offP);
    await pause(2300);
    const offAfter = await offP.evaluate(() => ({ reject: window.__rejectClicks, accept: window.__acceptClicks }));
    await offP.close();

    const blkP = await makeOneKeyPage('/cmp-banner', { mem: refMemory, settings: { blockedDomains: ['127.0.0.1'] } });
    await pause(800);
    const blkHas = await blkP.evaluate(() => Boolean(window.__twShadows[0]?.querySelector('[data-big-cat], [data-cat-hint]')));
    await blkP.close();

    check(
      'no cat before consent, on blocked site, or when setting off (and alt+c still knocks down on demand)',
      !preHas && !blkHas && !offBefore && offAfter.reject === 1 && offAfter.accept === 0,
      JSON.stringify({ preHas, blkHas, offBefore, offAfter }),
    );
  }

  // 9) Search, login, and newsletter pages: no fill hint
  for (const [pathName, label] of [
    ['/proactive-search', 'search page'],
    ['/proactive-login', 'login page'],
    ['/proactive-newsletter', 'newsletter page'],
  ]) {
    const np = await makeOneKeyPage(pathName, { mem: refMemory });
    await pause(700);
    const hintOn = await np.evaluate(() => window.__twShadows[0]?.querySelector('[data-cat-hint]')?.dataset.on === 'true');
    check(`${label}: no fill hint`, !hintOn, String(hintOn));
    await np.close();
  }

  // 9b) Proactive hint updates on Tab, on hand typing (zero extra memory reads), hides < 3, never covers fields, alt+c still works
  {
    // A) Fill 5 fields one by one with Tab
    const pTab = await makeOneKeyPage('/proactive-5', { mem: refMemory, width: 900, height: 620 });
    await pTab.evaluate(() => {
      window.__memReads = 0;
      const origGet = chrome.storage.local.get.bind(chrome.storage.local);
      chrome.storage.local.get = (keys) => {
        if (keys === 'memory' || (Array.isArray(keys) && keys.includes('memory'))) {
          window.__memReads += 1;
        }
        return origGet(keys);
      };
    });
    await pause(900);
    const initial = await pTab.evaluate(() => ({
      text: window.__twShadows[0]?.querySelector('[data-cat-hint]')?.textContent ?? '',
      on: window.__twShadows[0]?.querySelector('[data-cat-hint]')?.dataset.on ?? null,
      memReads: window.__memReads,
    }));
    await pTab.click('#p5-first');
    await pause(220);
    // Snapshot memReads after single-field cat focused #p5-first once; recounts must add 0 reads.
    const tabBaseline = await pTab.evaluate(() => window.__memReads);
    await pTab.keyboard.press('Tab');
    await pause(450);
    const after1 = await pTab.evaluate(() => ({
      text: window.__twShadows[0]?.querySelector('[data-cat-hint]')?.textContent ?? '',
      on: window.__twShadows[0]?.querySelector('[data-cat-hint]')?.dataset.on ?? null,
      memReads: window.__memReads,
    }));
    await pTab.keyboard.press('Tab');
    await pause(450);
    const after2 = await pTab.evaluate(() => ({
      text: window.__twShadows[0]?.querySelector('[data-cat-hint]')?.textContent ?? '',
      on: window.__twShadows[0]?.querySelector('[data-cat-hint]')?.dataset.on ?? null,
      memReads: window.__memReads,
    }));
    await pTab.keyboard.press('Tab');
    await pause(450);
    const after3 = await pTab.evaluate(() => ({
      on: window.__twShadows[0]?.querySelector('[data-cat-hint]')?.dataset.on ?? null,
      memReads: window.__memReads,
    }));
    // Clear one field back -> hint must NOT come back; Alt+C must still fill the remaining fields!
    await pTab.click('#p5-first');
    await pTab.keyboard.down('Control');
    await pTab.keyboard.press('a');
    await pTab.keyboard.up('Control');
    await pTab.keyboard.press('Backspace');
    await pause(450);
    const afterClear = await pTab.evaluate(() => ({
      on: window.__twShadows[0]?.querySelector('[data-cat-hint]')?.dataset.on ?? null,
    }));
    await pressAltC(pTab);
    await pause(800);
    const armyAfterHidden = await pTab.evaluate(() => ({
      cats: window.__twShadows[0]?.querySelectorAll('[data-cat-peek]').length ?? 0,
    }));
    check(
      'proactive hint updates on Tab (5->4->3->hidden), zero extra memory reads, alt+c still works',
      initial.on === 'true' &&
        initial.text.includes('fill 5 fields') &&
        after1.on === 'true' &&
        after1.text.includes('fill 4 fields') &&
        after2.on === 'true' &&
        after2.text.includes('fill 3 fields') &&
        after3.on === null &&
        after3.memReads === tabBaseline &&
        afterClear.on === null &&
        armyAfterHidden.cats >= 3,
      JSON.stringify({ initial, tabBaseline, after1, after2, after3, afterClear, armyAfterHidden }),
    );
    await pTab.close();

    // B) Fill 5 fields one by one by hand (typing)
    const pHand = await makeOneKeyPage('/proactive-5', { mem: refMemory, width: 900, height: 620 });
    await pHand.evaluate(() => {
      window.__memReads = 0;
      const origGet = chrome.storage.local.get.bind(chrome.storage.local);
      chrome.storage.local.get = (keys) => {
        if (keys === 'memory' || (Array.isArray(keys) && keys.includes('memory'))) {
          window.__memReads += 1;
        }
        return origGet(keys);
      };
    });
    await pause(900);
    const h0 = await pHand.evaluate(() => ({
      text: window.__twShadows[0]?.querySelector('[data-cat-hint]')?.textContent ?? '',
      memReads: window.__memReads,
    }));
    await pHand.click('#p5-first');
    await pause(120);
    const handBaseline = await pHand.evaluate(() => window.__memReads);
    await pHand.keyboard.type('X');
    await pause(420);
    const h1 = await pHand.evaluate(() => window.__twShadows[0]?.querySelector('[data-cat-hint]')?.textContent ?? '');
    await pHand.click('#p5-last');
    await pHand.keyboard.type('Y');
    await pause(420);
    const h2 = await pHand.evaluate(() => window.__twShadows[0]?.querySelector('[data-cat-hint]')?.textContent ?? '');
    await pHand.click('#p5-email');
    await pHand.keyboard.type('z@example.com');
    await pause(420);
    const h3 = await pHand.evaluate(() => ({
      on: window.__twShadows[0]?.querySelector('[data-cat-hint]')?.dataset.on ?? null,
      memReads: window.__memReads,
    }));
    check(
      'proactive hint updates on manual typing (5->4->3->hidden) with zero extra memory reads',
      h0.text.includes('fill 5 fields') &&
        h1.includes('fill 4 fields') &&
        h2.includes('fill 3 fields') &&
        h3.on === null &&
        h3.memReads === handBaseline,
      JSON.stringify({ h0, handBaseline, h1, h2, h3 }),
    );
    await pHand.close();

    // C) Small window: field in bottom-right corner shifts hint to left; fields in both corners hide hint
    const pCorner = await makeOneKeyPage('/proactive-5?corner=right', { mem: refMemory, width: 640, height: 420 });
    await pause(900);
    const cRight = await pCorner.evaluate(() => {
      const h = window.__twShadows[0]?.querySelector('[data-cat-hint]');
      const hr = h?.getBoundingClientRect().toJSON() ?? null;
      const fields = [...document.querySelectorAll('input')].map((i) => i.getBoundingClientRect().toJSON());
      const overlaps = (a, b) => a && b && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
      return {
        on: h?.dataset.on ?? null,
        corner: h?.dataset.corner ?? 'right',
        touchesField: fields.some((f) => overlaps(hr, f)),
      };
    });
    await pCorner.close();

    const pBoth = await makeOneKeyPage('/proactive-5?corner=both', { mem: refMemory, width: 520, height: 320 });
    await pause(900);
    const cBoth = await pBoth.evaluate(() => ({
      on: window.__twShadows[0]?.querySelector('[data-cat-hint]')?.dataset.on ?? null,
    }));
    await pressAltC(pBoth);
    await pause(800);
    const bothAltC = await pBoth.evaluate(() => ({
      cats: window.__twShadows[0]?.querySelectorAll('[data-cat-peek]').length ?? 0,
    }));
    check(
      'proactive hint avoids fields in corner (switches to left, hides if both blocked, alt+c still works)',
      cRight.on === 'true' &&
        cRight.corner === 'left' &&
        !cRight.touchesField &&
        cBoth.on === null &&
        bothAltC.cats >= 3,
      JSON.stringify({ cRight, cBoth, bothAltC }),
    );
    await pBoth.close();
  }

  // 10) Visual side-by-side comparisons against .scratch/ui/ref-*.png at 900x620 (light & dark)
  const refDir = resolve(root, '.scratch/ui');
  const compareLightBanner = await makeOneKeyPage('/ref-form', { mem: refMemory });
  await pause(1200);
  const bannerMetrics = await compareLightBanner.evaluate(() => {
    const sr = window.__twShadows[0];
    const h = sr?.querySelector('[data-cat-hint]');
    const b = sr?.querySelector('[data-big-cat]');
    const bn = document.getElementById('banner');
    return {
      hintText: h?.textContent ?? '',
      hintRect: h?.getBoundingClientRect().toJSON() ?? null,
      hintBg: h ? getComputedStyle(h).backgroundColor : '',
      hintColor: h ? getComputedStyle(h).color : '',
      bigRect: b?.getBoundingClientRect().toJSON() ?? null,
      svgRect: b?.querySelector('svg')?.getBoundingClientRect().toJSON() ?? null,
      bannerRect: bn?.getBoundingClientRect().toJSON() ?? null,
    };
  });
  const bannerShot = await compareLightBanner.screenshot();
  await composeSideBySide(join(refDir, 'ref-1-cookies.png'), bannerShot, 'compare-1-cookies-light.png');
  check(
    'ref-1 banner metrics match maquette (hint <= 2px, big svg 172x70.6, colors exact)',
    bannerMetrics.hintRect &&
      Math.abs(bannerMetrics.hintRect.bottom - 468) <= 2 &&
      Math.abs(bannerMetrics.hintRect.right - 876) <= 2 &&
      Math.abs(bannerMetrics.svgRect.width - 172) <= 2 &&
      Math.abs(bannerMetrics.svgRect.height - 70.6) <= 2 &&
      bannerMetrics.hintBg === 'rgb(255, 255, 255)' &&
      bannerMetrics.hintColor === 'rgb(57, 66, 74)',
    JSON.stringify(bannerMetrics),
  );
  await compareLightBanner.close();

  const compareLightHint = await makeOneKeyPage('/ref-form?nobanner=1', { mem: refMemory });
  await pause(900);
  const hintMetrics = await compareLightHint.evaluate(() => {
    const h = window.__twShadows[0]?.querySelector('[data-cat-hint]');
    return {
      text: h?.textContent ?? '',
      rect: h?.getBoundingClientRect().toJSON() ?? null,
      bg: h ? getComputedStyle(h).backgroundColor : '',
      color: h ? getComputedStyle(h).color : '',
      font: h ? getComputedStyle(h).fontFamily : '',
    };
  });
  const hintShot = await compareLightHint.screenshot();
  await composeSideBySide(join(refDir, 'ref-2-proposition.png'), hintShot, 'compare-2-hint-light.png');
  check(
    'ref-2 proactive hint matches maquette (fill 6 fields, <= 2px, Host font)',
    hintMetrics.text.includes('fill 6 fields') &&
      hintMetrics.rect &&
      Math.abs(hintMetrics.rect.bottom - 600) <= 2 &&
      Math.abs(hintMetrics.rect.right - 876) <= 2 &&
      hintMetrics.bg === 'rgb(255, 255, 255)',
    JSON.stringify(hintMetrics),
  );
  await compareLightHint.close();

  const compareDarkArmy = await makeOneKeyPage('/ref-form?nobanner=1&dark=1', { mem: refMemory });
  await pause(600);
  await pressAltC(compareDarkArmy);
  await pause(1100);
  const darkArmyMetrics = await compareDarkArmy.evaluate(() => {
    const sr = window.__twShadows[0];
    const line = sr?.querySelector('[data-key-line]');
    const cat = sr?.querySelector('[data-cat-peek]');
    const cats = sr?.querySelectorAll('[data-cat-peek]').length ?? 0;
    const firstInput = document.getElementById('rf-first')?.getBoundingClientRect().toJSON() ?? null;
    return {
      cats,
      catRect: cat?.getBoundingClientRect().toJSON() ?? null,
      firstInput,
      lineRect: line?.getBoundingClientRect().toJSON() ?? null,
      lineBg: line ? getComputedStyle(line).backgroundColor : '',
      lineColor: line ? getComputedStyle(line).color : '',
      lineBorder: line ? getComputedStyle(line).borderColor : '',
      lineCorner: line?.dataset.corner,
      lineText: line?.textContent ?? '',
    };
  });
  const darkArmyShot = await compareDarkArmy.screenshot();
  await composeSideBySide(join(refDir, 'ref-3-armee-sombre.png'), darkArmyShot, 'compare-3-army-dark.png');
  check(
    'ref-3 dark army & key line match maquette (6 cats, corner line, exact dark colors)',
    darkArmyMetrics.cats === 6 &&
      darkArmyMetrics.lineCorner === 'true' &&
      darkArmyMetrics.lineBg === 'rgb(31, 34, 38)' &&
      darkArmyMetrics.lineColor === 'rgb(228, 231, 234)' &&
      darkArmyMetrics.lineBorder === 'rgb(67, 73, 79)' &&
      darkArmyMetrics.lineRect &&
      Math.abs(darkArmyMetrics.lineRect.bottom - 600) <= 2 &&
      Math.abs(darkArmyMetrics.lineRect.right - 876) <= 2 &&
      Math.abs(darkArmyMetrics.catRect.right - (darkArmyMetrics.firstInput.right - 9)) <= 2,
    JSON.stringify(darkArmyMetrics),
  );
  await compareDarkArmy.close();

  const compareLightArmy = await makeOneKeyPage('/ref-form?nobanner=1', { mem: refMemory });
  await pause(600);
  await pressAltC(compareLightArmy);
  await pause(1100);
  const lightArmyShot = await compareLightArmy.screenshot();
  await composeSideBySide(join(refDir, 'ref-5-brouillon.png'), lightArmyShot, 'compare-4-army-light.png');
  await pause(500);
  await pressAltC(compareLightArmy);
  await pause(900);
  const filledShot = await compareLightArmy.screenshot();
  await composeSideBySide(join(refDir, 'ref-6-rempli.png'), filledShot, 'compare-5-filled-light.png');
  await compareLightArmy.close();

  const compareDarkBanner = await makeOneKeyPage('/ref-form?dark=1', { mem: refMemory });
  await pause(1200);
  const darkBannerShot = await compareDarkBanner.screenshot();
  await composeSideBySide(join(refDir, 'ref-1-cookies.png'), darkBannerShot, 'compare-6-cookies-dark.png');
  await compareDarkBanner.close();

  say('  saved side-by-side comparisons: compare-1-cookies-light.png .. compare-6-cookies-dark.png');

  // ----------------------------------------- ask local field count (7 scenarios)
  say('\nask local field count: 6 known, 2 known, 1 singular, 5 of 8, 0 known, hint off, hint dismissed, password');
  const countMem = {
    entries: {
      'self:first_name': { questionKey: 'self:first_name', displayLabel: 'first name', personScope: 'self', answers: [{ id: 'c1', value: 'Lea', updatedAt: 100 }] },
      'self:last_name': { questionKey: 'self:last_name', displayLabel: 'last name', personScope: 'self', answers: [{ id: 'c2', value: 'Martin', updatedAt: 100 }] },
      'self:email': { questionKey: 'self:email', displayLabel: 'email', personScope: 'self', answers: [{ id: 'c3', value: 'lea@example.com', updatedAt: 100 }] },
      'self:phone': { questionKey: 'self:phone', displayLabel: 'phone', personScope: 'self', answers: [{ id: 'c4', value: '06 39 98 12 34', updatedAt: 100 }] },
      'self:city': { questionKey: 'self:city', displayLabel: 'city', personScope: 'self', answers: [{ id: 'c5', value: 'Lille', updatedAt: 100 }] },
      'self:country': { questionKey: 'self:country', displayLabel: 'country', personScope: 'self', answers: [{ id: 'c6', value: 'France', updatedAt: 100 }] },
    },
    sitePreferences: {},
    ignoredSites: [],
  };
  const checkAskCount = async (label, mode, extraSettings = {}, dismissHintFirst = false) => {
    const cp = await browser.newPage();
    cp.on('pageerror', (err) => problems.push(`count(${label}): ${err.message}`));
    await cp.evaluateOnNewDocument(() => {
      const orig = Element.prototype.attachShadow;
      window.__cntShadows = [];
      Element.prototype.attachShadow = function (init) {
        const sr = orig.call(this, init);
        if (this.id === 'tabwhisker-host') window.__cntShadows.push(sr);
        return sr;
      };
    });
    await cp.evaluateOnNewDocument(shim);
    await cp.goto(`${origin}/count-page?mode=${mode}`, { waitUntil: 'load' });
    await cp.evaluate(({ mem, st }) => {
      localStorage.clear();
      localStorage.setItem('local:consent', JSON.stringify({ version: 1, date: '2026-12-28T00:00:00.000Z' }));
      localStorage.setItem('local:memory', JSON.stringify(mem));
      localStorage.setItem('local:settings', JSON.stringify({ autofillMode: 'suggest', ...st }));
    }, { mem: countMem, st: extraSettings });
    await cp.addScriptTag({ url: `${origin}/content.js` });
    await pause(dismissHintFirst ? 900 : 300);
    if (dismissHintFirst) {
      await cp.evaluate(() => {
        const sr = window.__cntShadows[window.__cntShadows.length - 1];
        const dismissBtn = sr?.querySelector('[data-cat-hint] button, [data-cat-hint-dismiss]');
        if (dismissBtn) dismissBtn.click();
      });
      await cp.keyboard.press('Escape');
      await pause(250);
    }
    await cp.evaluate(() => window.__harnessDeliver({ type: 'show-window' }));
    await pause(800);
    const cf = cp.frames().find((f) => f.url().startsWith(panelUrl));
    const state = await cf.evaluate(() => ({
      text: document.querySelector('.here')?.textContent?.trim() ?? '',
      h2: document.querySelector('.here h2')?.textContent?.trim() ?? '',
      fillBtn: document.querySelector('[data-action="fill-known"]')?.textContent?.trim() ?? null,
      fieldState: document.querySelector('[data-field-state]')?.getAttribute('data-field-state') ?? null,
    }));
    let clickedAction = null;
    if (state.fillBtn && mode === '6') {
      await cf.$eval('[data-action="fill-known"]', (b) => b.click());
      await pause(200);
      clickedAction = await cp.evaluate(() => window.__harnessLastShortcut ?? null);
    }
    await cp.close();
    return { ...state, clickedAction };
  };

  const c6 = await checkAskCount('6-known', '6', { catProactive: true });
  check('ask count: 6 known fields + key triggers alt+c action', c6.h2 === 'i know all 6 fields on this page.' && Boolean(c6.fillBtn?.includes('fill 6 fields')) && c6.clickedAction === 'catAction', JSON.stringify(c6));
  const c2 = await checkAskCount('2-known', '2', { catProactive: true });
  check('ask count: 2 known fields says both fields', c2.h2 === 'i know both fields on this page.' && Boolean(c2.fillBtn?.includes('fill 2 fields')), JSON.stringify(c2));
  const c1 = await checkAskCount('1-known', '1', { catProactive: true });
  check('ask count: 1 known field uses singular sentence', c1.h2 === 'i know the 1 field on this page.' && Boolean(c1.fillBtn?.includes('fill 1 field')), JSON.stringify(c1));
  const c58 = await checkAskCount('5of8', '5of8', { catProactive: true });
  check('ask count: 5 of 8 fields known', c58.h2 === 'i know 5 of the 8 fields here.' && Boolean(c58.fillBtn?.includes('fill 5 fields')), JSON.stringify(c58));
  const c0 = await checkAskCount('0-known', '0', { catProactive: true });
  check('ask count: 0 known shows nothing to fill', c0.h2 === 'nothing to fill on this page.' && c0.fillBtn === null && c0.text.includes('ask me something about it.'), JSON.stringify(c0));
  const cIfr = await checkAskCount('iframe-only', 'iframe', { catProactive: true });
  check('ask count: 0 known with large visible iframe says ask me something only', cIfr.h2 === '' && cIfr.text === 'ask me something about this page.' && cIfr.fillBtn === null, JSON.stringify(cIfr));
  const cOff = await checkAskCount('hint-off', '6', { catProactive: false });
  check('ask count: works even when proactive hint is disabled', cOff.h2 === 'i know all 6 fields on this page.' && Boolean(cOff.fillBtn?.includes('fill 6 fields')), JSON.stringify(cOff));
  const cDis = await checkAskCount('hint-dismissed', '6', { catProactive: true }, true);
  check('ask count: works even after proactive hint is dismissed', cDis.h2 === 'i know all 6 fields on this page.' && Boolean(cDis.fillBtn?.includes('fill 6 fields')), JSON.stringify(cDis));
  const cPw = await checkAskCount('password', 'pw', { catProactive: true });
  check('ask count: password form reports nothing to fill and no key', cPw.h2 === 'nothing to fill on this page.' && cPw.fillBtn === null, JSON.stringify(cPw));

  // all done after filling all known fields + login blocked message + fast drag
  {
    const donePage = await browser.newPage();
    donePage.on('pageerror', (err) => problems.push(`done-page: ${err.message}`));
    await donePage.evaluateOnNewDocument(shim);
    await donePage.goto(`${origin}/count-page?mode=6`, { waitUntil: 'load' });
    await donePage.evaluate((mem) => {
      localStorage.clear();
      localStorage.setItem('local:consent', JSON.stringify({ version: 1, date: '2026-12-28T00:00:00.000Z' }));
      localStorage.setItem('local:memory', JSON.stringify(mem));
      localStorage.setItem('local:settings', JSON.stringify({ autofillMode: 'suggest', catProactive: true }));
    }, countMem);
    await donePage.addScriptTag({ url: `${origin}/content.js` });
    await pause(300);
    await donePage.evaluate(() => window.__harnessDeliver({ type: 'show-window' }));
    await pause(750);
    await donePage.evaluate(() => {
      for (const id of ['cf1', 'cf2', 'cf3', 'cf4', 'cf5', 'cf6']) {
        const el = document.getElementById(id);
        if (el) {
          el.value = 'filled';
          el.dispatchEvent(new Event('input', { bubbles: true }));
        }
      }
      const ch = new BroadcastChannel('tabwhisker-harness');
      ch.postMessage({
        kind: 'broadcast',
        message: {
          type: 'autofill-applied',
          result: { ok: true, appliedCount: 6, skippedCount: 0, outcomes: [] },
          remainingPlan: null,
          source: 'memory',
        },
      });
      ch.close();
    });
    await pause(650);
    const df = donePage.frames().find((f) => f.url().startsWith(panelUrl));
    const doneState = await df.evaluate(() => ({
      h2: document.querySelector('.here h2')?.textContent?.trim() ?? '',
      fieldState: document.querySelector('[data-field-state]')?.getAttribute('data-field-state') ?? null,
    }));
    check('ask count: after filling all known fields shows all done', doneState.h2 === 'all done. read it before you send it.' && doneState.fieldState === 'done', JSON.stringify(doneState));
    await donePage.close();
  }

  // 5 known of 6: after filling 5 says "1 field left for you.", then manual 6th switches to "all done"
  {
    const leftPage = await browser.newPage();
    leftPage.on('pageerror', (err) => problems.push(`left-page: ${err.message}`));
    await leftPage.evaluateOnNewDocument(shim);
    await leftPage.goto(`${origin}/count-page?mode=5of6`, { waitUntil: 'load' });
    await leftPage.evaluate((mem) => {
      localStorage.clear();
      localStorage.setItem('local:consent', JSON.stringify({ version: 1, date: '2026-12-28T00:00:00.000Z' }));
      localStorage.setItem('local:memory', JSON.stringify(mem));
      localStorage.setItem('local:settings', JSON.stringify({ autofillMode: 'suggest', catProactive: true }));
    }, countMem);
    await leftPage.addScriptTag({ url: `${origin}/content.js` });
    await pause(300);
    await leftPage.evaluate(() => window.__harnessDeliver({ type: 'show-window' }));
    await pause(750);
    await leftPage.evaluate(() => {
      for (const id of ['cf1', 'cf2', 'cf3', 'cf4', 'cf5']) {
        const el = document.getElementById(id);
        if (el) {
          el.value = 'filled';
          el.dispatchEvent(new Event('input', { bubbles: true }));
        }
      }
      const ch = new BroadcastChannel('tabwhisker-harness');
      ch.postMessage({
        kind: 'broadcast',
        message: {
          type: 'autofill-applied',
          result: { ok: true, appliedCount: 5, skippedCount: 0, outcomes: [] },
          remainingPlan: null,
          source: 'memory',
        },
      });
      ch.close();
    });
    await pause(650);
    const lf = leftPage.frames().find((f) => f.url().startsWith(panelUrl));
    const after5 = await lf.evaluate(() => ({
      h2: document.querySelector('.here h2')?.textContent?.trim() ?? '',
      fieldState: document.querySelector('[data-field-state]')?.getAttribute('data-field-state') ?? null,
    }));
    await leftPage.evaluate(() => {
      const el = document.getElementById('cf6');
      if (el) {
        el.value = 'blue';
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    await pause(650);
    const after6 = await lf.evaluate(() => ({
      h2: document.querySelector('.here h2')?.textContent?.trim() ?? '',
      fieldState: document.querySelector('[data-field-state]')?.getAttribute('data-field-state') ?? null,
    }));
    check(
      'ask count: 5 of 6 filled says 1 field left for you, then manual 6th switches to all done',
      after5.h2 === '1 field left for you.' &&
        after5.fieldState === 'left' &&
        after6.h2 === 'all done. read it before you send it.' &&
        after6.fieldState === 'done',
      JSON.stringify({ after5, after6 }),
    );
    await leftPage.close();
  }

  {
    const loginPage = await browser.newPage();
    loginPage.on('pageerror', (err) => problems.push(`login-page: ${err.message}`));
    await loginPage.evaluateOnNewDocument(shim);
    await loginPage.goto(`${origin}/login`, { waitUntil: 'load' });
    await loginPage.evaluate((mem) => {
      localStorage.clear();
      localStorage.setItem('local:consent', JSON.stringify({ version: 1, date: '2026-12-28T00:00:00.000Z' }));
      localStorage.setItem('local:memory', JSON.stringify(mem));
      localStorage.setItem('local:settings', JSON.stringify({ autofillMode: 'suggest', catProactive: true }));
      window.__harnessPageStatus = {
        ok: true,
        url: location.href,
        title: document.title,
        decision: {
          allowed: false,
          allowAutofill: false,
          allowCapture: false,
          allowSiteCache: false,
          category: 'other',
          blockedCategory: 'auth',
          reason: 'protected login / auth page — tabwhisker never autofills credentials or 2fa.',
        },
      };
    }, countMem);
    await loginPage.addScriptTag({ url: `${origin}/content.js` });
    await pause(300);
    await loginPage.evaluate(() => window.__harnessDeliver({ type: 'show-window' }));
    await pause(750);
    const lf = loginPage.frames().find((f) => f.url().startsWith(panelUrl));
    const loginText = await lf.evaluate(() => ({
      h2: document.querySelector('.here h2')?.textContent?.trim() ?? '',
      all: document.querySelector('[data-site-blocked-banner]')?.textContent?.trim() ?? '',
    }));
    check(
      'login page shows simple sentence without category or em-dash',
      loginText.h2 === 'this is a login page. i never touch passwords.' && !loginText.all.includes('(') && !loginText.all.includes('—'),
      JSON.stringify(loginText),
    );
    await loginPage.close();
  }

  // fast drag: 300px left in 8 steps of 8ms, then 90px up in 6 steps of 10ms
  {
    const dragPage = await browser.newPage();
    dragPage.on('pageerror', (err) => problems.push(`fast-drag: ${err.message}`));
    await dragPage.setViewport({ width: 1280, height: 860 });
    await dragPage.evaluateOnNewDocument(() => {
      const orig = Element.prototype.attachShadow;
      window.__dragShadows = [];
      Element.prototype.attachShadow = function (init) {
        const sr = orig.call(this, init);
        if (this.id === 'tabwhisker-host') window.__dragShadows.push(sr);
        return sr;
      };
    });
    await dragPage.evaluateOnNewDocument(shim);
    await dragPage.goto(`${origin}/count-page?mode=2`, { waitUntil: 'load' });
    await dragPage.evaluate((mem) => {
      localStorage.clear();
      localStorage.setItem('local:consent', JSON.stringify({ version: 1, date: '2026-12-28T00:00:00.000Z' }));
      localStorage.setItem('local:memory', JSON.stringify(mem));
      localStorage.setItem('local:geometry', JSON.stringify({ side: 'right', dx: 40, edge: 'top', dy: 140, w: 400, h: 420 }));
    }, countMem);
    await dragPage.addScriptTag({ url: `${origin}/content.js` });
    await pause(350);
    await dragPage.evaluate(() => window.__harnessDeliver({ type: 'show-window' }));
    await pause(750);
    const getBox = () =>
      dragPage.evaluate(() => {
        const sr = window.__dragShadows[window.__dragShadows.length - 1];
        const w = sr?.querySelector('.window');
        const s = sr?.querySelector('.sheet');
        if (!w) return null;
        const r = w.getBoundingClientRect();
        return { x: r.x, y: r.y, sheetActive: s?.dataset.active ?? null };
      });
    const before = await getBox();
    const df = dragPage.frames().find((f) => f.url().startsWith(panelUrl));
    const grab = await df.$eval('[data-titlebar]', (el) => {
      const mark = el.querySelector('.mark');
      const r = mark ? mark.getBoundingClientRect() : el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    const sx = before.x + grab.x;
    const sy = before.y + grab.y;
    await dragPage.mouse.move(sx, sy);
    await dragPage.mouse.down();
    for (let i = 1; i <= 8; i += 1) {
      await dragPage.mouse.move(sx - (300 * i) / 8, sy);
      await pause(8);
    }
    for (let i = 1; i <= 6; i += 1) {
      await dragPage.mouse.move(sx - 300, sy - (90 * i) / 6);
      await pause(10);
    }
    await dragPage.mouse.up();
    await pause(250);
    const after = await getBox();
    const inp = await dragPage.$eval('#cf1', (el) => {
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    await dragPage.mouse.click(inp.x, inp.y);
    await pause(100);
    const activeId = await dragPage.evaluate(() => document.activeElement?.id ?? null);
    check(
      'fast drag lands within 2px and leaves page input clickable',
      Boolean(after) &&
        Math.abs(after.x - (before.x - 300)) <= 2 &&
        Math.abs(after.y - (before.y - 90)) <= 2 &&
        after.sheetActive === null &&
        activeId === 'cf1',
      JSON.stringify({ before, after, activeId }),
    );
    await dragPage.close();
  }

  // ----------------------------------------------------------------- errors
  say('');
  if (problems.length) {
    for (const problem of problems.slice(0, 10)) say(`  note: ${problem}`);
  }
  check('no uncaught errors in the ui', problems.length === 0, `${problems.length} logged`);

  say(`\n${failures === 0 ? 'all checks passed' : `${failures} check(s) failed`}`);
  writeFileSync(resolve(out, 'smoke.log'), `${log.join('\n')}\n`);
} finally {
  await browser.close();
  server.close();
  iframeServer.close();
}

process.exit(failures === 0 ? 0 : 1);
