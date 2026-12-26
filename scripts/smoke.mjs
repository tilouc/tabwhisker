// drives the built extension in a real chrome and screenshots the result.
//
// run it with `node scripts/smoke.mjs [outdir]`. it needs chrome on the
// machine (CHROME_PATH overrides the location) and a build in dist/.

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

  const windowBox = async () => (await frame.frameElement()).boundingBox();
  const opened = await windowBox();
  check(
    'it opens at the remembered size',
    Math.round(opened.width) === 460 && Math.round(opened.height) === 620,
    `${Math.round(opened.width)}×${Math.round(opened.height)}`,
  );

  const hasBrandText = Boolean(await frame.$('[data-brand-name]'));
  const hasBrandMark = Boolean(await frame.$('[data-brand-mark]'));
  check('header omits logo mark and tabwhisker name', !hasBrandMark && !hasBrandText);

  const tabs = await frame.$$eval('[data-titlebar] [role="tab"]', (nodes) =>
    nodes.map((n) => n.dataset.tab || n.getAttribute('aria-label') || ''),
  );
  check('two compact tabs in header (agent, settings)', tabs.length === 2 && tabs[0] === 'agent' && tabs[1] === 'settings', JSON.stringify(tabs));

  const coreActions = await frame.$$eval(
    '[data-action="agent-capture"], [data-action="agent-circle"], [data-action="agent-autofill"]',
    (nodes) => nodes.map((n) => n.dataset.action),
  );
  check('three core actions always visible in composer', coreActions.length === 3, JSON.stringify(coreActions));

  say(`  screenshot (empty dark): ${await shot('01-empty-dark')}`);

  await frame.$eval('[data-theme-toggle]', (node) => node.click());
  await pause(300);
  say(`  screenshot (empty light): ${await shot('02-empty-light')}`);
  await frame.$eval('[data-theme-toggle]', (node) => node.click());
  await pause(250);

  // --------------------------------------------------------------- tools tray
  await frame.$eval('[data-action="agent-tools"]', (node) => node.click());
  await pause(250);
  const toolsVisible = Boolean(await frame.$('[data-agent-tools-tray][data-open="true"]'));
  check('tools popover opens', toolsVisible);
  say(`  screenshot (tools dark): ${await shot('03-tools-dark')}`);
  await frame.$eval('[data-action="agent-tools"]', (node) => node.click());
  await pause(200);

  // ------------------------------------------- seeded conversation (dark & light)
  say('\nseeded conversation & code highlight');
  const seededSession = {
    tab: 'agent',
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
      extractFormat: 'markdown',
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
  say(`  screenshot (seeded dark): ${await shot('04-thread-code-dark')}`);

  await frame.$eval('[data-theme-toggle]', (node) => node.click());
  await pause(350);
  const lightTheme = await frame.evaluate(() => document.documentElement.dataset.theme);
  check('theme toggle switches to light mode', lightTheme === 'light', String(lightTheme));
  say(`  screenshot (seeded light): ${await shot('05-thread-code-light')}`);

  // switch back to dark mode
  await frame.$eval('[data-theme-toggle]', (node) => node.click());
  await pause(300);

  // ------------------------------------------- running agent & confirmation card
  say('\nrunning agent & confirmation card');
  await page.evaluate(() => {
    const snap = {
      runId: 'smoke-run-1',
      tabId: 1,
      status: 'running',
      mode: 'ask',
      turn: 3,
      maxTurns: 25,
      providerLabel: 'chrome ai (gemini nano)',
      model: 'gemini-nano',
      activeUrl: location.href,
      activeTitle: document.title,
      scopedTabIds: [1],
      messages: [
        { id: 'u1', role: 'user', text: 'fill and submit the arrival form', at: Date.now() - 2000 },
        {
          id: 'a1',
          role: 'assistant',
          text: 'filled `Working` and `Duration unit`. ready to submit.',
          at: Date.now() - 1000,
        },
      ],
      steps: [],
      pendingPrompt: {
        kind: 'write-confirm',
        id: 'confirm-1',
        tabId: 1,
        category: 'form',
        action: 'click',
        target: 'submit arrival answer',
        site: '127.0.0.1',
        reason: 'submits form values to the page.',
        canRemember: true,
      },
      steeringQueue: [],
      queuedMessages: [],
      compactionCount: 0,
      updatedAt: Date.now(),
    };
    return window.__harnessDeliver({ type: 'agent-update', tabId: 1, snapshot: snap });
  });
  await pause(250);
  const hasRunning = Boolean(await frame.$('[data-agent-status="running"]'));
  const hasConfirm = Boolean(await frame.$('[data-agent-prompt="write-confirm"]'));
  check('running agent renders inline status and write-confirm card', hasRunning && hasConfirm);
  await frame.evaluate(() => {
    const card = document.querySelector('[data-agent-prompt="write-confirm"]');
    card?.scrollIntoView({ block: 'end' });
  });
  await pause(150);
  say(`  screenshot (running confirm dark): ${await shot('06-running-confirm-dark')}`);

  await frame.$eval('[data-theme-toggle]', (node) => node.click());
  await pause(300);
  say(`  screenshot (running confirm light): ${await shot('07-running-confirm-light')}`);

  await frame.$eval('[data-theme-toggle]', (node) => node.click());
  await pause(250);
  await page.evaluate(() =>
    window.__harnessDeliver({ type: 'agent-update', tabId: 1, snapshot: null }),
  );
  await pause(150);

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
  const modelField = '[data-model-input]';
  const defaultModel = await frame.$eval(modelField, (node) => node.value);
  check('chrome ai (gemini-nano) is the default model', defaultModel === 'gemini-nano', defaultModel);

  const effortForChromeAi = Boolean(await frame.$('[data-effort-row]'));
  check('effort dial is hidden for chrome ai', !effortForChromeAi);
  say(`  screenshot (settings model + agent dark): ${await shot('08-settings-model-agent-dark')}`);

  await selectProvider('anthropic');
  const effortForAnthropic = Boolean(await frame.$('[data-effort-row]'));
  check('effort dial is shown for anthropic', effortForAnthropic);

  await selectProvider('openai');
  const effortForOpenai = Boolean(await frame.$('[data-effort-row]'));
  const openaiModel = await frame.$eval(modelField, (node) => node.value);
  check('and hidden for a provider without one', !effortForOpenai);
  check('each provider keeps its own model', openaiModel === 'gpt-6.2-sol', openaiModel);

  // restore default provider chrome-ai
  await selectProvider('chrome-ai');

  await scrollSettingsTo('autofill');
  await frame.$eval('[data-autofill-mode="off"]', (node) => node.click());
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
    storedAutofill?.autofillMode === 'off' && storedAutofill?.autofillOverlayOpacity === 0,
    JSON.stringify({
      mode: storedAutofill?.autofillMode,
      opacity: storedAutofill?.autofillOverlayOpacity,
    }),
  );
  await frame.$eval('[data-autofill-mode="on"]', (node) => node.click());
  await frame.$eval('[data-autofill-opacity]', (node) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(node, '0.85');
    node.dispatchEvent(new Event('input', { bubbles: true }));
    node.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await pause(250);
  say(`  screenshot (settings autofill + shortcuts dark): ${await shot('09-settings-autofill-shortcuts-dark')}`);

  await scrollSettingsTo('shortcuts');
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

  await scrollSettingsTo('general');

  // accent color live repaint
  const accentBefore = await frame.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--tw-accent').trim(),
  );
  await frame.$$eval('[data-swatch]', (nodes) => nodes[2]?.click());
  await pause(300);
  const accentAfter = await frame.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--tw-accent').trim(),
  );
  check(
    'the accent repaints live',
    accentBefore === '#d42675' && accentAfter === '#e0952c',
    `${accentBefore} -> ${accentAfter}`,
  );
  const ink = await frame.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--tw-accent-ink').trim(),
  );
  check('and picks a legible ink for it', ink === '#0b0b0e', `amber -> ${ink}`);
  await frame.$$eval('[data-swatch]', (nodes) => nodes[0]?.click());
  await pause(250);
  say(`  screenshot (settings general dark): ${await shot('10-settings-general-dark')}`);

  await frame.$eval('[data-theme-toggle]', (node) => node.click());
  await pause(300);
  say(`  screenshot (settings light): ${await shot('11-settings-light')}`);
  await frame.$eval('[data-theme-toggle]', (node) => node.click());
  await pause(250);

  // --------------------------------------------------------------- capture
  say('\nscreenshots');
  await clickTab('agent');
  await page.setViewport({ width: 1900, height: 1000 });
  await pause(350);
  await frame.$eval('[data-action="agent-capture"]', (node) => node.click());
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

  await frame.$eval('[data-theme-toggle]', (node) => node.click());
  await pause(300);
  say(`  screenshot (composer capture light): ${await shot('13-composer-capture-light')}`);
  await frame.$eval('[data-theme-toggle]', (node) => node.click());
  await pause(250);

  const fiveShots = await (async () => {
    for (let i = 0; i < 5; i += 1) {
      await frame.$eval('[data-action="agent-capture"]', (node) => node.click());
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
  await frame.$eval('[data-action="agent-circle"]', (node) => node.click());
  await pause(200);
  const cropPressed = await frame.$eval(
    '[data-action="agent-circle"]',
    (node) => node.getAttribute('aria-pressed') === 'true',
  );
  check('crop mode arms and conceals floating window', cropPressed);

  await page.mouse.move(450, 145);
  await page.mouse.down();
  await page.mouse.move(980, 390, { steps: 10 });
  await page.mouse.up();
  await pause(220);
  say(`  screenshot (crop bar): ${await shot('13b-crop-drag')}`);

  const cropStillArmed = await frame.$eval(
    '[data-action="agent-circle"]',
    (node) => node.getAttribute('aria-pressed') === 'true',
  );
  check('releasing drag locks selection with action bar before capturing', cropStillArmed);

  await page.keyboard.press('Enter');
  await pause(750);

  const afterCrop = await frame.$$eval('[data-shot]', (nodes) => nodes.length);
  const cropResetPressed = await frame.$eval(
    '[data-action="agent-circle"]',
    (node) => node.getAttribute('aria-pressed') === 'false',
  );
  check(
    'confirming crop with enter adds a screenshot',
    afterCrop === 5 && cropResetPressed,
    `${afterCrop} shots, armed=${cropResetPressed}`,
  );

  // cancel a locked selection with Escape leaves shot count intact and re-shows window cleanly
  await frame.$eval('[data-action="agent-circle"]', (node) => node.click());
  await pause(200);
  await page.mouse.move(450, 145);
  await page.mouse.down();
  await page.mouse.move(720, 260, { steps: 6 });
  await page.mouse.up();
  await pause(120);
  await page.keyboard.press('Escape');
  await pause(250);
  const escResetPressed = await frame.$eval(
    '[data-action="agent-circle"]',
    (node) => node.getAttribute('aria-pressed') === 'false',
  );
  const afterEscCount = await frame.$$eval('[data-shot]', (nodes) => nodes.length);
  check('escape cancels locked crop bar cleanly', escResetPressed && afterEscCount === 5, `${afterEscCount} shots`);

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
      style: { overlayOpacity: 0.85, tabToAccept: true, accent: '#d42675', useCdpFallback: false },
      focusFirst: true,
    });
  }, plan);
  await pause(250);
  const autoFocusedId = await page.evaluate(() => document.activeElement?.id ?? '');
  check('focusFirst moves keyboard focus directly to the first target field', autoFocusedId === 'answer-working', autoFocusedId);
  const accentVisible = await countAccentInForm();
  check('suggestion borders render around target fields', accentVisible > 200, `${accentVisible} accent px`);
  say(`  screenshot (autofill borders): ${await shot('14-autofill-borders')}`);

  await page.evaluate(() => {
    return window.__harnessSend({
      type: 'update-suggestion-style',
      style: { overlayOpacity: 0, tabToAccept: true, accent: '#d42675', useCdpFallback: false },
    });
  });
  await pause(250);
  const accentTransparent = await countAccentInForm();
  check('0% opacity makes borders completely transparent', accentTransparent === 0, `${accentTransparent} accent px`);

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
  await pause(350);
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
  say('\nagent composer');
  const rendered = await frame.evaluate(async (text) => {
    const area = document.querySelector('[data-agent-input]');
    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      'value',
    ).set;
    setter.call(area, text);
    area.dispatchEvent(new Event('input', { bubbles: true }));
    return area.value.length;
  }, 'what is the arrival time?');
  check('the agent composer accepts input', rendered > 0);

  // ------------------------------------------------------- move and resize
  say('\nmoving and resizing');
  const boxBefore = await windowBox();

  const bar = await frame.$eval('[data-titlebar]', (node) => {
    const rect = node.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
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

  // ---------------------------------------------------------------- opacity
  say('\nopacity');
  await clickTab('settings');
  await scrollSettingsTo('general');
  await frame.$eval('[data-opacity-control] input', (node) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(node, '0.35');
    node.dispatchEvent(new Event('input', { bubbles: true }));
    node.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await pause(500);
  const storedOpacity = await page.evaluate(
    async () => (await chrome.storage.local.get('geometry')).geometry?.opacity,
  );
  check('the slider makes the window translucent and sticks', storedOpacity === 0.35, String(storedOpacity));
  say(`  screenshot (translucent): ${await shot('16-translucent')}`);

  await frame.$eval('[data-opacity-control] input', (node) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(node, '1');
    node.dispatchEvent(new Event('input', { bubbles: true }));
    node.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await pause(300);
  await clickTab('agent');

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
  check('the window comes back on the new page', Boolean(afterNav));
  check(
    'in the position and size it was left',
    afterNav &&
      Math.abs(afterNav.x - finalGeometry.x) <= 2 &&
      Math.abs(afterNav.width - finalGeometry.width) <= 2,
    afterNav
      ? `${Math.round(afterNav.x)},${Math.round(afterNav.y)} ${Math.round(afterNav.width)}×${Math.round(afterNav.height)}`
      : '',
  );
  await page.addScriptTag({ url: `${origin}/content.js` });
  await pause(300);
  const hosts = await page.evaluate(
    () => document.querySelectorAll('#tabwhisker-host').length,
  );
  check('injecting it twice leaves one window', hosts === 1, `${hosts} host elements`);

  // ---------------------------------------------------- min & large sizes
  say('\nmin and large window sizes');
  const testViewportSize = async (w, h, shotName) => {
    await page.reload({ waitUntil: 'load' });
    await page.evaluate(
      (geom) => localStorage.setItem('local:geometry', JSON.stringify(geom)),
      { x: 24, y: 24, width: w, height: h, opacity: 1 },
    );
    await page.addScriptTag({ url: `${origin}/content.js` });
    await pause(350);
    await page.evaluate(() => window.__harnessDeliver({ type: 'show-window' }));
    await pause(900);
    const sizedFrame = page.frames().find((candidate) => candidate.url().startsWith(panelUrl));
    const layout = sizedFrame
      ? await sizedFrame.evaluate(() => {
          const docOverflow =
            document.documentElement.scrollWidth > document.documentElement.clientWidth;
          const bar = document.querySelector('[data-titlebar]')?.getBoundingClientRect();
          const input = document.querySelector('[data-agent-input]')?.getBoundingClientRect();
          const send = document.querySelector('[data-agent-send]')?.getBoundingClientRect();
          return {
            docOverflow,
            innerW: window.innerWidth,
            innerH: window.innerHeight,
            barOk: Boolean(bar && bar.height > 0 && bar.right <= window.innerWidth + 1),
            composerOk: Boolean(
              input &&
                send &&
                input.height > 0 &&
                send.width >= 28 &&
                send.bottom <= window.innerHeight + 1 &&
                send.right <= window.innerWidth + 1,
            ),
          };
        })
      : null;
    check(
      `layout holds at ${w}×${h} without horizontal overflow or clipped composer`,
      Boolean(
        layout &&
          Math.round(layout.innerW) === w &&
          Math.round(layout.innerH) === h &&
          !layout.docOverflow &&
          layout.barOk &&
          layout.composerOk,
      ),
      JSON.stringify(layout),
    );
    say(`  screenshot (${w}x${h}): ${await shot(shotName)}`);
  };

  await testViewportSize(280, 240, '18-min-size-280x240');
  await testViewportSize(520, 700, '19-large-size-520x700');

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
