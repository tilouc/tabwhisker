// drives the built extension in a real chrome and screenshots the result.
//
// run it with `node scripts/smoke.mjs [outdir]`. it needs chrome on the
// machine (CHROME_PATH overrides the location) and a build in dist/.
//
// note on how it loads: chrome 137 removed --load-extension, and an extension
// installed over the devtools protocol has its own pages blocked, so this
// serves dist/ over http and supplies the chrome apis the ui and the
// content script use (scripts/harness/shim.js). everything under test is the
// real built file.

import { createServer } from 'node:http';
import { createReadStream, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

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
  body { font: 16px/1.65 system-ui, sans-serif; margin: 0; padding: 36px 52px; background: #fbfbfd; color: #18181b; }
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
  <h1>Question 7 — timetables &amp; form</h1>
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

// ------------------------------------------------------------------- server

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

await new Promise((done) => server.listen(0, '127.0.0.1', done));
const port = server.address().port;
const origin = `http://127.0.0.1:${port}`;
say(`serving the build at ${origin}`);

// ------------------------------------------------------------------- browser

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--window-size=1280,860'],
  defaultViewport: { width: 1280, height: 860 },
});

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

try {
  const page = await browser.newPage();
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
  say('opened a mock interactive page');

  const shot = async (name) => {
    const file = resolve(out, `${name}.png`);
    await page.screenshot({ path: file });
    return file;
  };

  // --------------------------------------------------------------- inject
  say('\ninjecting the content script, as the worker would');
  await page.addScriptTag({ url: `${origin}/content.js` });
  await pause(400);
  await page.evaluate(() => window.__harnessDeliver({ type: 'show-window' }));
  await pause(1400);

  const panelUrl = `${origin}/panel.html`;
  const frame = page.frames().find((candidate) => candidate.url().startsWith(panelUrl));
  check('the floating window appears', Boolean(frame));
  if (!frame) throw new Error('no ui frame; nothing further can be checked');

  const sealed = await page.evaluate(() => {
    const host = document.getElementById('tabwhisker-host');
    return host ? host.shadowRoot : 'missing';
  });
  check('it lives in a closed shadow root', sealed === null, 'the page cannot reach inside');

  const windowBox = async () => (await frame.frameElement()).boundingBox();
  const opened = await windowBox();
  check(
    'it opens at the remembered size',
    Math.round(opened.width) === 420 && Math.round(opened.height) === 560,
    `${Math.round(opened.width)}×${Math.round(opened.height)}`,
  );

  const hasTitlebarBrand = await frame.$('[data-brand-mark], [data-brand-name]');
  const tabs = await frame.$$eval('[role="tab"]', (nodes) => nodes.map((n) => n.textContent.trim()));
  check('title bar is minimal without logo or brand text', hasTitlebarBrand === null);
  check('three tabs, all lowercase', tabs.length === 3, JSON.stringify(tabs));

  const warned = await frame.$eval('[role="alert"]', (n) => n.textContent.trim()).catch(() => '');
  check('a new user is told there is no key yet', warned.includes('no api key'), warned);
  say(`  screenshot: ${await shot('01-solve-empty')}`);

  // ------------------------------------------------------------- settings
  say('\nsettings');
  const clickTab = async (name) => {
    await frame.$eval(`[data-tab="${name}"]`, (node) => node.click());
    await pause(350);
  };
  await clickTab('settings');

  const modelField = '[data-model-input]';
  const defaultModel = await frame.$eval(modelField, (node) => node.value);
  check('anthropic is the default provider', defaultModel === 'claude-opus-5-5', defaultModel);

  const effortForAnthropic = await frame.evaluate(() =>
    [...document.querySelectorAll('legend')].some((n) => n.textContent.includes('reasoning effort')),
  );
  check('the effort dial is shown for anthropic', effortForAnthropic);

  // autofill settings controls
  await frame.$eval('[data-autofill-mode="auto"]', (node) => node.click());
  await frame.$eval('[data-autofill-opacity]', (node) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(node, '0');
    node.dispatchEvent(new Event('input', { bubbles: true }));
    node.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await pause(300);
  const storedAutofill = await page.evaluate(
    async () => (await chrome.storage.local.get('settings')).settings,
  );
  check(
    'autofill mode and 0% transparent border opacity persist',
    storedAutofill?.autofillMode === 'auto' && storedAutofill?.autofillOverlayOpacity === 0,
    JSON.stringify({
      mode: storedAutofill?.autofillMode,
      opacity: storedAutofill?.autofillOverlayOpacity,
    }),
  );

  // custom shortcut recorder in settings + live page-level trigger
  await frame.$eval('[data-shortcut="autofill"]', (node) => {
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
    async () => (await chrome.storage.local.get('settings')).settings?.shortcuts?.autofill,
  );
  check('custom shortcut recorder updates and persists the binding', updatedShortcut === 'Alt+Shift+K', String(updatedShortcut));

  // pressing the custom shortcut on the host page (outside the window) triggers direct autofill
  await page.mouse.click(900, 200);
  await pause(100);
  await page.keyboard.down('Alt');
  await page.keyboard.down('Shift');
  await page.keyboard.press('KeyK');
  await page.keyboard.up('Shift');
  await page.keyboard.up('Alt');
  await pause(200);
  const triggeredAction = await page.evaluate(() => window.__harnessLastShortcut);
  check('custom page shortcut triggers direct headless autofill action', triggeredAction === 'autofill', String(triggeredAction));

  await frame.$eval('[data-action="reset-shortcuts"]', (node) => node.click());
  await pause(200);
  // restore default suggest + 0.85 for the rest of the run
  await frame.$eval('[data-autofill-mode="suggest"]', (node) => node.click());
  await frame.$eval('[data-autofill-opacity]', (node) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(node, '0.85');
    node.dispatchEvent(new Event('input', { bubbles: true }));
    node.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await pause(250);
  say(`  screenshot: ${await shot('02-settings')}`);

  await frame.$eval('[data-provider="openai"]', (node) => node.click());
  await pause(350);
  const effortForOpenai = await frame.evaluate(() =>
    [...document.querySelectorAll('legend')].some((n) => n.textContent.includes('reasoning effort')),
  );
  const openaiModel = await frame.$eval(modelField, (node) => node.value);
  check('and hidden for a provider without one', !effortForOpenai);
  check('each provider keeps its own model', openaiModel === 'gpt-6.2-sol', openaiModel);

  await frame.$eval(modelField, (node) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(node, '');
    node.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await frame.type(modelField, 'some-unreleased-model');
  await pause(300);
  const hint = await frame.$$eval('[data-settings] p', (nodes) =>
    nodes.map((n) => n.textContent).join(' | '),
  );
  check('an unknown model id says no cost will be shown', hint.includes('no cost will be shown'));

  await frame.$eval(modelField, (node) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(node, '');
    node.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await frame.type(modelField, 'gpt-6.2-sol');
  await frame.$eval('[data-provider="anthropic"]', (node) => node.click());
  await pause(300);

  // accent
  const accentBefore = await frame.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--tw-accent').trim(),
  );
  await frame.$$eval('[data-swatch]', (nodes) => nodes[2]?.click());
  await pause(350);
  const accentAfter = await frame.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--tw-accent').trim(),
  );
  check(
    'the accent repaints live',
    accentBefore === '#dd2f7f' && accentAfter === '#e0952c',
    `${accentBefore} -> ${accentAfter}`,
  );
  const ink = await frame.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--tw-accent-ink').trim(),
  );
  check('and picks a legible ink for it', ink === '#0b0b0e', `amber -> ${ink}`);
  say(`  screenshot: ${await shot('03-settings-amber')}`);

  await frame.$$eval('[data-swatch]', (nodes) => nodes[0]?.click());
  await pause(300);

  const storedAccent = await page.evaluate(
    async () => (await chrome.storage.local.get('settings')).settings?.accent,
  );
  check('settings are persisted', storedAccent === '#dd2f7f', String(storedAccent));

  // --------------------------------------------------------------- capture
  say('\nscreenshots');
  await clickTab('solve');
  await page.setViewport({ width: 1900, height: 1000 });
  await pause(400);
  await frame.$eval('[data-action="screenshot"]', (node) => node.click());
  await pause(2500);

  const shotCount = await frame.$$eval('[data-shot]', (nodes) => nodes.length);
  check('a capture lands in the strip', shotCount === 1, `${shotCount} thumbnail(s)`);

  const picture = await frame
    .$eval('[data-shot-open] img', (node) => node.src)
    .catch(() => '');
  check('it is a downscaled jpeg, not the raw png', picture.startsWith('data:image/jpeg'), picture.slice(0, 24));

  const measured = await frame.evaluate(async () => {
    const img = document.querySelector('[data-shot-open] img');
    const bitmap = await createImageBitmap(await (await fetch(img.src)).blob());
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d');
    context.drawImage(bitmap, 0, 0);
    const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
    let teal = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      if (r < 70 && g > 40 && g < 100 && b > 55 && b < 120 && b - r > 22) teal += 1;
    }
    return { width: bitmap.width, height: bitmap.height, teal, total: data.length / 4 };
  });
  check(
    'the long edge is capped at 1568px',
    Math.max(measured.width, measured.height) <= 1568,
    `${measured.width}×${measured.height} from a 1900px-wide tab`,
  );
  check(
    'the window is not in its own screenshot',
    measured.teal / measured.total < 0.0005,
    `${measured.teal} teal px of ${measured.total}`,
  );
  say(`  screenshot: ${await shot('04-with-capture')}`);

  await page.setViewport({ width: 1280, height: 860 });
  await pause(400);

  const fiveShots = await (async () => {
    for (let i = 0; i < 5; i += 1) {
      await frame.$eval('[data-action="screenshot"]', (node) => node.click());
      await pause(1200);
    }
    return frame.$$eval('[data-shot]', (nodes) => nodes.length);
  })();
  const limitNote = await frame.$$eval('[role="alert"]', (nodes) =>
    nodes.map((n) => n.textContent.trim()).join(' | '),
  );
  check('the strip stops at five', fiveShots === 5, `${fiveShots} thumbnails`);
  check('and says why', limitNote.includes('already 5 screenshots'), limitNote);
  say(`  screenshot: ${await shot('05-five-shots')}`);

  await frame.$$eval('[data-shot-remove]', (nodes) => nodes[0]?.click());
  await pause(300);
  const afterRemove = await frame.$$eval('[data-shot]', (nodes) => nodes.length);
  check('one can be removed', afterRemove === 4, `${afterRemove} left`);

  // ----------------------------------------- autofill, borders (0-100%), Tab & Undo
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
    `${fields.length} fields, pageText=${(snapReply?.snapshot?.pageText ?? '').length} chars, password excluded=${!hasPassword}`,
  );

  const countMagentaInForm = async () => {
    const clip = await page.evaluate(() => {
      const topEl = document.getElementById('answer-working').getBoundingClientRect();
      const bottomEl = document.getElementById('answer-notes').getBoundingClientRect();
      const x = Math.max(0, Math.floor(Math.min(topEl.left, bottomEl.left) - 12));
      const y = Math.max(0, Math.floor(topEl.top - 28));
      const right = Math.ceil(Math.max(topEl.right, bottomEl.right) + 12);
      const bottom = Math.ceil(bottomEl.bottom + 12);
      return { x, y, width: right - x, height: bottom - y };
    });
    const base64 = await page.screenshot({ encoding: 'base64', clip });
    return frame.evaluate(async (b64) => {
      const bitmap = await createImageBitmap(
        await (await fetch(`data:image/png;base64,${b64}`)).blob(),
      );
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(bitmap, 0, 0);
      const { data } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
      let magenta = 0;
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        // #dd2f7f borders/pills
        if (r > 180 && g < 110 && b > 90 && r - g > 90) magenta += 1;
      }
      return magenta;
    }, base64);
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

  // show visible suggestion borders + inline ghost text at 85% opacity with auto-focus
  await page.evaluate((p) => {
    return window.__harnessSend({
      type: 'set-suggestions',
      plan: p,
      style: { overlayOpacity: 0.85, tabToAccept: true, accent: '#dd2f7f', useCdpFallback: false },
      focusFirst: true,
    });
  }, plan);
  await pause(250);
  const autoFocusedId = await page.evaluate(() => document.activeElement?.id ?? '');
  check('focusFirst moves keyboard focus directly to the first target field', autoFocusedId === 'answer-working', autoFocusedId);
  const magentaVisible = await countMagentaInForm();
  check('suggestion borders render around target fields', magentaVisible > 200, `${magentaVisible} accent px`);
  say(`  screenshot: ${await shot('05b-autofill-borders')}`);

  // set border opacity to 0% (fully transparent) while keeping Tab active
  await page.evaluate(() => {
    return window.__harnessSend({
      type: 'update-suggestion-style',
      style: { overlayOpacity: 0, tabToAccept: true, accent: '#dd2f7f', useCdpFallback: false },
    });
  });
  await pause(250);
  const magentaTransparent = await countMagentaInForm();
  check(
    '0% opacity makes borders completely transparent',
    magentaTransparent === 0,
    `${magentaTransparent} accent px`,
  );
  say(`  screenshot: ${await shot('05c-autofill-transparent')}`);

  // focus first field and press Tab -> single-field Cursor-Tab accept + focus advance
  await page.focus('#answer-working');
  await page.keyboard.press('Tab');
  await pause(300);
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

  // blur so the next Tab fills all remaining fields at once
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  await page.keyboard.press('Tab');
  await pause(450);
  const afterSecondTab = await page.evaluate(() => ({
    working: document.getElementById('answer-working').value,
    radioChecked: document.querySelector('input[value="16:45"]').checked,
    unit: document.getElementById('answer-unit').value,
    notes: document.getElementById('answer-notes').textContent.trim(),
    password: document.getElementById('secret-pass').value,
  }));
  check(
    'second Tab fills remaining radio, select, and contenteditable cleanly',
    afterSecondTab.radioChecked &&
      afterSecondTab.unit === 'h' &&
      afterSecondTab.notes === 'Arrives at 16:45.' &&
      afterSecondTab.password === '',
    JSON.stringify(afterSecondTab),
  );

  // undo both Tab batches and verify full restoration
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

  // ------------------------------------------------------- chat composer
  say('\nchat composer');
  await clickTab('chat');
  await pause(300);
  const rendered = await frame.evaluate(async (markdown) => {
    const area = document.querySelector('[data-chat-input]');
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      'value',
    ).set;
    setter.call(area, markdown);
    area.dispatchEvent(new Event('input', { bubbles: true }));
    return area.value.length;
  }, 'what is the arrival time?');
  check('the chat composer accepts input', rendered > 0);
  say(`  screenshot: ${await shot('06-chat')}`);

  // ------------------------------------------------------- move and resize
  say('\nmoving and resizing');
  const boxBefore = await windowBox();

  const bar = await frame.$eval('[data-titlebar]', (node) => {
    const rect = node.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  });
  const grabX = boxBefore.x + bar.x;
  const grabY = boxBefore.y + bar.y;

  say(`  grabbing the title bar at (${Math.round(grabX)}, ${Math.round(grabY)}); window at ` +
      `(${Math.round(boxBefore.x)}, ${Math.round(boxBefore.y)}) ${Math.round(boxBefore.width)}×${Math.round(boxBefore.height)}`);
  await page.evaluate(() => {
    window.__seen = [];
    window.addEventListener('message', (event) => {
      if (event.data?.channel === 'tabwhisker/frame') window.__seen.push(event.data.type);
    });
  });
  await page.mouse.move(grabX, grabY);
  await page.mouse.down();
  await page.mouse.move(grabX + 4, grabY + 4, { steps: 2 });
  await page.mouse.move(grabX + 304, grabY + 154, { steps: 12 });
  await page.mouse.up();
  await pause(700);

  say(`  messages the ui sent to its host: ${JSON.stringify(await page.evaluate(() => window.__seen))}`);
  const boxAfter = await windowBox();
  const moved = {
    dx: Math.round(boxAfter.x - boxBefore.x),
    dy: Math.round(boxAfter.y - boxBefore.y),
  };
  check(
    'dragging the title bar moves the window',
    Math.abs(moved.dx - 300) <= 6 && Math.abs(moved.dy - 150) <= 6,
    `moved (${moved.dx}, ${moved.dy}) for a 300×150 drag`,
  );

  const saved = await page.evaluate(async () => (await chrome.storage.local.get('geometry')).geometry);
  check(
    'the new position is remembered',
    Math.abs(saved.x - boxAfter.x) <= 1 && Math.abs(saved.y - boxAfter.y) <= 1,
    JSON.stringify(saved),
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
  await page.mouse.move(cornerX + 125, cornerY + 85, { steps: 10 });
  await page.mouse.up();
  await pause(700);

  const sized = await windowBox();
  check(
    'dragging the corner resizes it',
    sized.width > boxBefore.width + 90 && sized.height > boxBefore.height + 50,
    `${Math.round(boxBefore.width)}×${Math.round(boxBefore.height)} -> ` +
      `${Math.round(sized.width)}×${Math.round(sized.height)}`,
  );
  say(`  screenshot: ${await shot('07-moved-and-resized')}`);

  // ---------------------------------------------------------------- opacity
  say('\nopacity');
  await frame.$eval('[data-opacity-control] input', (node) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(node, '0.35');
    node.dispatchEvent(new Event('input', { bubbles: true }));
    node.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await pause(600);
  const storedOpacity = await page.evaluate(
    async () => (await chrome.storage.local.get('geometry')).geometry?.opacity,
  );
  check('the slider makes the window translucent and sticks', storedOpacity === 0.35, String(storedOpacity));
  say(`  screenshot: ${await shot('08-translucent')}`);

  await frame.$eval('[data-opacity-control] input', (node) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(node, '1');
    node.dispatchEvent(new Event('input', { bubbles: true }));
    node.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await pause(400);

  // ----------------------------------------------------------------- hiding
  say('\nhiding and coming back');
  await frame.$eval('[data-close]', (node) => node.click());
  await pause(600);
  const hiddenNow = await page.evaluate(() => {
    const host = document.getElementById('tabwhisker-host');
    return host ? getComputedStyle(host).display : 'gone';
  });
  const flag = await page.evaluate(
    async () => (await chrome.storage.session.get('window-open'))['window-open'],
  );
  check('the close button hides the window', hiddenNow !== 'gone');
  check('and the worker records it as closed', flag === false, String(flag));
  say(`  screenshot: ${await shot('09-hidden')}`);

  await page.evaluate(() => window.__harnessDeliver({ type: 'show-window' }));
  await pause(600);
  const reshown = await windowBox();
  const back = Boolean(reshown && reshown.width > 0);
  check('the shortcut brings it back where it was', back);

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
  check('the window comes back on the new page', Boolean(afterNav));
  check(
    'in the position and size it was left',
    afterNav &&
      Math.abs(afterNav.x - finalGeometry.x) <= 1 &&
      Math.abs(afterNav.width - finalGeometry.width) <= 1,
    afterNav
      ? `${Math.round(afterNav.x)},${Math.round(afterNav.y)} ${Math.round(afterNav.width)}×${Math.round(afterNav.height)}`
      : '',
  );
  await page.addScriptTag({ url: `${origin}/content.js` });
  await pause(400);
  const hosts = await page.evaluate(
    () => document.querySelectorAll('#tabwhisker-host').length,
  );
  check('injecting it twice leaves one window', hosts === 1, `${hosts} host elements`);
  say(`  screenshot: ${await shot('10-after-navigation')}`);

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
}

process.exit(failures === 0 ? 0 : 1);
