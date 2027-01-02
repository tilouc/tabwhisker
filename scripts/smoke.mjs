// drives the built extension in a real chrome and verifies every surviving flow.
//
// run it with `node scripts/smoke.mjs [outdir]`. it needs chrome on the
// machine (CHROME_PATH overrides the location) and a build in dist/.

import { createServer } from 'node:http';
import { createReadStream, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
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

const FORM_AND_COOKIE_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>apply form</title>
<style>
  body { font: 15px/1.5 system-ui, sans-serif; margin: 0; padding: 32px 48px; background: #fbfbfd; color: #18181b; }
  form { max-width: 440px; display: flex; flex-direction: column; gap: 12px; }
  label { display: flex; flex-direction: column; gap: 4px; font-size: 13px; font-weight: 500; }
  input, textarea { font: inherit; padding: 7px 10px; border: 1px solid #d4d4d8; border-radius: 6px; background: #fff; color: #18181b; }
  #cookie-banner { position: fixed; left: 24px; bottom: 24px; max-width: 420px; padding: 14px; border: 1px solid #cbd5e1; background: #fff; border-radius: 8px; }
</style></head>
<body>
  <h1>internship application</h1>
  <form id="apply-form">
    <label>first name<input id="f-first" type="text" autocomplete="given-name" /></label>
    <label>last name<input id="f-last" type="text" autocomplete="family-name" /></label>
    <label>email<input id="f-email" type="email" autocomplete="email" /></label>
    <label>phone<input id="f-phone" type="tel" autocomplete="tel" /></label>
    <label>city<input id="f-city" type="text" /></label>
  </form>
  <div id="cookie-banner" role="dialog" aria-label="cookies">
    <p>we use cookies to measure traffic.</p>
    <button type="button" id="c-reject">reject all</button>
    <button type="button" id="c-accept">accept all</button>
  </div>
</body></html>`;

const LONG_TEXT_BEFORE = 'alpha sentence about caching and local browser performance. '.repeat(140); // ~8,400 chars
const LONG_PAGE_MARKER = 'UNIQUE_LONG_MARKER_9421';
const LONG_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>long article</title></head>
<body style="font:15px/1.5 system-ui;padding:32px">
  <h1>long article</h1>
  <p>${LONG_TEXT_BEFORE}</p>
  <p>Key conclusion: ${LONG_PAGE_MARKER}.</p>
  <p>Contact line for redaction test: camille@ecole.fr and +33 6 12 34 56 78.</p>
</body></html>`;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};

const server = createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost');
  if (url.pathname === '/form-and-cookie') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(FORM_AND_COOKIE_PAGE);
    return;
  }
  if (url.pathname === '/long-article') {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(LONG_PAGE);
    return;
  }
  if (url.pathname === '/favicon.ico') {
    response.writeHead(204);
    response.end();
    return;
  }
  if (url.pathname === '/__host-font.woff2') {
    const assetsDir = join(dist, 'assets');
    try {
      const fontFile = readdirSync(assetsDir).find((name) =>
        /^host-grotesk-latin-wght-normal-.*\.woff2$/.test(name),
      );
      if (!fontFile) throw new Error('missing font');
      const f = readFileSync(join(assetsDir, fontFile));
      response.writeHead(200, { 'content-type': 'font/woff2' });
      response.end(f);
      return;
    } catch {
      response.writeHead(404);
      response.end('missing font');
      return;
    }
  }
  const file = join(dist, url.pathname === '/' ? 'panel.html' : url.pathname);
  try {
    if (!statSync(file).isFile()) throw new Error('not a file');
  } catch {
    response.writeHead(404);
    response.end('not found');
    return;
  }
  response.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
  createReadStream(file).pipe(response);
});

await new Promise((done) => server.listen(0, '127.0.0.1', done));
const port = server.address().port;
const origin = `http://127.0.0.1:${port}`;
const panelUrl = `${origin}/panel.html`;

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
});

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

const seedMemory = {
  entries: {
    'self:first_name': {
      questionKey: 'self:first_name',
      displayLabel: 'first name',
      personScope: 'self',
      answers: [{ id: 'a1', value: 'Camille', updatedAt: 1 }],
    },
    'self:last_name': {
      questionKey: 'self:last_name',
      displayLabel: 'last name',
      personScope: 'self',
      answers: [{ id: 'a2', value: 'Laurent', updatedAt: 2 }],
    },
    'self:email': {
      questionKey: 'self:email',
      displayLabel: 'email',
      personScope: 'self',
      answers: [{ id: 'a3', value: 'camille@ecole.fr', updatedAt: 3 }],
    },
    'self:phone': {
      questionKey: 'self:phone',
      displayLabel: 'phone',
      personScope: 'self',
      answers: [{ id: 'a4', value: '06 12 34 56 78', updatedAt: 4 }],
    },
    'self:city': {
      questionKey: 'self:city',
      displayLabel: 'city',
      personScope: 'self',
      answers: [{ id: 'a5', value: 'Lille', updatedAt: 5 }],
    },
  },
};

const problems = [];
function watchErrors(page) {
  page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const txt = msg.text();
      const loc = msg.location()?.url ?? '';
      if (!loc.endsWith('/favicon.ico') && !txt.includes('favicon.ico')) {
        problems.push(`console.error: ${txt}${loc ? ` (${loc})` : ''}`);
      }
    }
  });
}

async function openPanelFrame(page, width = 1280, height = 800) {
  await page.setViewport({ width, height });
  await page.evaluate(() => window.__harnessDeliverLocal({ type: 'show-window' }));
  await page.waitForFunction(
    (u) => [...document.querySelectorAll('iframe')].length >= 0 && Boolean(u),
    {},
    panelUrl,
  );
  for (let i = 0; i < 40; i += 1) {
    const f = page.frames().find((fr) => fr.url().startsWith(panelUrl));
    if (f) {
      const ready = await f.evaluate(() => Boolean(document.querySelector('.win'))).catch(() => false);
      if (ready) return f;
    }
    await pause(80);
  }
  throw new Error('panel iframe did not become ready');
}

try {
  // --------------------------------------------------- 1. consent gate
  say('\nconsent');
  const consentPage = await browser.newPage();
  watchErrors(consentPage);
  await consentPage.evaluateOnNewDocument(shim);
  await consentPage.goto(`${origin}/form-and-cookie`, { waitUntil: 'load' });
  await consentPage.evaluate(() => localStorage.clear());
  await consentPage.addScriptTag({ url: `${origin}/content.js` });
  await pause(200);
  const badgeBefore = await consentPage.evaluate(() => window.__harnessBadgeText);
  const frame0 = await openPanelFrame(consentPage);
  await pause(250);
  const preConsent = await frame0.evaluate(() => ({
    hasCard: Boolean(document.querySelector('[data-consent-card]')),
    hasTabs: Boolean(document.querySelector('[role="tablist"]')),
    text: document.querySelector('[data-consent-card]')?.textContent?.toLowerCase() ?? '',
    localKeys: Object.keys(localStorage),
  }));
  check(
    'before consent: shows consent card, ! badge, hides tabs, writes nothing',
    badgeBefore === '!' &&
      preConsent.hasCard &&
      !preConsent.hasTabs &&
      preConsent.text.includes('before we start') &&
      preConsent.text.includes('you can see and erase your answers in the memory tab.') &&
      preConsent.localKeys.length === 0,
    JSON.stringify({ badgeBefore, hasCard: preConsent.hasCard, hasTabs: preConsent.hasTabs, localKeys: preConsent.localKeys }),
  );
  await frame0.$eval('[data-action="consent-agree"]', (btn) => btn.click());
  await pause(300);
  const postConsent = await frame0.evaluate(() => ({
    tabs: [...document.querySelectorAll('[role="tab"]')].map((el) => el.textContent?.trim()),
    hasCard: Boolean(document.querySelector('[data-consent-card]')),
    hasEmptyBasics: Boolean(document.querySelector('[data-memory-welcome]')),
  }));
  const badgeAfter = await consentPage.evaluate(() => window.__harnessBadgeText);
  check(
    'after consent: clears ! badge, shows ask/memory/settings tabs, no empty-memory basics form',
    badgeAfter === '' &&
      !postConsent.hasCard &&
      !postConsent.hasEmptyBasics &&
      postConsent.tabs.length === 3 &&
      postConsent.tabs[0] === 'ask' &&
      postConsent.tabs[1] === 'memory' &&
      postConsent.tabs[2] === 'settings',
    JSON.stringify({ badgeAfter, ...postConsent }),
  );
  await consentPage.close();

  // ----------------------------------- 2. idle zero-DOM / zero-read / zero-net
  say('\nidle check (form + cookie banner)');
  const idlePage = await browser.newPage();
  watchErrors(idlePage);
  const idleExternalReqs = [];
  idlePage.on('request', (req) => {
    const u = req.url();
    if (!u.startsWith(origin) && !u.startsWith('data:')) idleExternalReqs.push(u);
  });
  await idlePage.evaluateOnNewDocument(() => {
    window.__twShadows = [];
    window.__twInputReads = 0;
    const origAttach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const sr = origAttach.call(this, init);
      if (this.id === 'tabwhisker-host') window.__twShadows.push(sr);
      return sr;
    };
    const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    if (desc?.get) {
      Object.defineProperty(HTMLInputElement.prototype, 'value', {
        configurable: true,
        get() {
          if (this.closest('#apply-form')) window.__twInputReads += 1;
          return desc.get.call(this);
        },
        set(v) {
          return desc.set.call(this, v);
        },
      });
    }
  });
  await idlePage.evaluateOnNewDocument(shim);
  await idlePage.goto(`${origin}/form-and-cookie`, { waitUntil: 'load' });
  await idlePage.evaluate((mem) => {
    localStorage.clear();
    localStorage.setItem('local:consent', JSON.stringify({ version: 1, date: '2026-12-27T00:00:00.000Z' }));
    localStorage.setItem('local:memory', JSON.stringify(mem));
  }, seedMemory);
  await idlePage.addScriptTag({ url: `${origin}/content.js` });
  await pause(450);

  const closedState = await idlePage.evaluate(() => {
    const sr = window.__twShadows[0];
    const win = sr?.querySelector('.window');
    const visibleChildren = sr
      ? [...sr.querySelectorAll('*')].filter((el) => {
          if (el.tagName === 'STYLE') return false;
          const cs = getComputedStyle(el);
          return cs.display !== 'none' && cs.visibility !== 'hidden' && el.getBoundingClientRect().width > 0;
        }).length
      : 0;
    return {
      winMounted: win?.dataset?.mounted ?? null,
      visibleChildren,
      inputReads: window.__twInputReads,
      pageContextReads: window.__harnessReadPageContextCount ?? 0,
    };
  });
  check(
    'window closed on form + cookie page: nothing visible, 0 field reads, 0 page reads, 0 external requests',
    closedState.winMounted === null &&
      closedState.visibleChildren === 0 &&
      closedState.inputReads === 0 &&
      closedState.pageContextReads === 0 &&
      idleExternalReqs.length === 0,
    JSON.stringify({ ...closedState, idleExternalReqs }),
  );

  await openPanelFrame(idlePage);
  await pause(450);
  const openIdleState = await idlePage.evaluate(() => {
    const sr = window.__twShadows[0];
    const extraVisible = sr
      ? [...sr.querySelectorAll('*')].filter((el) => {
          if (el.tagName === 'STYLE') return false;
          if (el.closest('.window') || el.closest('.grips') || el.closest('.sheet')) return false;
          const cs = getComputedStyle(el);
          return cs.display !== 'none' && cs.visibility !== 'hidden';
        }).length
      : 0;
    return {
      extraVisible,
      inputReads: window.__twInputReads,
      pageContextReads: window.__harnessReadPageContextCount ?? 0,
    };
  });
  check(
    'window open without question: nothing added outside window, 0 field reads, 0 page reads, 0 external requests',
    openIdleState.extraVisible === 0 &&
      openIdleState.inputReads === 0 &&
      openIdleState.pageContextReads === 0 &&
      idleExternalReqs.length === 0,
    JSON.stringify({ ...openIdleState, idleExternalReqs }),
  );
  await idlePage.close();

  // -------------------------------------- 3. ask, redaction, 14k, follow-up, img
  say('\nask, 14k context, redaction, follow-up, markdown image');
  const askPage = await browser.newPage();
  watchErrors(askPage);
  const externalReqs = [];
  askPage.on('request', (req) => {
    const u = req.url();
    if (!u.startsWith(origin) && !u.startsWith('data:')) externalReqs.push(u);
  });
  await askPage.evaluateOnNewDocument(shim);
  await askPage.goto(`${origin}/long-article`, { waitUntil: 'load' });
  await askPage.evaluate((mem) => {
    localStorage.clear();
    localStorage.setItem('local:consent', JSON.stringify({ version: 1, date: '2026-12-27T00:00:00.000Z' }));
    localStorage.setItem('local:memory', JSON.stringify(mem));
    localStorage.setItem(
      'local:settings',
      JSON.stringify({
        provider: 'openai',
        aiNotes: 'MY_SPECIAL_AI_NOTE_77',
        uiLanguage: 'en',
        blockedDomains: [],
      }),
    );
    localStorage.setItem('local:keys', JSON.stringify({ openai: 'sk-test-12345678901234567890' }));
    localStorage.setItem('local:geometry', JSON.stringify({ side: 'right', dx: 16, edge: 'top', dy: 16, w: 420, h: 560 }));
  }, seedMemory);
  await askPage.addScriptTag({ url: `${origin}/content.js` });
  const askFrame = await openPanelFrame(askPage);
  await askFrame.evaluate(() => {
    window.__capturedBodies = [];
    let call = 0;
    window.fetch = async (_url, init) => {
      call += 1;
      const bodyStr = String(init?.body ?? '');
      window.__capturedBodies.push(bodyStr);
      const replyText =
        call === 1
          ? 'FIRST_REPLY_TOKEN ![chat](https://exemple.com/a.png) ![](https://exemple.com/b.png)'
          : 'SECOND_REPLY_TOKEN';
      const payload =
        `data: {"choices":[{"delta":{"content":${JSON.stringify(replyText)}},"finish_reason":"stop"}]}\n\n` +
        'data: [DONE]\n\n';
      return new Response(payload, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };
  });

  async function sendQuestion(text) {
    await askFrame.evaluate((q) => {
      const area = document.querySelector('[data-chat-input]');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(area, q);
      area.dispatchEvent(new Event('input', { bubbles: true }));
    }, text);
    await askFrame.$eval('[data-chat-send]', (btn) => btn.click());
    await pause(350);
  }

  await sendQuestion('QUESTION_ONE_TOKEN what is the marker?');
  const firstTurnCheck = await askFrame.evaluate(() => {
    const body = window.__capturedBodies[0] ?? '';
    const imgs = document.querySelectorAll('img').length;
    const prose = document.querySelector('.tw-prose')?.textContent ?? '';
    return {
      hasMarker: body.includes('UNIQUE_LONG_MARKER_9421'),
      hasAiNote: body.includes('MY_SPECIAL_AI_NOTE_77'),
      hasEmail: body.includes('camille@ecole.fr'),
      hasPhone: body.includes('06 12 34 56 78') || body.includes('6 12 34 56 78') || body.includes('12 34 56 78'),
      hasRedacted: body.includes('[redacted]'),
      imgs,
      prose,
    };
  });
  check(
    'ask reads up to 14k chars and includes aiNotes',
    firstTurnCheck.hasMarker && firstTurnCheck.hasAiNote,
    JSON.stringify({ hasMarker: firstTurnCheck.hasMarker, hasAiNote: firstTurnCheck.hasAiNote }),
  );
  check(
    'email & phone from memory are redacted before sending to fake model',
    !firstTurnCheck.hasEmail && !firstTurnCheck.hasPhone && firstTurnCheck.hasRedacted,
    JSON.stringify({
      hasEmail: firstTurnCheck.hasEmail,
      hasPhone: firstTurnCheck.hasPhone,
      hasRedacted: firstTurnCheck.hasRedacted,
    }),
  );
  const exampleReqs = externalReqs.filter((u) => u.includes('exemple.com'));
  check(
    'markdown image renders alt text ("chat"), zero <img> tags, zero requests to exemple.com',
    firstTurnCheck.imgs === 0 &&
      firstTurnCheck.prose.includes('chat') &&
      exampleReqs.length === 0,
    JSON.stringify({ imgs: firstTurnCheck.imgs, prose: firstTurnCheck.prose, exampleReqs }),
  );

  await sendQuestion('QUESTION_TWO_TOKEN tell me more');
  const secondTurnCheck = await askFrame.evaluate(() => {
    const bodyStr = window.__capturedBodies[1] ?? '';
    const parsed = JSON.parse(bodyStr);
    const allText = parsed.messages.map((m) => String(m.content)).join('\n');
    const markerCount = allText.split('UNIQUE_LONG_MARKER_9421').length - 1;
    const rawSession = localStorage.getItem('session:tab-session:1') ?? '';
    return {
      hasQ1: allText.includes('QUESTION_ONE_TOKEN'),
      hasR1: allText.includes('FIRST_REPLY_TOKEN'),
      hasQ2: allText.includes('QUESTION_TWO_TOKEN'),
      hasAiNote: allText.includes('MY_SPECIAL_AI_NOTE_77'),
      markerCount,
      sessionHasPageText: rawSession.includes('UNIQUE_LONG_MARKER_9421'),
    };
  });
  check(
    'two questions in a row: 2nd request keeps Q1+R1, sends page text once, session stores no page text',
    secondTurnCheck.hasQ1 &&
      secondTurnCheck.hasR1 &&
      secondTurnCheck.hasQ2 &&
      secondTurnCheck.hasAiNote &&
      secondTurnCheck.markerCount === 1 &&
      !secondTurnCheck.sessionHasPageText,
    JSON.stringify(secondTurnCheck),
  );
  await askPage.close();

  // ------------------------------------------------------- 4. blocked page
  say('\nblocked page');
  const blockedPage = await browser.newPage();
  watchErrors(blockedPage);
  await blockedPage.evaluateOnNewDocument(shim);
  await blockedPage.goto(`${origin}/form-and-cookie`, { waitUntil: 'load' });
  await blockedPage.evaluate(() => {
    localStorage.clear();
    localStorage.setItem('local:consent', JSON.stringify({ version: 1, date: '2026-12-27T00:00:00.000Z' }));
    localStorage.setItem('local:settings', JSON.stringify({ provider: 'openai', uiLanguage: 'en' }));
    localStorage.setItem('local:keys', JSON.stringify({ openai: 'sk-test-12345678901234567890' }));
    window.__harnessPageStatus = {
      ok: true,
      url: 'https://mabanque.bnpparibas/comptes',
      title: 'BNP Paribas',
      decision: {
        allowed: false,
        allowAutofill: false,
        allowCapture: false,
        allowSiteCache: false,
        category: 'other',
        blockedCategory: 'banking',
        reason: 'banking page blocked',
      },
    };
  });
  await blockedPage.addScriptTag({ url: `${origin}/content.js` });
  const blockedFrame = await openPanelFrame(blockedPage);
  await blockedFrame.evaluate(() => {
    window.__blockedFetches = 0;
    window.fetch = async () => {
      window.__blockedFetches += 1;
      return new Response('', { status: 200 });
    };
    const area = document.querySelector('[data-chat-input]');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(area, 'what is on this page?');
    area.dispatchEvent(new Event('input', { bubbles: true }));
    area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  await pause(300);
  const blockedCheck = await blockedFrame.evaluate(() => ({
    banner: document.querySelector('[data-site-blocked-banner]')?.textContent ?? '',
    sendDisabled: Boolean(document.querySelector('[data-chat-send]')?.disabled),
    fetches: window.__blockedFetches,
  }));
  const blockedReads = await blockedPage.evaluate(() => window.__harnessReadPageContextCount ?? 0);
  check(
    'blocked page shows message, performs 0 reads, and makes 0 model requests',
    blockedCheck.banner.includes('bank page') &&
      blockedCheck.sendDisabled &&
      blockedCheck.fetches === 0 &&
      blockedReads === 0,
    JSON.stringify({ ...blockedCheck, blockedReads }),
  );
  await blockedPage.close();

  // ---------------------------------------- 5. window geometry & 8 grips
  say('\nwindow geometry & 8 resize grips');
  const sizePage = await browser.newPage();
  watchErrors(sizePage);
  await sizePage.evaluateOnNewDocument(() => {
    window.__szShadows = [];
    const origAttach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const sr = origAttach.call(this, init);
      if (this.id === 'tabwhisker-host') window.__szShadows.push(sr);
      return sr;
    };
  });
  await sizePage.evaluateOnNewDocument(shim);
  await sizePage.setViewport({ width: 1920, height: 1080 });
  await sizePage.goto(`${origin}/form-and-cookie`, { waitUntil: 'load' });
  await sizePage.evaluate(() => {
    localStorage.clear();
    localStorage.setItem('local:consent', JSON.stringify({ version: 1, date: '2026-12-27T00:00:00.000Z' }));
    localStorage.setItem('local:geometry', JSON.stringify({ x: 700, y: 120, width: 460, height: 520, opacity: 1 }));
  });
  await sizePage.addScriptTag({ url: `${origin}/content.js` });
  const sizeFrame = await openPanelFrame(sizePage, 1920, 1080);
  await pause(300);

  const migratedGeom = await sizePage.evaluate(() => JSON.parse(localStorage.getItem('local:geometry') || 'null'));
  check(
    'legacy geometry migrates once to nearest-edge format',
    Boolean(migratedGeom && migratedGeom.side && migratedGeom.edge && migratedGeom.w === 460),
    JSON.stringify(migratedGeom),
  );

  const getWinBox = () =>
    sizePage.evaluate(() => {
      const w = window.__szShadows[0]?.querySelector('.window');
      if (!w) return null;
      const r = w.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    });

  // Test all 8 edges
  const failedEdges = [];
  const edgeDeltas = {
    n: [0, -40],
    s: [0, 40],
    e: [40, 0],
    w: [-40, 0],
    nw: [-25, -25],
    ne: [25, -25],
    sw: [-25, 25],
    se: [25, 25],
  };
  for (const [edge, [dx, dy]] of Object.entries(edgeDeltas)) {
    const before = await getWinBox();
    const pt = await sizePage.evaluate((e) => {
      const el = window.__szShadows[0]?.querySelector(`[data-resize-edge="${e}"]`);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }, edge);
    if (!before || !pt) {
      failedEdges.push(`${edge}(missing)`);
      continue;
    }
    await sizePage.mouse.move(pt.x, pt.y);
    await sizePage.mouse.down();
    await sizePage.mouse.move(pt.x + dx, pt.y + dy, { steps: 3 });
    await sizePage.mouse.up();
    await pause(80);
    const after = await getWinBox();
    const changed = after && (Math.abs(after.width - before.width) >= 1 || Math.abs(after.height - before.height) >= 1);
    if (!changed) failedEdges.push(`${edge}(${before.width}x${before.height}->${after?.width}x${after?.height})`);
  }
  check('all 8 resize grips resize the window', failedEdges.length === 0, failedEdges.join(', '));

  // Double-click title bar toggles full height
  const beforeDbl = await getWinBox();
  const tbBox = await sizeFrame.$eval('[data-titlebar] .mark', (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await sizePage.mouse.click(beforeDbl.x + tbBox.x, beforeDbl.y + tbBox.y, { count: 2 });
  await pause(120);
  const fullH = await getWinBox();
  check('double-click titlebar expands to full viewport height minus 16px', Math.abs(fullH.height - (1080 - 16)) <= 2, JSON.stringify({ tbBox, beforeDbl, fullH }));

  // Responsive sizes smoke check (320x360, 400x660, 1100x800)
  let sizesOk = true;
  for (const [w, h] of [
    [320, 360],
    [400, 660],
    [1100, 800],
  ]) {
    await sizePage.evaluate(
      ({ w, h }) => {
        localStorage.setItem('local:geometry', JSON.stringify({ side: 'right', dx: 16, edge: 'top', dy: 16, w, h }));
      },
      { w, h },
    );
    await sizePage.reload({ waitUntil: 'load' });
    await sizePage.addScriptTag({ url: `${origin}/content.js` });
    const fr = await openPanelFrame(sizePage, 1440, 900);
    await pause(150);
    const visible = await fr.evaluate(() => Boolean(document.querySelector('[data-chat-input]')));
    if (!visible) sizesOk = false;
  }
  check('window renders cleanly at 320x360, 400x660, 1100x800', sizesOk);
  await sizePage.close();

  // --------------------------- 6. memory, settings, legacy purge, withdraw, erase
  say('\nmemory, settings, legacy v1.0.0 purge, withdraw, erase everything');
  const appPage = await browser.newPage();
  watchErrors(appPage);
  await appPage.evaluateOnNewDocument(shim);
  await appPage.goto(`${origin}/form-and-cookie`, { waitUntil: 'load' });
  await appPage.evaluate(() => {
    localStorage.clear();
    localStorage.setItem('local:consent', JSON.stringify({ version: 1, date: '2026-12-27T00:00:00.000Z' }));
    localStorage.setItem(
      'local:memory',
      JSON.stringify({
        entries: {
          'self:city': {
            questionKey: 'self:city',
            displayLabel: 'city',
            personScope: 'self',
            answers: [{ id: 'a1', value: 'Lille', updatedAt: 1 }],
          },
        },
        sitePreferences: { 'old.fr': { 'self:city': 'a1' } },
        ignoredSites: ['muted.fr'],
      }),
    );
    localStorage.setItem(
      'local:settings',
      JSON.stringify({
        provider: 'openai',
        autofillMode: 'suggest',
        catProactive: true,
        effort: 'high',
        fastModels: { openai: 'gpt-5.4-mini' },
        aiNotes: 'keepmynotes',
        uiLanguage: 'en',
        shortcuts: { toggleWindow: 'Alt+Shift+W', catAction: 'Alt+C' },
      }),
    );
    localStorage.setItem('local:keys', JSON.stringify({ openai: 'sk-test-12345678901234567890' }));
  });
  await appPage.addScriptTag({ url: `${origin}/content.js` });
  const appFrame = await openPanelFrame(appPage);
  await pause(300);

  // Memory CRUD + no ignoredSites
  await appFrame.$eval('[data-tab="memory"]', (btn) => btn.click());
  await pause(250);
  const memInit = await appFrame.evaluate(() => ({
    hasCity: document.body.textContent?.includes('Lille') ?? false,
    hasIgnoredSection: Boolean(document.querySelector('[data-memory-ignored-sites]')),
  }));
  await appFrame.$eval('[data-action="memory-add"]', (btn) => btn.click());
  await pause(100);
  await appFrame.type('[data-memory-edit-label]', 'school');
  await appFrame.type('[data-memory-edit-value]', 'EPITECH');
  await appFrame.$eval('[data-action="memory-save"]', (btn) => btn.click());
  await pause(200);
  const memAfterAdd = await appFrame.evaluate(() => document.body.textContent?.includes('EPITECH') ?? false);
  await appFrame.type('[data-memory-search]', 'EPITECH');
  await pause(100);
  const memSearchCount = await appFrame.evaluate(() => document.querySelectorAll('[data-memory-row]').length);
  await appFrame.$eval('[data-action="memory-delete"]', (btn) => btn.click());
  await pause(80);
  await appFrame.$eval('[data-action="memory-delete-confirm"]', (btn) => btn.click());
  await pause(200);
  const memAfterDelete = await appFrame.evaluate(() => document.querySelectorAll('[data-memory-row]').length);
  check(
    'memory preserves v1.0.0 entries, drops ignoredSites, and supports add/search/delete',
    memInit.hasCity && !memInit.hasIgnoredSection && memAfterAdd && memSearchCount === 1 && memAfterDelete === 0,
    JSON.stringify({ memInit, memAfterAdd, memSearchCount, memAfterDelete }),
  );

  // Settings audit + legacy purge + blocked sites
  await appFrame.$eval('[data-tab="settings"]', (btn) => btn.click());
  await pause(300);
  const settingsInfo = await appFrame.evaluate(() => {
    const sections = [...document.querySelectorAll('[data-settings-section]')].map((s) => s.dataset.settingsSection);
    const hasCat = Boolean(document.querySelector('[data-settings-section="cat"]'));
    const hasAutofill = Boolean(document.querySelector('[data-autofill-mode]'));
    const hasProactive = Boolean(document.querySelector('[data-cat-proactive]'));
    const shortcuts = [...document.querySelectorAll('[data-shortcut]')].map((b) => b.dataset.shortcut);
    return { sections, hasCat, hasAutofill, hasProactive, shortcuts };
  });
  const storedSettings = await appPage.evaluate(() => JSON.parse(localStorage.getItem('local:settings') || '{}'));
  check(
    'settings has 4 sections (ai/look/shortcuts/data), no cat/autofill/proactive, only toggleWindow shortcut, purges legacy keys',
    JSON.stringify(settingsInfo.sections) === JSON.stringify(['ai', 'look', 'shortcuts', 'data']) &&
      !settingsInfo.hasCat &&
      !settingsInfo.hasAutofill &&
      !settingsInfo.hasProactive &&
      JSON.stringify(settingsInfo.shortcuts) === JSON.stringify(['toggleWindow']) &&
      !('autofillMode' in storedSettings) &&
      !('catProactive' in storedSettings) &&
      !('effort' in storedSettings) &&
      !('fastModels' in storedSettings),
    JSON.stringify({ settingsInfo, storedSettingsKeys: Object.keys(storedSettings) }),
  );

  // Blocked sites add/remove
  await appFrame.$eval('[data-blocked-sites-section] summary', (el) => el.click());
  await pause(100);
  await appFrame.type('[data-blocked-domain-input]', 'secret.example.org');
  await appFrame.$eval('[data-action="add-blocked-domain"]', (btn) => btn.click());
  await pause(150);
  const blockedChip = await appFrame.evaluate(() => Boolean(document.querySelector('[data-blocked-domain-chip="secret.example.org"]')));
  await appFrame.$eval('[data-blocked-domain-chip="secret.example.org"] .chip-x', (btn) => btn.click());
  await pause(150);
  const blockedChipGone = await appFrame.evaluate(() => !document.querySelector('[data-blocked-domain-chip="secret.example.org"]'));
  check('blocked sites add and remove work', blockedChip && blockedChipGone);

  // Withdraw consent clears session completely & keeps memory + settings
  await appFrame.$eval('[data-tab="chat"]', (btn) => btn.click());
  await pause(200);
  await appFrame.evaluate(() => {
    window.fetch = async () =>
      new Response(
        'data: {"choices":[{"delta":{"content":"reponse secrete zephquokka"},"finish_reason":"stop"}]}\n\n' +
          'data: [DONE]\n\n',
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      );
    const area = document.querySelector('[data-chat-input]');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    setter.call(area, 'question zephquokka');
    area.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await appFrame.$eval('[data-chat-send]', (btn) => btn.click());
  await pause(300);
  await appFrame.$eval('[data-tab="settings"]', (btn) => btn.click());
  await pause(200);
  await appFrame.$eval('[data-action="withdraw-consent"]', (btn) => btn.click());
  await pause(100);
  await appFrame.$eval('[data-action="withdraw-consent-confirm"]', (btn) => btn.click());
  await pause(2100);
  const afterWithdraw = await appPage.evaluate(() => {
    const keys = Object.keys(localStorage);
    const sessionKeys = keys.filter((k) => k.startsWith('session:'));
    const allText = keys.map((k) => localStorage.getItem(k) ?? '').join('\n').toLowerCase();
    return {
      sessionKeys,
      leaked: allText.includes('zephquokka'),
      hasConsent: keys.includes('local:consent'),
      hasMemory: keys.includes('local:memory'),
      hasSettings: keys.includes('local:settings'),
    };
  });
  check(
    'withdraw consent wipes session completely (after 2s) and keeps memory + settings',
    afterWithdraw.sessionKeys.length === 0 &&
      !afterWithdraw.leaked &&
      !afterWithdraw.hasConsent &&
      afterWithdraw.hasMemory &&
      afterWithdraw.hasSettings,
    JSON.stringify(afterWithdraw),
  );

  // Agree again then erase everything
  await appFrame.$eval('[data-action="consent-agree"]', (btn) => btn.click());
  await pause(250);
  await appFrame.$eval('[data-tab="settings"]', (btn) => btn.click());
  await pause(200);
  await appFrame.$eval('[data-action="erase-everything"]', (btn) => btn.click());
  await pause(100);
  await appFrame.$eval('[data-action="erase-everything-confirm"]', (btn) => btn.click());
  await pause(350);
  const afterErase = await appPage.evaluate(() => ({
    keys: Object.keys(localStorage),
    badge: window.__harnessBadgeText,
  }));
  const cardBack = await appFrame.evaluate(() => Boolean(document.querySelector('[data-consent-card]')));
  check(
    'erase everything wipes local + session and restores consent card',
    afterErase.keys.length === 0 && afterErase.badge === '!' && cardBack,
    JSON.stringify({ ...afterErase, cardBack }),
  );
  await appPage.close();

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
