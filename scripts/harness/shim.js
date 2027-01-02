// a stand-in for the chrome extension apis, so the built bundle can be driven
// in an ordinary page.
//
// runs dist/content.js and dist/panel.js in the real arrangement — a closed
// shadow-root host with an iframe — with chrome apis backed by localStorage
// and a BroadcastChannel.

(() => {
  const BASE = location.origin;
  const channel = new BroadcastChannel('tabwhisker-harness');
  const listeners = [];
  let nextReply = 0;
  const waiting = new Map();

  // ------------------------------------------------------------- storage
  const storageListeners = [];
  const hasValidConsentRaw = (raw) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
    return raw.version === 1 && typeof raw.date === 'string' && Number.isFinite(Date.parse(raw.date));
  };
  const isConsentedInHarness = () => {
    try {
      const raw = localStorage.getItem('local:consent');
      return raw ? hasValidConsentRaw(JSON.parse(raw)) : false;
    } catch {
      return false;
    }
  };
  const syncBadge = () => {
    window.__harnessBadgeText = isConsentedInHarness() ? '' : '!';
  };
  syncBadge();
  const area = (prefix, areaName) => ({
    async get(keys) {
      if (keys === null || keys === undefined) {
        const out = {};
        for (let i = 0; i < localStorage.length; i += 1) {
          const fullKey = localStorage.key(i);
          if (fullKey && fullKey.startsWith(prefix)) {
            out[fullKey.slice(prefix.length)] = JSON.parse(localStorage.getItem(fullKey));
          }
        }
        return out;
      }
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
      if (areaName === 'local') syncBadge();
      channel.postMessage({ kind: 'storage-changed', areaName, changes });
      for (const fn of storageListeners) fn(changes, areaName);
    },
    async remove(keys) {
      const changes = {};
      for (const name of typeof keys === 'string' ? [keys] : keys) {
        const prevRaw = localStorage.getItem(prefix + name);
        if (prevRaw !== null) {
          changes[name] = { oldValue: JSON.parse(prevRaw), newValue: undefined };
          localStorage.removeItem(prefix + name);
        }
      }
      if (areaName === 'local') syncBadge();
      if (Object.keys(changes).length > 0) {
        channel.postMessage({ kind: 'storage-changed', areaName, changes });
        for (const fn of storageListeners) fn(changes, areaName);
      }
    },
    async clear() {
      const changes = {};
      const toRemove = [];
      for (let i = 0; i < localStorage.length; i += 1) {
        const fullKey = localStorage.key(i);
        if (fullKey && fullKey.startsWith(prefix)) toRemove.push(fullKey);
      }
      for (const fullKey of toRemove) {
        const name = fullKey.slice(prefix.length);
        const prevRaw = localStorage.getItem(fullKey);
        changes[name] = {
          oldValue: prevRaw !== null ? JSON.parse(prevRaw) : undefined,
          newValue: undefined,
        };
        localStorage.removeItem(fullKey);
      }
      if (areaName === 'local') syncBadge();
      if (Object.keys(changes).length > 0) {
        channel.postMessage({ kind: 'storage-changed', areaName, changes });
        for (const fn of storageListeners) fn(changes, areaName);
      }
    },
  });

  // --------------------------------------------------- the fake worker
  const isWorkerHost = window.top === window;
  let pendingMountNonce = null;
  let panelAuthorized = false;
  let windowOpenMem = false;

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

  function isCurrentHostBlockedBySettings() {
    try {
      const raw = localStorage.getItem('local:settings');
      if (!raw) return false;
      const settings = JSON.parse(raw);
      const list = Array.isArray(settings?.blockedDomains) ? settings.blockedDomains : [];
      const host = location.hostname.toLowerCase();
      return list.some((domain) => {
        const d = String(domain || '').trim().toLowerCase();
        return d && (host === d || host.endsWith(`.${d}`));
      });
    } catch {
      return false;
    }
  }

  function effectivePageStatus() {
    if (window.__harnessPageStatus?.decision) {
      return window.__harnessPageStatus;
    }
    if (isCurrentHostBlockedBySettings()) {
      return {
        ok: true,
        url: location.href,
        title: document.title || '',
        decision: {
          allowed: false,
          allowAutofill: false,
          allowCapture: false,
          allowSiteCache: false,
          category: 'other',
          blockedCategory: 'user-blocked',
          reason: 'you blocked this site in settings.',
        },
      };
    }
    return {
      ok: true,
      url: location.href,
      title: document.title || '',
      decision: {
        allowed: true,
        allowAutofill: true,
        allowCapture: true,
        allowSiteCache: true,
        category: 'other',
      },
    };
  }

  const UNCONSENTED_TYPES = new Set([
    'content-ready',
    'register-panel-mount',
    'panel-ready',
    'window-state',
    'close-window',
    'shortcut-triggered',
    'withdraw-consent',
    'erase-everything',
  ]);

  async function handleInWorker(message) {
    if (!UNCONSENTED_TYPES.has(message.type) && !isConsentedInHarness()) {
      return { ok: false, error: 'consent required.' };
    }
    switch (message.type) {
      case 'content-ready': {
        if (!isConsentedInHarness()) {
          return { ok: true, open: windowOpenMem };
        }
        const stored = await area('session:', 'session').get('window-open');
        return { ok: true, open: stored['window-open'] === true || windowOpenMem };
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
          return { authorized: false };
        }
        if (!isConsentedInHarness()) {
          return { authorized: true, tabId: 1, session: null };
        }
        const sessionStored = await area('session:', 'session').get('tab-session:1');
        return { authorized: true, tabId: 1, session: sessionStored['tab-session:1'] ?? null };
      }
      case 'page-status':
        return effectivePageStatus();
      case 'read-tab-context': {
        const status = effectivePageStatus();
        const decision = status?.decision;
        if (decision && (!decision.allowed || !decision.allowCapture)) {
          return {
            ok: false,
            error: decision.reason ?? 'selected tab is protected and cannot be read.',
            ...(decision.blockedCategory ? { blockedCategory: decision.blockedCategory } : {}),
          };
        }
        window.__harnessReadPageContextCount = (window.__harnessReadPageContextCount ?? 0) + 1;
        const reply = await deliverLocal({ type: 'read-page-context' });
        if (!reply?.ok) {
          return { ok: false, error: reply?.error ?? 'could not read tab content.' };
        }
        return {
          ok: true,
          tab: {
            tabId: 1,
            title: reply.title || document.title || location.href,
            url: reply.url || location.href,
            text: reply.text,
          },
        };
      }
      case 'get-host-font': {
        try {
          const res = await fetch(`${BASE}/__host-font.woff2`);
          if (!res.ok) return { ok: false };
          const bytes = new Uint8Array(await res.arrayBuffer());
          let binary = '';
          const chunk = 0x8000;
          for (let i = 0; i < bytes.length; i += chunk) {
            binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
          }
          return { ok: true, base64: btoa(binary) };
        } catch {
          return { ok: false };
        }
      }
      case 'shortcut-triggered': {
        if (message.action !== 'toggleWindow') return { ok: false, error: 'unknown shortcut.' };
        windowOpenMem = !windowOpenMem;
        if (isConsentedInHarness()) {
          await area('session:', 'session').set({ 'window-open': windowOpenMem });
        }
        await deliverLocal({ type: windowOpenMem ? 'show-window' : 'hide-window' });
        return { ok: true };
      }
      case 'open-chrome-shortcuts':
        return { ok: true };
      case 'withdraw-consent': {
        await area('local:', 'local').remove('consent');
        await area('session:', 'session').clear();
        syncBadge();
        return { ok: true };
      }
      case 'erase-everything': {
        await area('local:', 'local').clear();
        await area('session:', 'session').clear();
        syncBadge();
        return { ok: true };
      }
      case 'close-window':
        windowOpenMem = false;
        if (isConsentedInHarness()) {
          await area('session:', 'session').set({ 'window-open': false });
        }
        return { ok: true };
      case 'window-state':
        windowOpenMem = message.open;
        if (isConsentedInHarness()) {
          await area('session:', 'session').set({ 'window-open': message.open });
        }
        return { ok: true };
      default:
        return undefined;
    }
  }

  function deliver(message) {
    const localPromise = deliverLocal(message);
    channel.postMessage({ kind: 'broadcast', message });
    return localPromise;
  }
  window.__harnessDeliver = deliver;
  window.__harnessDeliverLocal = deliverLocal;
  window.__harnessSend = handleInWorker;

  channel.addEventListener('message', async (event) => {
    const data = event.data;
    if (data.kind === 'broadcast') {
      for (const listener of listeners) listener(data.message, {}, () => {});
      return;
    }
    if (data.kind === 'to-worker' && isWorkerHost) {
      if (data.message?.type === 'panel-ready' && !pendingMountNonce && !panelAuthorized) {
        return;
      }
      const reply = await handleInWorker(data.message);
      channel.postMessage({ kind: 'reply', id: data.id, reply });
      return;
    }
    if (data.kind === 'storage-changed') {
      if (data.areaName === 'local') syncBadge();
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
