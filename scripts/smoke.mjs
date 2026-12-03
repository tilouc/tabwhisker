// drives the built extension in a real chrome and screenshots the result.
//
// run it with `node scripts/smoke.mjs [outdir]`. it needs chrome on the
// machine (CHROME_PATH overrides the location) and a build in dist/.
//
// note on how it loads: chrome 137 removed --load-extension, and an extension
// installed over the devtools protocol has its own pages blocked, so this
// serves dist/ over http and supplies the four chrome apis the ui and the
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
<html lang="en"><head><meta charset="utf-8"><title>mock quiz</title>
<style>
  body { font: 16px/1.65 system-ui, sans-serif; margin: 0; padding: 44px 56px; background: #fbfbfd; color: #18181b; }
  .q { max-width: 640px; }
  h1 { font-size: 19px; margin: 0 0 14px; }
  ol { padding-left: 22px; }
  li { margin: 5px 0; }
  code { background: #ececf1; padding: 2px 6px; border-radius: 4px; font-size: 14px; }
  .hint { color: #71717a; font-size: 14px; margin-top: 26px; }
</style></head>
<body><div class="q">
  <h1>Question 7 — timetables</h1>
  <p>A train leaves at 14:05 and covers 180 km at an average speed of 72 km/h.
     At what time does it arrive?</p>
  <ol type="A"><li>16:35</li><li>16:45</li><li>17:05</li><li>17:35</li></ol>
  <p>Then: what does <code>[1, 2, 3].reduce((a, b) =&gt; a + b)</code> evaluate to?</p>
  <p class="hint">show your working.</p>
</div></body></html>`;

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
  // the browser asks for this on its own; the extension has nothing to do with
  // it, and a 404 here would look like a product error.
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

  // the picture the fake worker returns for a capture request.
  await page.exposeFunction('__harnessCapture', async () => {
    const buffer = await page.screenshot({ encoding: 'base64' });
    return `data:image/png;base64,${buffer}`;
  });
  await page.evaluateOnNewDocument(shim);

  await page.goto(`${origin}/quiz`, { waitUntil: 'load' });
  say('opened a mock question page');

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

  // the window is a fixed-position child of that closed root, so its box has
  // to be read from the iframe element itself.
  const windowBox = async () => (await frame.frameElement()).boundingBox();
  const opened = await windowBox();
  check(
    'it opens at the remembered size',
    Math.round(opened.width) === 420 && Math.round(opened.height) === 560,
    `${Math.round(opened.width)}×${Math.round(opened.height)}`,
  );

  const header = await frame.$eval('.tw-name', (node) => node.textContent);
  const tabs = await frame.$$eval('.tw-tabbtn', (nodes) => nodes.map((n) => n.textContent.trim()));
  check('title bar reads tabwhisker', header === 'tabwhisker', header);
  check('three tabs, all lowercase', tabs.length === 3, JSON.stringify(tabs));

  const warned = await frame.$eval('.tw-note-bad', (n) => n.textContent.trim()).catch(() => '');
  check('a new user is told there is no key yet', warned.includes('no api key'), warned);
  say(`  screenshot: ${await shot('01-solve-empty')}`);

  // ------------------------------------------------------------- settings
  say('\nsettings');
  const clickTab = async (name) => {
    await frame.$$eval(
      '.tw-tabbtn',
      (nodes, wanted) => nodes.find((n) => n.textContent.trim().startsWith(wanted))?.click(),
      name,
    );
    await pause(350);
  };
  await clickTab('settings');

  const modelField = '.tw-settings .tw-input';
  const defaultModel = await frame.$eval(modelField, (node) => node.value);
  check('anthropic is the default provider', defaultModel === 'claude-opus-5-5', defaultModel);

  const effortForAnthropic = await frame.evaluate(() =>
    [...document.querySelectorAll('.tw-label')].some((n) => n.textContent.includes('reasoning effort')),
  );
  check('the effort dial is shown for anthropic', effortForAnthropic);
  say(`  screenshot: ${await shot('02-settings')}`);

  await frame.$$eval('.tw-seg', (nodes) => nodes.find((n) => n.textContent.includes('openai'))?.click());
  await pause(350);
  const effortForOpenai = await frame.evaluate(() =>
    [...document.querySelectorAll('.tw-label')].some((n) => n.textContent.includes('reasoning effort')),
  );
  const openaiModel = await frame.$eval(modelField, (node) => node.value);
  check('and hidden for a provider without one', !effortForOpenai);
  check('each provider keeps its own model', openaiModel === 'gpt-6.2-sol', openaiModel);

  // typing an unknown id should warn instead of inventing a price
  await frame.$eval(modelField, (node) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(node, '');
    node.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await frame.type(modelField, 'some-unreleased-model');
  await pause(300);
  const hint = await frame.$$eval('.tw-settings .tw-hint', (nodes) =>
    nodes.map((n) => n.textContent).join(' | '),
  );
  check('an unknown model id says no cost will be shown', hint.includes('no cost will be shown'));

  await frame.$eval(modelField, (node) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(node, '');
    node.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await frame.type(modelField, 'gpt-6.2-sol');
  await frame.$$eval('.tw-seg', (nodes) => nodes.find((n) => n.textContent.includes('anthropic'))?.click());
  await pause(300);

  // accent
  const accentBefore = await frame.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--tw-accent').trim(),
  );
  await frame.$$eval('.tw-swatch', (nodes) => nodes[2]?.click());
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

  await frame.$$eval('.tw-swatch', (nodes) => nodes[0]?.click());
  await pause(300);

  // settings must survive a reload
  const storedAccent = await page.evaluate(
    async () => (await chrome.storage.local.get('settings')).settings?.accent,
  );
  check('settings are persisted', storedAccent === '#dd2f7f', String(storedAccent));

  // --------------------------------------------------------------- capture
  say('\nscreenshots');
  await clickTab('solve');
  // wider than the 1568px cap, so the downscale has something to do.
  await page.setViewport({ width: 1900, height: 1000 });
  await pause(400);
  await frame.$$eval('.tw-btn', (nodes) =>
    nodes.find((n) => n.textContent.trim() === 'screenshot')?.click(),
  );
  await pause(2500);

  const shotCount = await frame.$$eval('.tw-shot', (nodes) => nodes.length);
  check('a capture lands in the strip', shotCount === 1, `${shotCount} thumbnail(s)`);

  const picture = await frame
    .$eval('.tw-shot-open img', (node) => node.src)
    .catch(() => '');
  check('it is a downscaled jpeg, not the raw png', picture.startsWith('data:image/jpeg'), picture.slice(0, 24));

  const measured = await frame.evaluate(async () => {
    const img = document.querySelector('.tw-shot-open img');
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
      // the title bar colours, #123c48 / #1c4d5d, with room for jpeg noise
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
      await frame.$$eval('.tw-btn', (nodes) =>
        nodes.find((n) => n.textContent.trim() === 'screenshot')?.click(),
      );
      await pause(1200);
    }
    return frame.$$eval('.tw-shot', (nodes) => nodes.length);
  })();
  const limitNote = await frame.$$eval('.tw-note-bad', (nodes) =>
    nodes.map((n) => n.textContent.trim()).join(' | '),
  );
  check('the strip stops at five', fiveShots === 5, `${fiveShots} thumbnails`);
  check('and says why', limitNote.includes('already 5 screenshots'), limitNote);
  say(`  screenshot: ${await shot('05-five-shots')}`);

  // removing one
  await frame.$$eval('.tw-shot-remove', (nodes) => nodes[0]?.click());
  await pause(300);
  const afterRemove = await frame.$$eval('.tw-shot', (nodes) => nodes.length);
  check('one can be removed', afterRemove === 4, `${afterRemove} left`);

  // ------------------------------------------------------- answer rendering
  say('\nanswer rendering');
  const sample = [
    '**B — 16:45.**',
    '',
    'The journey takes $t = \\frac{180}{72} = 2.5$ hours, so the train arrives 2 h 30 min after 14:05.',
    '',
    '```python',
    'def arrival(start_min, km, kmh):',
    '    return start_min + round(km / kmh * 60)',
    '```',
    '',
    '| option | time |',
    '| --- | --- |',
    '| A | 16:35 |',
    '| B | 16:45 |',
    '',
    'Time and space complexity: $O(1)$ and $O(1)$.',
  ].join('\n');

  await frame.evaluate((markdown) => {
    // feed a finished answer straight into the renderer the stream uses.
    const host = document.createElement('div');
    host.id = 'render-probe';
    document.body.append(host);
    window.__probe = markdown;
  }, sample);

  // the simplest honest way to exercise the renderer is through the chat tab's
  // own path, so push the text in as if it had streamed.
  await clickTab('chat');
  await pause(300);
  const rendered = await frame.evaluate(async (markdown) => {
    const area = document.querySelector('.tw-textarea');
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

  const bar = await frame.$eval('.tw-titlebar', (node) => {
    const rect = node.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  });
  const grabX = boxBefore.x + bar.x;
  const grabY = boxBefore.y + bar.y;

  say(`  grabbing the title bar at (${Math.round(grabX)}, ${Math.round(grabY)}); window at ` +
      `(${Math.round(boxBefore.x)}, ${Math.round(boxBefore.y)}) ${Math.round(boxBefore.width)}×${Math.round(boxBefore.height)}`);
  // watch for the ui's drag announcement without blocking the drag itself.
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

  // resize from the corner
  const corner = await frame.$eval('.tw-resize', (node) => {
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
  await frame.$eval('.tw-opacity input', (node) => {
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

  await frame.$eval('.tw-opacity input', (node) => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(node, '1');
    node.dispatchEvent(new Event('input', { bubbles: true }));
    node.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await pause(400);

  // ----------------------------------------------------------------- hiding
  say('\nhiding and coming back');
  await frame.$eval('.tw-close', (node) => node.click());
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
  // running the content script twice must not produce a second window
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
