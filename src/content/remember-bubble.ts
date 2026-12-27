// Single corner remember bubble rendered ONLY in the top frame inside
// tabwhisker's closed shadow root. Lazy: zero DOM until candidates arrive.

import { DEFAULT_ACCENT, themePalette } from '~/shared/accent';
import { t, type UiLanguage } from '~/shared/i18n';
import type { PendingRememberCandidate, PendingRememberState } from '~/shared/memory';
import type { RuntimeMessage } from '~/shared/protocol';
import type { ThemeMode } from '~/shared/settings';
import { createCatSvg } from './cat-svg';

export interface RememberBubbleController {
  show(state: PendingRememberState): void;
  hide(): void;
  setTheme(theme: ThemeMode, accent: string): void;
  setLanguage(lang: UiLanguage): void;
  isOpen(): boolean;
}

export function createRememberBubble(shadow: ShadowRoot): RememberBubbleController {
  let theme: ThemeMode = 'dark';
  let accent: string = DEFAULT_ACCENT;
  let lang: UiLanguage = 'en';
  let mounted = false;
  let expanded = false;
  let current: PendingRememberState | null = null;
  let items: PendingRememberCandidate[] = [];

  let container: HTMLDivElement | null = null;
  let styleEl: HTMLStyleElement | null = null;

  const applyThemeVars = (): void => {
    if (!container) return;
    const p = themePalette(accent, theme);
    container.style.setProperty('--tw-rem-bg', p.elevated);
    container.style.setProperty('--tw-rem-surface', p.surface);
    container.style.setProperty('--tw-rem-fg', p.foreground);
    container.style.setProperty('--tw-rem-muted', p.muted);
    container.style.setProperty('--tw-rem-border', p.borderStrong);
    container.style.setProperty('--tw-rem-accent', p.accent);
    container.style.setProperty('--tw-rem-accent-ink', p.accentInk);
    container.style.setProperty('--tw-rem-shadow', p.popoverShadow);
  };

  const ensureMounted = (): void => {
    if (mounted) return;
    mounted = true;

    styleEl = document.createElement('style');
    styleEl.textContent = `
      .tw-rem-wrap {
        position: fixed;
        left: 16px;
        bottom: 16px;
        z-index: 2147483644;
        display: none;
        flex-direction: column;
        align-items: flex-start;
        gap: 8px;
        font: 400 12.5px/1.4 system-ui, -apple-system, sans-serif;
        color: var(--tw-rem-fg, #ededef);
        pointer-events: none;
      }
      .tw-rem-wrap[data-visible='true'] { display: flex; }
      .tw-rem-pill {
        pointer-events: auto;
        display: inline-flex;
        align-items: center;
        gap: 7px;
        padding: 7px 12px;
        border-radius: 999px;
        border: 1px solid var(--tw-rem-border, #ffffff28);
        background: var(--tw-rem-bg, #18181b);
        color: var(--tw-rem-fg, #ededef);
        font: 500 12.5px/1.2 system-ui, -apple-system, sans-serif;
        cursor: pointer;
        box-shadow: var(--tw-rem-shadow, 0 8px 24px -6px rgba(0, 0, 0, 0.48));
        transition: transform 140ms ease, opacity 140ms ease;
      }
      .tw-rem-pill:hover { transform: translateY(-1px); }
      .tw-rem-pill svg { width: 34px; height: 14px; display: block; flex-shrink: 0; }
      .tw-rem-card {
        pointer-events: auto;
        width: 310px;
        max-width: calc(100vw - 32px);
        max-height: 360px;
        overflow-y: auto;
        border-radius: 12px;
        border: 1px solid var(--tw-rem-border, #ffffff28);
        background: var(--tw-rem-bg, #18181b);
        color: var(--tw-rem-fg, #ededef);
        box-shadow: var(--tw-rem-shadow, 0 12px 32px -8px rgba(0, 0, 0, 0.52));
        padding: 12px;
        display: flex;
        flex-direction: column;
        gap: 9px;
      }
      .tw-rem-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        font-weight: 600;
        font-size: 13px;
      }
      .tw-rem-head-left { display: inline-flex; align-items: center; gap: 7px; }
      .tw-rem-head-left svg { width: 34px; height: 14px; display: block; }
      .tw-rem-list { display: flex; flex-direction: column; gap: 7px; }
      .tw-rem-row {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        padding: 7px 8px;
        border-radius: 8px;
        border: 1px solid var(--tw-rem-border, #ffffff18);
        background: var(--tw-rem-surface, #111113);
      }
      .tw-rem-row input[type='checkbox'] {
        margin: 2px 0 0;
        accent-color: var(--tw-rem-accent, #d42675);
        cursor: pointer;
      }
      .tw-rem-meta { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
      .tw-rem-label { font-weight: 600; font-size: 12px; color: var(--tw-rem-fg, #ededef); word-break: break-word; }
      .tw-rem-val {
        font-size: 12px;
        color: var(--tw-rem-muted, #a1a1aa);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .tw-rem-note { font-size: 11px; color: var(--tw-rem-muted, #a1a1aa); }
      .tw-rem-conflict { display: inline-flex; gap: 4px; margin-top: 3px; }
      .tw-rem-mode-btn {
        font: 500 11px/1.2 system-ui, -apple-system, sans-serif;
        padding: 2px 7px;
        border-radius: 6px;
        border: 1px solid var(--tw-rem-border, #ffffff28);
        background: transparent;
        color: var(--tw-rem-muted, #a1a1aa);
        cursor: pointer;
      }
      .tw-rem-mode-btn[data-active='true'] {
        background: var(--tw-rem-accent, #d42675);
        border-color: var(--tw-rem-accent, #d42675);
        color: var(--tw-rem-accent-ink, #ffffff);
      }
      .tw-rem-actions {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        padding-top: 2px;
      }
      .tw-rem-btn {
        font: 500 12px/1.2 system-ui, -apple-system, sans-serif;
        padding: 6px 10px;
        border-radius: 8px;
        border: 1px solid var(--tw-rem-border, #ffffff24);
        background: transparent;
        color: var(--tw-rem-fg, #ededef);
        cursor: pointer;
      }
      .tw-rem-btn-primary {
        background: var(--tw-rem-accent, #d42675);
        border-color: var(--tw-rem-accent, #d42675);
        color: var(--tw-rem-accent-ink, #ffffff);
      }
      .tw-rem-btn-muted {
        color: var(--tw-rem-muted, #a1a1aa);
        border-color: transparent;
        padding-left: 4px;
        padding-right: 4px;
      }
      @media (prefers-reduced-motion: reduce) {
        .tw-rem-pill { transition: none !important; }
      }
    `;

    container = document.createElement('div');
    container.className = 'tw-rem-wrap';
    container.dataset.rememberBubble = 'true';
    shadow.append(styleEl, container);
    applyThemeVars();
  };

  const titleText = (): string => {
    const count = items.length;
    return count === 1 ? t(lang, 'remember.titleOne') : t(lang, 'remember.title', { count });
  };

  const render = (): void => {
    if (!container) return;
    if (!current || items.length === 0) {
      container.replaceChildren();
      delete container.dataset.visible;
      return;
    }
    container.dataset.visible = 'true';
    container.replaceChildren();

    if (!expanded) {
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = 'tw-rem-pill';
      pill.dataset.rememberToggle = 'true';
      pill.append(createCatSvg({ accent, width: 34, height: 14 }));
      const label = document.createElement('span');
      label.textContent = titleText();
      pill.append(label);
      pill.addEventListener('click', (event) => {
        if (!event.isTrusted) return;
        event.stopPropagation();
        expanded = true;
        render();
      });
      container.append(pill);
      return;
    }

    const card = document.createElement('div');
    card.className = 'tw-rem-card';
    card.dataset.rememberCard = 'true';

    const head = document.createElement('div');
    head.className = 'tw-rem-head';
    const headLeft = document.createElement('span');
    headLeft.className = 'tw-rem-head-left';
    headLeft.append(createCatSvg({ accent, width: 34, height: 14 }));
    const headTitle = document.createElement('span');
    headTitle.textContent = titleText();
    headLeft.append(headTitle);
    head.append(headLeft);

    const list = document.createElement('div');
    list.className = 'tw-rem-list';

    items.forEach((item, idx) => {
      const row = document.createElement('div');
      row.className = 'tw-rem-row';

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = item.checked;
      cb.dataset.rememberIndex = String(idx);
      cb.addEventListener('change', (event) => {
        if (!event.isTrusted) {
          cb.checked = item.checked;
          return;
        }
        item.checked = cb.checked;
      });

      const meta = document.createElement('div');
      meta.className = 'tw-rem-meta';

      const lbl = document.createElement('div');
      lbl.className = 'tw-rem-label';
      lbl.textContent = item.displayLabel;

      const val = document.createElement('div');
      val.className = 'tw-rem-val';
      val.textContent = item.value;
      val.title = item.value;

      meta.append(lbl, val);

      if (item.personScope !== 'self') {
        const note = document.createElement('div');
        note.className = 'tw-rem-note';
        note.textContent = t(lang, 'remember.otherPersonNote');
        meta.append(note);
      }

      if (item.isConflict) {
        const conflict = document.createElement('div');
        conflict.className = 'tw-rem-conflict';
        for (const mode of ['add', 'replace'] as const) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'tw-rem-mode-btn';
          btn.dataset.active = String(item.mode === mode);
          btn.dataset.rememberMode = mode;
          btn.textContent = t(lang, mode === 'add' ? 'remember.add' : 'remember.replace');
          btn.addEventListener('click', (event) => {
            if (!event.isTrusted) return;
            item.mode = mode;
            render();
          });
          conflict.append(btn);
        }
        meta.append(conflict);
      }

      row.append(cb, meta);
      list.append(row);
    });

    const actions = document.createElement('div');
    actions.className = 'tw-rem-actions';

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'tw-rem-btn tw-rem-btn-primary';
    saveBtn.dataset.rememberSave = 'true';
    saveBtn.textContent = t(lang, 'remember.save');
    saveBtn.addEventListener('click', (event) => {
      if (!event.isTrusted) return;
      const selected = items.filter((item) => item.checked);
      if (selected.length > 0) {
        saveBtn.disabled = true;
        chrome.runtime
          .sendMessage({ type: 'remember-save', items: selected } satisfies RuntimeMessage)
          .then((reply: { ok?: boolean } | undefined) => {
            saveBtn.disabled = false;
            if (reply?.ok) {
              hide();
            }
          })
          .catch(() => {
            saveBtn.disabled = false;
          });
      } else {
        hide();
        chrome.runtime
          .sendMessage({ type: 'remember-ignore' } satisfies RuntimeMessage)
          .catch(() => {});
      }
    });

    const ignoreBtn = document.createElement('button');
    ignoreBtn.type = 'button';
    ignoreBtn.className = 'tw-rem-btn';
    ignoreBtn.dataset.rememberIgnore = 'true';
    ignoreBtn.textContent = t(lang, 'remember.ignore');
    ignoreBtn.addEventListener('click', (event) => {
      if (!event.isTrusted) return;
      hide();
      chrome.runtime
        .sendMessage({ type: 'remember-ignore' } satisfies RuntimeMessage)
        .catch(() => {});
    });

    const muteBtn = document.createElement('button');
    muteBtn.type = 'button';
    muteBtn.className = 'tw-rem-btn tw-rem-btn-muted';
    muteBtn.dataset.rememberMute = 'true';
    muteBtn.textContent = t(lang, 'remember.muteSite');
    muteBtn.addEventListener('click', (event) => {
      if (!event.isTrusted) return;
      hide();
      chrome.runtime
        .sendMessage({ type: 'remember-mute-site' } satisfies RuntimeMessage)
        .catch(() => {});
    });

    actions.append(saveBtn, ignoreBtn, muteBtn);
    card.append(head, list, actions);
    container.append(card);
  };

  const show = (state: PendingRememberState): void => {
    if (!state.items.length) {
      hide();
      return;
    }
    ensureMounted();
    current = state;
    items = state.items.map((item) => ({ ...item }));
    applyThemeVars();
    render();
  };

  const hide = (): void => {
    current = null;
    items = [];
    expanded = false;
    render();
  };

  return {
    show,
    hide,
    setTheme: (nextTheme, nextAccent) => {
      theme = nextTheme;
      accent = nextAccent || DEFAULT_ACCENT;
      applyThemeVars();
      if (current) render();
    },
    setLanguage: (nextLang) => {
      lang = nextLang;
      if (current) render();
    },
    isOpen: () => current !== null,
  };
}
