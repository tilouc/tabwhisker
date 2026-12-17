// Shared types, slash shortcuts, and Markdown transcript export for Tabwhisker's
// autonomous browser agent mode. Pure TypeScript (no DOM or Chrome dependencies).

import type { AgentMode, SensitiveCategory } from './agent-safety';
import { findPrice, formatUsage } from './pricing';
import type { ProviderId, Usage } from './types';

export const AGENT_TOOL_NAMES = [
  'snapshot',
  'find',
  'read',
  'screenshot',
  'click',
  'set',
  'fill_form',
  'type',
  'press',
  'hover',
  'scroll',
  'navigate',
  'tabs',
  'wait',
  'save_file',
  'ask_user',
  'checkpoint',
  'done',
] as const;

export type AgentToolName = (typeof AGENT_TOOL_NAMES)[number];

export type AgentRunStatus =
  | 'idle'
  | 'running'
  | 'awaiting_user'
  | 'done'
  | 'stopped'
  | 'failed';

export type AgentOutcome = 'success' | 'partial' | 'failed';

export interface AgentStepRecord {
  id: string;
  turn: number;
  tool: AgentToolName | string;
  label: string;
  status: 'running' | 'done' | 'failed' | 'waiting' | 'skipped';
  detail?: string;
  effect?: 'changed' | 'none';
  sensitive?: SensitiveCategory;
  at: number;
}

export type AgentPendingPrompt =
  | {
      kind: 'write-confirm';
      id: string;
      tabId: number;
      category: SensitiveCategory;
      action: string;
      target: string;
      site: string;
      destinationHost?: string;
      reason: string;
      canRemember: boolean;
    }
  | {
      kind: 'handover';
      id: string;
      tabId: number;
      reason: 'pay' | 'grant' | 'secret' | 'captcha' | 'takeover';
      target: string;
      site: string;
      message: string;
    }
  | {
      kind: 'ask-input';
      id: string;
      tabId: number;
      question: string;
    };

export type AgentPromptAnswer =
  | { kind: 'write-confirm'; id: string; decision: 'approve' | 'approve-site' | 'decline' }
  | { kind: 'handover'; id: string; decision: 'done' | 'cancel' }
  | { kind: 'ask-input'; id: string; decision: 'submit' | 'cancel'; text?: string };

export interface AgentChatItem {
  id: string;
  role: 'user' | 'assistant' | 'notice';
  text: string;
  outcome?: AgentOutcome;
  at: number;
}

export const MAX_AGENT_QUEUE = 20;

export interface AgentQueuedItem {
  id: string;
  text: string;
  at: number;
}

export function enqueueAgentMessage(
  queue: readonly AgentQueuedItem[],
  id: string,
  text: string,
  at: number,
): AgentQueuedItem[] | null {
  const cleaned = text.trim();
  if (!cleaned || queue.length >= MAX_AGENT_QUEUE) return null;
  return [...queue, { id, text: cleaned, at }];
}

export function removeQueuedMessage(
  queue: readonly AgentQueuedItem[],
  id: string,
): { next: AgentQueuedItem[]; removed: AgentQueuedItem | null } {
  const idx = queue.findIndex((item) => item.id === id);
  if (idx === -1) return { next: [...queue], removed: null };
  const removed = queue[idx]!;
  return {
    next: [...queue.slice(0, idx), ...queue.slice(idx + 1)],
    removed,
  };
}

export function shiftQueuedMessage(
  queue: readonly AgentQueuedItem[],
): { item: AgentQueuedItem | null; rest: AgentQueuedItem[] } {
  if (queue.length === 0) return { item: null, rest: [] };
  const [item, ...rest] = queue;
  return { item: item ?? null, rest };
}

export interface AgentRunSnapshot {
  runId: string;
  tabId: number;
  status: AgentRunStatus;
  mode: AgentMode;
  turn: number;
  maxTurns: number;
  providerLabel: string;
  provider?: ProviderId;
  model: string;
  usage?: Usage;
  activeUrl: string;
  activeTitle: string;
  scopedTabIds: number[];
  messages: AgentChatItem[];
  steps: AgentStepRecord[];
  pendingPrompt: AgentPendingPrompt | null;
  steeringQueue: string[];
  queuedMessages?: AgentQueuedItem[];
  error?: string;
  outcome?: AgentOutcome;
  checkpoint?: string;
  compactionCount: number;
  updatedAt: number;
}

export type AgentDomRequest =
  | {
      op: 'snapshot';
      mode?: 'all' | 'interactive';
      window?: 'viewport' | 'near' | 'page';
      maxChars?: number;
      asDiff?: boolean;
      epochPrefix: string;
    }
  | {
      op: 'find';
      role?: string;
      name?: string;
      text?: string;
      limit?: number;
      epochPrefix: string;
    }
  | {
      op: 'read';
      ref?: string;
      offset?: number;
      maxChars?: number;
    }
  | {
      op: 'inspect-target';
      ref: string;
      mode: 'activate' | 'enter';
      textInput?: boolean;
    }
  | {
      op: 'click';
      ref: string;
      expectedBasis?: string;
      useCdpFallback?: boolean;
      highlight?: boolean;
    }
  | {
      op: 'set';
      ref: string;
      value: string | boolean;
      useCdpFallback?: boolean;
      highlight?: boolean;
    }
  | {
      op: 'type';
      ref?: string;
      text: string;
      submit?: boolean;
      useCdpFallback?: boolean;
      highlight?: boolean;
    }
  | {
      op: 'press';
      ref?: string;
      key: string;
      expectedBasis?: string;
      highlight?: boolean;
    }
  | {
      op: 'hover';
      ref: string;
      highlight?: boolean;
    }
  | {
      op: 'scroll';
      ref?: string;
      direction?: 'up' | 'down' | 'top' | 'bottom';
      amount?: number;
    }
  | {
      op: 'wait-check';
      text?: string;
      goneText?: string;
      ref?: string;
    }
  | {
      op: 'ping';
    };

export interface AgentDomReply {
  ok: boolean;
  errorCode?:
    | 'REF_UNKNOWN'
    | 'NODE_DETACHED'
    | 'NOT_VISIBLE'
    | 'DISABLED'
    | 'NOT_EDITABLE'
    | 'OBSCURED'
    | 'TARGET_CHANGED'
    | 'SECRET_FIELD'
    | 'DIALOG_OPEN'
    | 'NAVIGATION_ERROR'
    | 'ACTION_FAILED';
  error?: string;
  dispatched?: boolean;
  effect?: 'changed' | 'none';
  navigated?: boolean;
  signals?: string[];
  /** Human-readable tool output (already masked for sensitive fields). */
  text?: string;
  /** Raw page-derived payload that must be nonce-wrapped before reaching the LLM. */
  pageContent?: string;
  notices?: string[];
  url?: string;
  title?: string;
  /** Target metadata returned by inspect-target. */
  inspection?: {
    ref: string;
    role: string;
    name: string;
    tag: string;
    isSecret: boolean;
    category: SensitiveCategory | null;
    reason: string;
    basis: string;
    destinationHost?: string;
  };
  /** Masked secrets discovered in fields for cross-result filtering. */
  discoveredSecrets?: string[];
  /** For wait-check: whether the condition is currently satisfied. */
  matched?: boolean;
}

export interface SelectOptionEntry {
  value: string;
  label: string;
  disabled?: boolean;
}

export function formatSelectOptionsHint(labels: readonly string[], maxShown = 5): string {
  const clean = labels.map((l) => l.trim()).filter(Boolean);
  if (clean.length === 0) return '';
  const shown = clean.slice(0, maxShown);
  const more = clean.length > maxShown ? ` | … ${clean.length - maxShown} more` : '';
  return `options: ${shown.join(' | ')}${more}`;
}

export function matchSelectOption(
  options: readonly SelectOptionEntry[],
  want: string,
): { ok: true; value: string; label: string } | { ok: false; error: string } {
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
  const target = norm(want);
  const enabled = options.filter((o) => !o.disabled);

  const exact =
    enabled.find((o) => norm(o.value) === target) ??
    enabled.find((o) => norm(o.label) === target);
  if (exact) return { ok: true, value: exact.value, label: exact.label };

  if (target) {
    const prefixes = enabled.filter((o) => norm(o.label).startsWith(target));
    if (prefixes.length === 1) {
      return { ok: true, value: prefixes[0]!.value, label: prefixes[0]!.label };
    }
    if (prefixes.length > 1) {
      const choices = prefixes
        .slice(0, 8)
        .map((o) => `"${o.label}"`)
        .join(', ');
      return { ok: false, error: `Several options start with "${want.trim()}": ${choices}` };
    }

    const substrings = enabled.filter((o) => norm(o.label).includes(target));
    if (substrings.length === 1) {
      return { ok: true, value: substrings[0]!.value, label: substrings[0]!.label };
    }
    if (substrings.length > 1) {
      const choices = substrings
        .slice(0, 8)
        .map((o) => `"${o.label}"`)
        .join(', ');
      return { ok: false, error: `Multiple options match "${want.trim()}": ${choices}` };
    }
  }

  const available = enabled
    .slice(0, 12)
    .map((o) => `"${o.label}"`)
    .join(', ');
  return {
    ok: false,
    error: available
      ? `Option "${want.trim()}" not found. Available: ${available}`
      : `Option "${want.trim()}" not found (no enabled options).`,
  };
}

export function truncateOutline8020(
  lines: readonly string[],
  budgetChars: number,
): { keptLines: string[]; cutCount: number } {
  if (lines.length === 0 || budgetChars <= 0) {
    return { keptLines: [], cutCount: lines.length };
  }
  const total = lines.reduce((sum, line) => sum + line.length + 1, 0);
  if (total <= budgetChars) {
    return { keptLines: [...lines], cutCount: 0 };
  }

  const headBudget = Math.max(80, Math.floor(budgetChars * 0.8));
  const tailBudget = Math.max(40, budgetChars - headBudget);

  let headEnd = 0;
  let headUsed = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const cost = lines[i]!.length + 1;
    if (headEnd > 0 && headUsed + cost > headBudget) break;
    headUsed += cost;
    headEnd += 1;
  }

  let tailStart = lines.length;
  let tailUsed = 0;
  for (let i = lines.length - 1; i >= headEnd; i -= 1) {
    const cost = lines[i]!.length + 1;
    if (tailUsed + cost > tailBudget) break;
    tailUsed += cost;
    tailStart = i;
  }

  const cutCount = tailStart - headEnd;
  if (cutCount <= 0) {
    return { keptLines: [...lines], cutCount: 0 };
  }
  const marker = `… ${cutCount} middle line${cutCount === 1 ? '' : 's'} cut (use scroll or find)`;
  return {
    keptLines: [...lines.slice(0, headEnd), marker, ...lines.slice(tailStart)],
    cutCount,
  };
}

const NET_ERROR_HINTS: readonly [RegExp, string][] = [
  [/ERR_NAME_NOT_RESOLVED/i, 'domain name could not be resolved (DNS failure)'],
  [/ERR_CONNECTION_REFUSED/i, 'server refused the connection (nothing listening on host/port)'],
  [/ERR_TIMED_OUT|ERR_CONNECTION_TIMED_OUT/i, 'connection timed out waiting for the server'],
  [/ERR_INTERNET_DISCONNECTED/i, 'browser appears offline'],
  [/ERR_CERT_|ERR_SSL_/i, 'TLS/SSL certificate validation failed'],
  [/ERR_TOO_MANY_REDIRECTS/i, 'too many redirects'],
  [/ERR_BLOCKED_BY_CLIENT/i, 'blocked by a browser extension or content blocker'],
  [/ERR_ABORTED/i, 'request was aborted before finishing'],
  [/ERR_EMPTY_RESPONSE/i, 'server closed the connection without sending data'],
];

/** Formats an actionable diagnosis for Chrome error pages and network load failures. */
export function describeNavigationFailure(
  url: string,
  title?: string,
  networkError?: string,
): string {
  const errCode = (networkError ?? '').trim();
  const cleanTitle = (title ?? '').replace(/\s+/g, ' ').trim().slice(0, 100);
  if (errCode) {
    const match = NET_ERROR_HINTS.find(([re]) => re.test(errCode));
    const hint = match ? ` — ${match[1]}` : '';
    const titlePart = cleanTitle ? ` (page: "${cleanTitle}")` : '';
    return `NAVIGATION_ERROR: Chrome failed to load the page (${errCode}${hint})${titlePart}.`;
  }
  if (url.startsWith('chrome-error:')) {
    const titlePart = cleanTitle ? ` (title: "${cleanTitle}")` : '';
    return `NAVIGATION_ERROR: Chrome displayed an error page instead of loading the site${titlePart} — likely DNS failure, refused connection, TLS error, offline state, or HTTP auth challenge.`;
  }
  return `NAVIGATION_ERROR: Failed to load ${url || 'page'}${cleanTitle ? ` ("${cleanTitle}")` : ''}.`;
}

/** Summarizes and truncates an `application/json` page response cleanly for snapshots. */
export function formatJsonSnapshotPreview(
  rawJson: string,
  maxChars: number,
): { preview: string; totalChars: number; truncated: boolean; summary: string } {
  const trimmed = rawJson.trim();
  const budget = Math.max(200, maxChars);
  let summary = '[json page · raw]';
  let pretty = trimmed;

  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (Array.isArray(parsed)) {
      const first = parsed[0];
      const itemKeys =
        first && typeof first === 'object' && !Array.isArray(first)
          ? Object.keys(first as Record<string, unknown>).slice(0, 6)
          : [];
      const keySuffix = itemKeys.length > 0 ? ` · item keys: ${itemKeys.join(', ')}` : '';
      summary = `[json page · array · ${parsed.length} item${parsed.length === 1 ? '' : 's'}${keySuffix}]`;
    } else if (parsed && typeof parsed === 'object') {
      const keys = Object.keys(parsed as Record<string, unknown>);
      const shown = keys.slice(0, 8).join(', ');
      const extra = keys.length > 8 ? `, … +${keys.length - 8} more` : '';
      summary = `[json page · object · ${keys.length} key${keys.length === 1 ? '' : 's'}: ${shown}${extra}]`;
    } else {
      summary = `[json page · ${typeof parsed}]`;
    }
    pretty = JSON.stringify(parsed, null, 2);
  } catch {
    // Keep raw trimmed text when the document is malformed/partial JSON.
  }

  const totalChars = pretty.length;
  if (totalChars <= budget) {
    return { preview: pretty, totalChars, truncated: false, summary };
  }
  const suffix = '\n… (truncated; call read() with offset for more)';
  const headLen = Math.max(80, budget - suffix.length);
  return {
    preview: `${pretty.slice(0, headLen)}${suffix}`,
    totalChars,
    truncated: true,
    summary,
  };
}

export function exportAgentRunMarkdown(snapshot: AgentRunSnapshot): string {
  const lines: string[] = [
    `# Tabwhisker Agent Session`,
    '',
    `- **Model:** ${snapshot.providerLabel} (\`${snapshot.model}\`)`,
    `- **Mode:** ${snapshot.mode}`,
    `- **Status:** ${snapshot.status}${snapshot.outcome ? ` (${snapshot.outcome})` : ''}`,
    `- **Turns:** ${snapshot.turn}`,
    ...(snapshot.usage
      ? [
          `- **Usage:** ${formatUsage(snapshot.usage, snapshot.provider ? findPrice(snapshot.provider, snapshot.model) : null)}`,
        ]
      : []),
    ...(snapshot.activeUrl ? [`- **Page:** ${snapshot.activeTitle || snapshot.activeUrl} (${snapshot.activeUrl})`] : []),
    '',
    '## Conversation',
    '',
  ];
  for (const msg of snapshot.messages) {
    if (msg.role === 'user') {
      lines.push(`### User`, '', msg.text, '');
    } else if (msg.role === 'assistant') {
      lines.push(`### Tabwhisker`, '', msg.text, '');
    } else {
      lines.push(`> *${msg.text}*`, '');
    }
  }
  if (snapshot.checkpoint?.trim()) {
    lines.push('## Saved Checkpoint', '', snapshot.checkpoint.trim(), '');
  }
  if (snapshot.steps.length > 0) {
    lines.push('## Action Ledger', '');
    for (const step of snapshot.steps) {
      const effect = step.effect ? ` · ${step.effect}` : '';
      const detail = step.detail ? ` — ${step.detail}` : '';
      lines.push(`- Turn ${step.turn} · \`${step.tool}\` ${step.label} [${step.status}${effect}]${detail}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}
