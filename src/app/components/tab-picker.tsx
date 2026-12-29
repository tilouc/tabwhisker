// `@tab` multi-tab reference context picker for the composer `+` menu and
// removable attached-tab strip.

import { useCallback, useState } from 'react';
import { IconCheck, IconClose, IconTab } from '~/app/components/icons';
import { t, type UiLanguage } from '~/shared/i18n';
import type {
  RuntimeMessage,
  TabContext,
  TabContextReply,
  TabsListReply,
  TabSummary,
} from '~/shared/protocol';

const MAX_ATTACHED_TABS = 3;

function shortHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

export function TabPickerMenuItem({
  attached,
  onAttach,
  disabled,
  uiLanguage = 'en',
  onClosePopover,
}: {
  attached: TabContext[];
  onAttach(tab: TabContext): void;
  disabled?: boolean;
  uiLanguage?: UiLanguage;
  onClosePopover?(): void;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [readingId, setReadingId] = useState<number | null>(null);
  const [tabs, setTabs] = useState<TabSummary[]>([]);
  const [error, setError] = useState<string | null>(null);

  const toggle = useCallback(async () => {
    if (open) {
      setOpen(false);
      return;
    }
    setError(null);
    setOpen(true);
    setLoading(true);
    try {
      const reply = (await chrome.runtime
        .sendMessage({ type: 'list-tabs' } satisfies RuntimeMessage)
        .catch(() => null)) as TabsListReply | null;
      if (!reply?.ok) {
        setError(reply?.error ?? t(uiLanguage, 'tabs.listError'));
        setTabs([]);
      } else {
        setTabs(reply.tabs);
      }
    } finally {
      setLoading(false);
    }
  }, [open, uiLanguage]);

  const pickTab = useCallback(
    async (tab: TabSummary) => {
      if (attached.some((item) => item.tabId === tab.id)) {
        setOpen(false);
        onClosePopover?.();
        return;
      }
      if (attached.length >= MAX_ATTACHED_TABS) {
        setError(t(uiLanguage, 'tabs.limitError', { max: MAX_ATTACHED_TABS }));
        return;
      }
      setError(null);
      setReadingId(tab.id);
      try {
        const reply = (await chrome.runtime
          .sendMessage({ type: 'read-tab-context', tabId: tab.id } satisfies RuntimeMessage)
          .catch(() => null)) as TabContextReply | null;
        if (!reply?.ok) {
          setError(reply?.error ?? t(uiLanguage, 'tabs.readError'));
          return;
        }
        onAttach(reply.tab);
        setOpen(false);
        onClosePopover?.();
      } finally {
        setReadingId(null);
      }
    },
    [attached, onAttach, onClosePopover, uiLanguage],
  );

  return (
    <div>
      <button
        type="button"
        role="menuitem"
        data-action="attach-tab"
        aria-expanded={open}
        aria-label={t(uiLanguage, 'tabs.pickerTitle')}
        disabled={disabled}
        onClick={() => void toggle()}
        title={t(uiLanguage, 'tabs.pickerTitle')}
        className="menu-row"
      >
        <IconTab size={16} />
        <span className="menu-row-label">{t(uiLanguage, 'tabs.menuLabel')}</span>
        <span className="menu-row-meta">
          {attached.length > 0 ? `${attached.length}/${MAX_ATTACHED_TABS}` : '@tab'}
        </span>
      </button>

      {open ? (
        <div data-tab-picker-menu className="tab-list-sub">
          <div className="tab-sub-head">
            <span>{t(uiLanguage, 'tabs.header')}</span>
            <button
              type="button"
              className="chip-x"
              onClick={() => setOpen(false)}
              aria-label={t(uiLanguage, 'tabs.closeAria')}
            >
              <IconClose size={14} />
            </button>
          </div>
          {error ? (
            <p className="status-line bad" role="alert" style={{ padding: '4px 8px', fontSize: '13px' }}>
              {error}
            </p>
          ) : null}
          {loading ? (
            <p className="soft" style={{ padding: '6px 8px', fontSize: '13px' }}>
              {t(uiLanguage, 'tabs.loading')}
            </p>
          ) : tabs.length === 0 ? (
            <p className="soft" style={{ padding: '6px 8px', fontSize: '13px' }}>
              {t(uiLanguage, 'tabs.empty')}
            </p>
          ) : (
            tabs.map((tab) => {
              const already = attached.some((item) => item.tabId === tab.id);
              const busy = readingId === tab.id;
              const host = shortHost(tab.url);
              return (
                <button
                  key={tab.id}
                  type="button"
                  data-tab-option={tab.id}
                  disabled={busy || already}
                  onClick={() => void pickTab(tab)}
                  className="tab-sub-btn"
                >
                  <span className="tab-sub-title">
                    {busy ? t(uiLanguage, 'tabs.reading') : already ? <IconCheck size={14} /> : null}
                    <span className="menu-row-label">{tab.title}</span>
                  </span>
                  {host ? <span className="tab-sub-host">{host}</span> : null}
                </button>
              );
            })
          )}
        </div>
      ) : null}
    </div>
  );
}

export function AttachedTabStrip({
  tabs,
  onRemove,
  uiLanguage = 'en',
}: {
  tabs: TabContext[];
  onRemove(tabId: number): void;
  uiLanguage?: UiLanguage;
}): JSX.Element | null {
  if (!tabs.length) return null;
  return (
    <div data-attached-tabs className="attachments">
      {tabs.map((tab) => {
        const host = shortHost(tab.url);
        return (
          <span key={tab.tabId} className="chip">
            <span className="chip-label" title={`${tab.title} (${tab.url})`}>
              {`@tab ${tab.title || host}`}
            </span>
            <button
              type="button"
              className="chip-x"
              onClick={() => onRemove(tab.tabId)}
              aria-label={t(uiLanguage, 'tabs.removeAria', { title: tab.title || host })}
            >
              <IconClose size={14} />
            </button>
          </span>
        );
      })}
    </div>
  );
}
