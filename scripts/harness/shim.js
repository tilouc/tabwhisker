// a stand-in for the chrome extension apis, so the built bundle can be driven
// in an ordinary page.
//
// chrome 137+ ignores --load-extension, and an extension loaded over the
// devtools protocol has its pages blocked, so an automated check cannot open
// the real thing. this runs the real dist/content.js and dist/panel.js instead,
// in the real arrangement — a shadow-root host with an iframe — with the four
// apis they use backed by localStorage and a BroadcastChannel.
//
// what this does not cover: the service worker's own calls into chrome
// (commands, context menus, captureVisibleTab, scripting.executeScript). the
// worker's logic is unit tested, and the rest needs a hand check.

(() => {
  const BASE = location.origin;
  const channel = new BroadcastChannel('tabwhisker-harness');
  const listeners = [];
  let nextReply = 0;
  const waiting = new Map();

  // ------------------------------------------------------------- storage
  const area = (prefix) => ({
    async get(keys) {
      const names = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys ?? {});
      const out = {};
      for (const name of names) {
        const raw = localStorage.getItem(prefix + name);
        if (raw !== null) out[name] = JSON.parse(raw);
      }
      return out;
    },
    async set(items) {
      for (const [name, value] of Object.entries(items)) {
        localStorage.setItem(prefix + name, JSON.stringify(value));
      }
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

  async function handleInWorker(message) {
    switch (message.type) {
      case 'panel-ready': {
        const stored = await area('session:').get('pending-work');
        await area('session:').remove('pending-work');
        return stored['pending-work'] ?? { commands: [] };
      }
      case 'capture-tab': {
        // the real worker hides the window, waits for a paint, captures, and
        // shows it again. the same dance, with puppeteer taking the picture.
        await deliver({ type: 'conceal-for-capture' });
        await new Promise((resolve) => setTimeout(resolve, 60));
        try {
          const dataUrl = await window.__harnessCapture();
          return { ok: true, dataUrl };
        } catch (error) {
          return { ok: false, error: String(error) };
        } finally {
          await deliver({ type: 'reveal-after-capture' });
        }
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
    const replies = [];
    for (const listener of listeners) {
      replies.push(
        new Promise((resolve) => {
          const keep = listener(message, {}, resolve);
          if (keep !== true) resolve(undefined);
        }),
      );
    }
    channel.postMessage({ kind: 'broadcast', message });
    return Promise.all(replies);
  }
  window.__harnessDeliver = deliver;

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
    storage: { local: area('local:'), session: area('session:') },
  };
})();
