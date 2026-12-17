// presentation widgets for the agent tab: safety/handover prompt cards
// and autonomous agent transcript blocks.

import { useCallback, useState } from 'react';
import { Button, INPUT_CLASSES } from '~/app/components/bits';
import { IconCheck, IconClose, IconCopy } from '~/app/components/icons';
import Markdown from '~/app/components/lazy-markdown';
import type {
  AgentPendingPrompt,
  AgentPromptAnswer,
  AgentQueuedItem,
  AgentRunSnapshot,
} from '~/shared/agent-protocol';
import { t, type UiLanguage } from '~/shared/i18n';

export function PendingPromptCard({
  prompt,
  lang,
  onAnswer,
}: {
  prompt: AgentPendingPrompt;
  lang: UiLanguage;
  onAnswer: (answer: AgentPromptAnswer) => void;
}): JSX.Element {
  const [askText, setAskText] = useState('');

  if (prompt.kind === 'write-confirm') {
    return (
      <div
        data-agent-prompt="write-confirm"
        className="flex flex-col gap-2 rounded-md border border-border border-l-2 border-l-warning bg-elevated p-3 text-xs text-foreground"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-medium text-foreground">
            {t(lang, 'agent.confirmTitle')}
          </span>
          <span className="font-mono text-2xs text-warning-foreground">
            {prompt.category.toLowerCase()}
          </span>
        </div>
        <p className="m-0 text-xs leading-snug text-muted">
          <span className="font-mono text-2xs text-foreground">{prompt.action}</span>{' '}
          <span>{prompt.target}</span>
          {prompt.site ? <span> ({prompt.site})</span> : null}
        </p>
        {prompt.reason ? (
          <p className="m-0 text-2xs leading-snug text-subtle">{prompt.reason}</p>
        ) : null}
        {prompt.destinationHost ? (
          <div
            data-agent-destination-host
            className="rounded-sm border border-border border-l-2 border-l-destructive bg-surface px-2 py-1 text-2xs text-destructive-foreground"
          >
            {t(lang, 'agent.crossSiteNotice', { host: prompt.destinationHost })}
          </div>
        ) : null}
        <div className="flex flex-wrap items-center justify-end gap-1.5 pt-0.5">
          {prompt.canRemember && prompt.site ? (
            <Button
              tone="quiet"
              size="sm"
              data-agent-approve-site
              onClick={() =>
                onAnswer({ kind: 'write-confirm', id: prompt.id, decision: 'approve-site' })
              }
            >
              {t(lang, 'agent.allowSite', { site: prompt.site })}
            </Button>
          ) : null}
          <Button
            tone="quiet"
            size="sm"
            data-agent-decline
            onClick={() =>
              onAnswer({ kind: 'write-confirm', id: prompt.id, decision: 'decline' })
            }
          >
            {t(lang, 'agent.decline')}
          </Button>
          <Button
            tone="accent"
            size="sm"
            data-agent-approve
            onClick={() =>
              onAnswer({ kind: 'write-confirm', id: prompt.id, decision: 'approve' })
            }
          >
            {t(lang, 'agent.approve')}
          </Button>
        </div>
      </div>
    );
  }

  if (prompt.kind === 'handover') {
    return (
      <div
        data-agent-prompt="handover"
        data-agent-handover-reason={prompt.reason}
        className="flex flex-col gap-2 rounded-md border border-border border-l-2 border-l-info bg-elevated p-3 text-xs text-foreground"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-medium text-foreground">
            {t(lang, 'agent.handoverTitle')}
          </span>
          <span className="font-mono text-2xs text-info-foreground">
            {prompt.reason.toLowerCase()}
          </span>
        </div>
        <p className="m-0 text-xs leading-snug text-muted">{prompt.message}</p>
        <p className="m-0 text-2xs leading-snug text-subtle">{t(lang, 'agent.handoverHint')}</p>
        <div className="flex flex-wrap items-center justify-end gap-1.5 pt-0.5">
          <Button
            tone="quiet"
            size="sm"
            data-agent-handover-cancel
            onClick={() => onAnswer({ kind: 'handover', id: prompt.id, decision: 'cancel' })}
          >
            {t(lang, 'agent.cancel')}
          </Button>
          <Button
            tone="accent"
            size="sm"
            data-agent-handover-done
            onClick={() => onAnswer({ kind: 'handover', id: prompt.id, decision: 'done' })}
          >
            {t(lang, 'agent.handoverDone')}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div
      data-agent-prompt="ask-input"
      className="flex flex-col gap-2 rounded-md border border-border border-l-2 border-l-border-strong bg-elevated p-3 text-xs text-foreground"
    >
      <p className="m-0 text-sm font-medium text-foreground">
        {t(lang, 'agent.questionTitle')}
      </p>
      <p className="m-0 text-xs leading-snug text-muted">{prompt.question}</p>
      <div className="flex items-center gap-1.5">
        <input
          type="text"
          data-agent-ask-input
          value={askText}
          onChange={(e) => setAskText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && askText.trim()) {
              e.preventDefault();
              onAnswer({
                kind: 'ask-input',
                id: prompt.id,
                decision: 'submit',
                text: askText.trim(),
              });
            }
          }}
          placeholder={t(lang, 'agent.questionPlaceholder')}
          className={`${INPUT_CLASSES} min-w-0 flex-1`}
        />
        <Button
          tone="quiet"
          size="sm"
          data-agent-ask-cancel
          onClick={() => onAnswer({ kind: 'ask-input', id: prompt.id, decision: 'cancel' })}
        >
          {t(lang, 'agent.cancel')}
        </Button>
        <Button
          tone="accent"
          size="sm"
          data-agent-ask-send
          disabled={!askText.trim()}
          onClick={() =>
            onAnswer({
              kind: 'ask-input',
              id: prompt.id,
              decision: 'submit',
              text: askText.trim(),
            })
          }
        >
          {t(lang, 'agent.send')}
        </Button>
      </div>
    </div>
  );
}

export function AgentMessageList({
  messages,
  uiLanguage = 'en',
  skipEnterIds,
  alwaysShowLastCopy = true,
}: {
  messages: AgentRunSnapshot['messages'];
  uiLanguage?: UiLanguage;
  skipEnterIds?: ReadonlySet<string>;
  alwaysShowLastCopy?: boolean;
}): JSX.Element {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const lastAssistantId = (() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i]!.role === 'assistant') return messages[i]!.id;
    }
    return null;
  })();

  const copyMessage = useCallback((id: string, text: string) => {
    void navigator.clipboard.writeText(text).then(
      () => {
        setCopiedId(id);
        window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1500);
      },
      () => {},
    );
  }, []);

  return (
    <>
      {messages.map((msg) => {
        const enterClass = skipEnterIds && !skipEnterIds.has(msg.id) ? ' tw-msg-enter' : '';
        if (msg.role === 'notice') {
          return (
            <div
              key={msg.id}
              className={`mx-auto rounded-sm border border-border bg-elevated px-2 py-0.5 text-center font-mono text-2xs text-subtle${enterClass}`}
            >
              {msg.text}
            </div>
          );
        }
        if (msg.role === 'user') {
          return (
            <div
              key={msg.id}
              className={`self-end max-w-[85%] rounded-md bg-elevated px-3 py-2 text-sm leading-[1.55] text-foreground${enterClass}`}
            >
              {msg.text}
            </div>
          );
        }
        const isLast = alwaysShowLastCopy && msg.id === lastAssistantId;
        const isCopied = copiedId === msg.id;
        return (
          <div
            key={msg.id}
            data-agent-reply={msg.outcome ?? 'success'}
            className={`group flex flex-col gap-1.5${enterClass}`}
          >
            {msg.outcome === 'failed' ? (
              <div className="flex items-center gap-1.5">
                <span className="font-mono text-2xs text-destructive-foreground">
                  {msg.outcome}
                </span>
              </div>
            ) : null}
            <Markdown uiLanguage={uiLanguage}>{msg.text}</Markdown>
            <div className="flex items-center justify-start">
              <button
                type="button"
                onClick={() => copyMessage(msg.id, msg.text)}
                aria-label={t(uiLanguage, isCopied ? 'md.copiedAria' : 'solve.copy')}
                title={t(uiLanguage, isCopied ? 'solve.copied' : 'solve.copy')}
                className={`inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-sm border-0 bg-transparent text-muted transition-[color,background-color,opacity] duration-[120ms] hover:bg-elevated hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface ${
                  isLast || isCopied
                    ? 'opacity-100'
                    : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
                } ${isCopied ? 'text-success-foreground' : ''}`}
              >
                {isCopied ? <IconCheck size={14} /> : <IconCopy size={14} />}
              </button>
            </div>
          </div>
        );
      })}
    </>
  );
}

export function AgentQueuedList({
  items,
  lang,
  onSendNow,
  onRemove,
}: {
  items: AgentQueuedItem[];
  lang: UiLanguage;
  onSendNow: (id: string) => void;
  onRemove: (id: string) => void;
}): JSX.Element | null {
  if (items.length === 0) return null;
  return (
    <div data-agent-queued-list className="mt-auto flex flex-col gap-1.5 pt-1">
      {items.map((item) => (
        <div
          key={item.id}
          data-agent-queued-item={item.id}
          className="ml-6 flex flex-col gap-1.5 self-end rounded-md border border-dashed border-border-strong bg-elevated px-3 py-2 text-xs text-foreground"
        >
          <p className="m-0 whitespace-pre-wrap break-words leading-relaxed">{item.text}</p>
          <div className="flex items-center justify-end gap-1.5">
            <span className="mr-auto font-mono text-2xs text-muted">
              {t(lang, 'agent.queuedBadge')}
            </span>
            <Button
              tone="plain"
              size="sm"
              data-agent-queued-send-now
              onClick={() => onSendNow(item.id)}
            >
              {t(lang, 'agent.sendNow')}
            </Button>
            <Button
              tone="quiet"
              size="sm"
              data-agent-queued-remove
              aria-label={t(lang, 'agent.removeQueued')}
              title={t(lang, 'agent.removeQueued')}
              onClick={() => onRemove(item.id)}
            >
              <IconClose size={14} />
            </Button>
          </div>
        </div>
      ))}
    </div>
  );
}
