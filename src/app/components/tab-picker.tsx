// compact `@tab` multi-tab reference context picker for the agent popover menu
// and removable attached-tab strip.

import { useCallback, useState } from 'react';
import { Note, Spinner } from '~/app/components/bits';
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
    <div className="flex flex-col gap-1">
      <button
        type="button"
        role="menuitem"
        data-action="attach-tab"
        aria-expanded={open}
        aria-label={t(uiLanguage, 'tabs.pickerTitle')}
        disabled={disabled}
        onClick={() => void toggle()}
        title={t(uiLanguage, 'tabs.pickerTitle')}
        className={`flex h-7 w-full cursor-pointer items-center gap-2 rounded-sm border-0 px-2 text-left text-xs transition-colors duration-[120ms] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:pointer-events-none disabled:opacity-45 ${
          open || attached.length > 0
            ? 'bg-elevated-hover font-medium text-foreground'
            : 'bg-transparent text-foreground hover:bg-elevated-hover'
        }`}
      >
        <span className="inline-flex shrink-0 text-muted">
          {loading ? <Spinner /> : <IconTab size={14} />}
        </span>
        <span className="min-w-0 flex-1 truncate">{t(uiLanguage, 'tabs.menuLabel')}</span>
        <span className="shrink-0 font-mono text-2xs text-subtle">
          {attached.length > 0 ? `${attached.length}/${MAX_ATTACHED_TABS}` : '@tab'}
        </span>
      </button>

      {open ? (
        <div
          data-tab-picker-menu
          className="flex flex-col gap-1 rounded-md border border-border bg-canvas p-1.5"
        >
          <div className="flex items-center justify-between gap-2 px-1">
            <span className="text-2xs font-medium text-muted">{t(uiLanguage, 'tabs.header')}</span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="flex h-5 w-5 cursor-pointer items-center justify-center rounded-sm border-0 bg-transparent text-subtle hover:text-foreground"
              aria-label={t(uiLanguage, 'tabs.closeAria')}
            >
              <IconClose size={14} />
            </button>
          </div>
          {error ? <Note tone="bad" className="py-1 text-2xs">{error}</Note> : null}
          {loading ? (
            <div className="flex items-center gap-1.5 px-1 py-1.5 text-2xs text-subtle">
              <Spinner /> <span>{t(uiLanguage, 'tabs.loading')}</span>
            </div>
          ) : tabs.length === 0 ? (
            <p className="m-0 px-1 py-1 text-2xs text-subtle">{t(uiLanguage, 'tabs.empty')}</p>
          ) : (
            <ul className="m-0 flex max-h-36 list-none flex-col gap-1 overflow-y-auto p-0">
              {tabs.map((tab) => {
                const already = attached.some((item) => item.tabId === tab.id);
                const busy = readingId === tab.id;
                const host = shortHost(tab.url);
                return (
                  <li key={tab.id}>
                    <button
                      type="button"
                      data-tab-option={tab.id}
                      disabled={busy || already}
                      onClick={() => void pickTab(tab)}
                      className="flex w-full cursor-pointer flex-col rounded-sm border border-border bg-elevated px-2 py-1 text-left transition-colors duration-[120ms] hover:border-border-strong hover:bg-elevated-hover disabled:cursor-default disabled:opacity-55"
                    >
                      <span className="inline-flex items-center gap-1 truncate text-xs font-medium text-foreground">
                        {busy ? t(uiLanguage, 'tabs.reading') : already ? <IconCheck size={14} className="shrink-0 text-accent" /> : null}
                        <span className="truncate">{tab.title}</span>
                      </span>
                      {host ? <span className="truncate text-2xs text-subtle">{host}</span> : null}
                    </button>
                  </li>
                );
              })}
            </ul>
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
    <div data-attached-tabs className="flex shrink-0 flex-wrap gap-1">
      {tabs.map((tab) => {
        const host = shortHost(tab.url);
        return (
          <span
            key={tab.tabId}
            className="inline-flex max-w-full items-center gap-1 rounded-sm border border-accent/40 bg-accent-soft px-1.5 py-0.5 text-2xs text-foreground"
          >
            <span className="max-w-[170px] truncate" title={`${tab.title} (${tab.url})`}>
              {`@tab ${tab.title || host}`}
            </span>
            <button
              type="button"
              onClick={() => onRemove(tab.tabId)}
              aria-label={t(uiLanguage, 'tabs.removeAria', { title: tab.title || host })}
              className="inline-flex cursor-pointer items-center border-0 bg-transparent p-0 text-subtle hover:text-foreground"
            >
              <IconClose size={14} className="h-3 w-3" />
            </button>
          </span>
        );
      })}
    </div>
  );
}
