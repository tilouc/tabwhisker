// a stand-in for the chrome extension apis, so the built bundle can be driven
// in an ordinary page.
//
// chrome 137+ ignores --load-extension, and an extension loaded over the
// devtools protocol has its pages blocked, so this runs the real dist/content.js
// and dist/panel.js instead, in the real arrangement — a shadow-root host with
// an iframe — with the chrome apis they use backed by localStorage and a
// BroadcastChannel.
//
// what this does not cover: the service worker's own calls into chrome
// (commands, context menus, captureVisibleTab, scripting.executeScript,
// chrome.debugger). the worker's logic is unit tested, and the rest needs a
// hand check.

(() => {
  const BASE = location.origin;
  const channel = new BroadcastChannel('tabwhisker-harness');
  const listeners = [];
  let nextReply = 0;
  const waiting = new Map();

  // ------------------------------------------------------------- storage
  const storageListeners = [];
  const area = (prefix, areaName) => ({
    async get(keys) {
      const names =
        typeof keys === 'string'
          ? [keys]
          : Array.isArray(keys)
            ? keys
            : Object.keys(keys ?? {});
      const out = {};
      for (const name of names) {
        const raw = localStorage.getItem(prefix + name);
        if (raw !== null) out[name] = JSON.parse(raw);
      }
      return out;
    },
    async set(items) {
      const changes = {};
      for (const [name, value] of Object.entries(items)) {
        const prevRaw = localStorage.getItem(prefix + name);
        const oldValue = prevRaw !== null ? JSON.parse(prevRaw) : undefined;
        localStorage.setItem(prefix + name, JSON.stringify(value));
        changes[name] = { oldValue, newValue: value };
      }
      channel.postMessage({ kind: 'storage-changed', areaName, changes });
      for (const fn of storageListeners) fn(changes, areaName);
    },
    async remove(keys) {
      for (const name of typeof keys === 'string' ? [keys] : keys) {
        localStorage.removeItem(prefix + name);
      }
    },
  });

  // --------------------------------------------------- the fake worker
  // only the top frame runs it, exactly as one service worker serves every tab.
  const isWorkerHost = window.top === window;
  let pendingMountNonce = null;
  let panelAuthorized = false;

  /** delivers a message to top-frame listeners and returns the first defined reply. */
  async function deliverLocal(message) {
    const replies = await Promise.all(
      listeners.map(
        (listener) =>
          new Promise((resolve) => {
            let settled = false;
            const respond = (value) => {
              if (!settled) {
                settled = true;
                resolve(value);
              }
            };
            const keep = listener(message, {}, respond);
            if (keep !== true && !settled) {
              settled = true;
              resolve(undefined);
            }
          }),
      ),
    );
    return replies.find((value) => value !== undefined);
  }

  async function handleInWorker(message) {
    switch (message.type) {
      case 'content-ready': {
        const stored = await area('session:').get('window-open');
        return { ok: true, open: stored['window-open'] === true };
      }
      case 'register-panel-mount': {
        if (typeof message.nonce === 'string' && /^[0-9a-f]{32}$/.test(message.nonce)) {
          pendingMountNonce = message.nonce;
          panelAuthorized = false;
          return { ok: true };
        }
        return { ok: false, error: 'invalid mount nonce' };
      }
      case 'panel-ready': {
        let authorized = false;
        if (typeof message.mountNonce === 'string') {
          if (pendingMountNonce && message.mountNonce === pendingMountNonce) {
            pendingMountNonce = null;
            panelAuthorized = true;
            authorized = true;
          }
        } else if (panelAuthorized) {
          authorized = true;
        }
        if (!authorized) {
          return { commands: [], authorized: false };
        }
        const stored = await area('session:').get('pending-work');
        await area('session:').remove('pending-work');
        return { ...(stored['pending-work'] ?? { commands: [] }), authorized: true, tabId: 1 };
      }
      case 'capture-tab': {
        // collect DOM snapshot while visible, then conceal window + overlay for capture.
        let snapshot = null;
        if (message.includeSnapshot !== false) {
          const snapReply = await deliverLocal({
            type: 'snapshot-page',
            ...(message.snapshotScope ? { scope: message.snapshotScope } : {}),
          });
          if (snapReply?.ok) snapshot = snapReply.snapshot;
        }
        await deliverLocal({ type: 'conceal-for-capture' });
        await new Promise((resolve) => setTimeout(resolve, 60));
        try {
          const dataUrl = await window.__harnessCapture();
          return { ok: true, dataUrl, snapshot };
        } catch (error) {
          return { ok: false, error: String(error) };
        } finally {
          await deliverLocal({ type: 'reveal-after-capture' });
        }
      }
      case 'snapshot-page':
      case 'read-page-context':
      case 'set-suggestions':
      case 'update-suggestion-style':
      case 'clear-suggestions':
      case 'set-guidance':
      case 'clear-guidance':
      case 'start-circle-select':
      case 'cancel-circle-select':
      case 'read-active-field':
      case 'replace-active-field':
      case 'autofill-status':
      case 'apply-autofill':
      case 'undo-autofill':
        return deliverLocal(message);
      case 'shortcut-triggered':
        window.__harnessLastShortcut = message.action;
        return { ok: true };
      case 'open-chrome-shortcuts':
        return { ok: true };
      case 'circle-selected': {
        let snapshot = null;
        const snapReply = await deliverLocal({ type: 'snapshot-page' });
        if (snapReply?.ok) snapshot = snapReply.snapshot;
        await deliverLocal({ type: 'conceal-for-capture' });
        await new Promise((resolve) => setTimeout(resolve, 60));
        let dataUrl = '';
        try {
          dataUrl = await window.__harnessCapture();
        } finally {
          await deliverLocal({ type: 'reveal-after-capture' });
        }
        if (!dataUrl) return { ok: false, error: 'capture failed' };
        channel.postMessage({
          kind: 'broadcast',
          message: {
            type: 'circle-captured',
            dataUrl,
            rect: message.rect,
            ...(typeof message.snappedText === 'string' ? { snappedText: message.snappedText } : {}),
            snapshot,
          },
        });
        return { ok: true };
      }
      case 'autofill-applied':
      case 'suggestions-dismissed':
      case 'guidance-state':
      case 'circle-captured':
      case 'circle-cancelled':
        channel.postMessage({ kind: 'broadcast', message });
        return { ok: true };
      case 'cdp-trusted-input':
        return { ok: false, error: 'cdp unavailable in harness' };
      case 'get-top-domain': {
        try {
          const parsed = new URL(location.href);
          return { ok: true, domain: parsed.hostname.toLowerCase().replace(/^www\./, '') };
        } catch {
          return { ok: true, domain: null };
        }
      }
      case 'record-filled-values': {
        const prev = (await area('session:').get('filled-values:1'))['filled-values:1'] ?? { memory: [], ai: [] };
        const next = {
          memory: [...(prev.memory ?? []), ...(message.memory ?? [])],
          ai: [...(prev.ai ?? []), ...(message.ai ?? [])],
        };
        await area('session:').set({ 'filled-values:1': next });
        return { ok: true };
      }
      case 'get-filled-values': {
        const stored = await area('session:').get('filled-values:1');
        const base = stored['filled-values:1'] ?? { memory: [], ai: [] };
        const localReply = await deliverLocal({ type: 'get-local-filled-values' });
        const memory = [...(base.memory ?? [])];
        for (const rec of localReply?.memory ?? []) {
          if (!memory.some((m) => m.category === rec.category && m.value === rec.value)) {
            memory.push(rec);
          }
        }
        return { ok: true, filled: { memory, ai: base.ai ?? [] } };
      }
      case 'get-local-filled-values':
      case 'show-remember-bubble':
      case 'hide-remember-bubble':
        return deliverLocal(message);
      case 'set-site-preference': {
        const stored = await area('local:').get('memory');
        const mem = stored.memory ?? { entries: {}, sitePreferences: {}, ignoredSites: [] };
        let topDomain = '';
        try {
          topDomain = new URL(location.href).hostname.toLowerCase().replace(/^www\./, '');
        } catch {
          topDomain = '';
        }
        if (topDomain) {
          mem.sitePreferences = mem.sitePreferences ?? {};
          mem.sitePreferences[topDomain] = {
            ...(mem.sitePreferences[topDomain] ?? {}),
            [message.questionKey]: message.answerId,
          };
          await area('local:').set({ memory: mem });
        }
        return { ok: true };
      }
      case 'remember-candidates-update': {
        let topDomain = '';
        try {
          topDomain = new URL(location.href).hostname.toLowerCase().replace(/^www\./, '');
        } catch {
          topDomain = '';
        }
        const stored = await area('session:').get('pending-remember:1');
        const prev = stored['pending-remember:1'] ?? null;
        const map = new Map();
        for (const item of prev?.topDomain === topDomain ? prev.items ?? [] : []) {
          map.set(item.questionKey, item);
        }
        for (const item of message.candidates ?? []) {
          map.set(item.questionKey, item);
        }
        const merged = {
          topDomain,
          items: [...map.values()],
          submitted: message.submitted === true || (prev?.topDomain === topDomain && prev?.submitted === true),
          shownAfterSubmit: false,
          updatedAt: Date.now(),
        };
        if (merged.items.length > 0) {
          await area('session:').set({ 'pending-remember:1': merged });
          if (!merged.submitted) {
            await deliverLocal({ type: 'show-remember-bubble', state: merged });
          }
        }
        return { ok: true };
      }
      case 'remember-form-submitted': {
        const stored = await area('session:').get('pending-remember:1');
        const prev = stored['pending-remember:1'];
        if (prev) {
          prev.submitted = true;
          prev.shownAfterSubmit = false;
          await area('session:').set({ 'pending-remember:1': prev });
        }
        return { ok: true };
      }
      case 'remember-save': {
        const stored = await area('local:').get('memory');
        const mem = stored.memory ?? { entries: {}, sitePreferences: {}, ignoredSites: [] };
        let topDomain = '';
        try {
          topDomain = new URL(location.href).hostname.toLowerCase().replace(/^www\./, '');
        } catch {
          topDomain = '';
        }
        for (const item of message.items ?? []) {
          const key = item.questionKey;
          if (!key) continue;
          const answer = {
            id: 'a_' + Math.random().toString(36).slice(2, 10),
            value: String(item.value).trim(),
            updatedAt: Date.now(),
            ...(topDomain ? { sourceDomain: topDomain } : {}),
          };
          const existing = mem.entries[key];
          if (!existing) {
            mem.entries[key] = {
              questionKey: key,
              displayLabel: item.displayLabel || key,
              personScope: item.personScope || 'self',
              answers: [answer],
            };
          } else if (item.mode === 'replace') {
            existing.answers = [answer];
          } else {
            existing.answers = [answer, ...existing.answers.filter((a) => a.value !== answer.value)].slice(0, 5);
          }
        }
        await area('local:').set({ memory: mem });
        await area('session:').remove('pending-remember:1');
        await deliverLocal({ type: 'hide-remember-bubble' });
        return { ok: true };
      }
      case 'remember-ignore': {
        await area('session:').remove('pending-remember:1');
        await deliverLocal({ type: 'hide-remember-bubble' });
        return { ok: true };
      }
      case 'remember-mute-site': {
        const stored = await area('local:').get('memory');
        const mem = stored.memory ?? { entries: {}, sitePreferences: {}, ignoredSites: [] };
        let topDomain = '';
        try {
          topDomain = new URL(location.href).hostname.toLowerCase().replace(/^www\./, '');
        } catch {
          topDomain = '';
        }
        if (topDomain && !(mem.ignoredSites ?? []).includes(topDomain)) {
          mem.ignoredSites = [...(mem.ignoredSites ?? []), topDomain];
          await area('local:').set({ memory: mem });
        }
        await area('session:').remove('pending-remember:1');
        await deliverLocal({ type: 'hide-remember-bubble' });
        return { ok: true };
      }
      case 'close-window':
        await area('session:').set({ 'window-open': false });
        return { ok: true };
      case 'window-state':
        await area('session:').set({ 'window-open': message.open });
        return { ok: true };
      default:
        return undefined;
    }
  }

  /** delivers a message to every registered onMessage listener, anywhere. */
  function deliver(message) {
    const localPromise = deliverLocal(message);
    channel.postMessage({ kind: 'broadcast', message });
    return localPromise;
  }
  window.__harnessDeliver = deliver;
  window.__harnessSend = handleInWorker;

  channel.addEventListener('message', async (event) => {
    const data = event.data;
    if (data.kind === 'broadcast') {
      for (const listener of listeners) listener(data.message, {}, () => {});
      return;
    }
    if (data.kind === 'to-worker' && isWorkerHost) {
      const reply = await handleInWorker(data.message);
      channel.postMessage({ kind: 'reply', id: data.id, reply });
      return;
    }
    if (data.kind === 'storage-changed') {
      for (const fn of storageListeners) fn(data.changes, data.areaName);
      return;
    }
    if (data.kind === 'reply') {
      const resolve = waiting.get(data.id);
      if (resolve) {
        waiting.delete(data.id);
        resolve(data.reply);
      }
    }
  });

  // ----------------------------------------------------------- the api
  globalThis.chrome = {
    runtime: {
      id: 'harness',
      getURL: (path) => `${BASE}/${path.replace(/^\//, '')}`,
      async sendMessage(message) {
        if (isWorkerHost) return handleInWorker(message);
        const id = `m${(nextReply += 1)}`;
        return new Promise((resolve) => {
          waiting.set(id, resolve);
          channel.postMessage({ kind: 'to-worker', id, message });
          setTimeout(() => {
            if (waiting.delete(id)) resolve(undefined);
          }, 5000);
        });
      },
      onMessage: {
        addListener: (fn) => listeners.push(fn),
        removeListener: (fn) => {
          const at = listeners.indexOf(fn);
          if (at !== -1) listeners.splice(at, 1);
        },
      },
    },
    storage: {
      local: area('local:', 'local'),
      session: area('session:', 'session'),
      onChanged: {
        addListener: (fn) => storageListeners.push(fn),
        removeListener: (fn) => {
          const at = storageListeners.indexOf(fn);
          if (at !== -1) storageListeners.splice(at, 1);
        },
      },
    },
  };
})();
