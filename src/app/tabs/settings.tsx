// the settings tab: provider selection, per-provider keys with pre-save
// verification, model id, reasoning effort, autofill controls (borders opacity,
// Cursor-Tab acceptance, auto-screenshot, optional CDP), languages, and accent.

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  Button,
  Field,
  FieldGroup,
  INPUT_CLASSES,
  Note,
  Spinner,
} from '~/app/components/bits';
import { useSettings } from '~/app/state/settings';
import {
  hasKey,
  KEY_CONSOLES,
  looksLikeKey,
  maskKey,
  modelFor,
  MODEL_SUGGESTIONS,
  PROVIDER_LABELS,
  supportsEffort,
} from '~/llm/models';
import { CODE_LANGUAGES, REPLY_LANGUAGES } from '~/llm/prompts';
import { verifyKey } from '~/llm/stream';
import { ACCENT_PRESETS, normalizeHex } from '~/shared/accent';
import { AUTOFILL_MODES, type AutofillMode } from '~/shared/autofill';
import { findPrice } from '~/shared/pricing';
import type { RuntimeMessage } from '~/shared/protocol';
import {
  DEFAULT_SHORTCUTS,
  formatShortcutDisplay,
  SHORTCUT_META,
  shortcutFromKeyEvent,
  type ShortcutId,
  type ShortcutMeta,
} from '~/shared/shortcuts';
import { EFFORTS, PROVIDERS, type ProviderId } from '~/shared/types';

const AUTOFILL_MODE_HINTS: Record<AutofillMode, string> = {
  suggest: 'highlights target fields with borders; press tab on the page or click autofill.',
  auto: 'fills detected fields automatically after answering, with 1-click undo.',
  off: 'never reads page inputs or suggests autofill actions.',
};

export function SettingsTab(): JSX.Element {
  const { settings, keys, update, setKey } = useSettings();
  const provider = settings.provider;
  const savedKey = keys[provider];

  const [draftKey, setDraftKey] = useState(savedKey);
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [cdpNotice, setCdpNotice] = useState<{ ok: boolean; message: string } | null>(null);
  const [recordingId, setRecordingId] = useState<ShortcutId | null>(null);
  const [shortcutNotice, setShortcutNotice] = useState<string | null>(null);
  const [revealed, setRevealed] = useState(false);
  const verifyAbort = useRef<AbortController | null>(null);

  const modelInputId = useId();
  const keyInputId = useId();
  const overlayOpacityId = useId();
  const profileId = useId();
  const codeLangId = useId();
  const replyLangId = useId();

  const cdpSupportedInBuild = Boolean(
    chrome.runtime?.getManifest?.().permissions?.includes('debugger'),
  );

  // sync draft when switching providers or when storage hydrates/changes.
  useEffect(() => {
    verifyAbort.current?.abort();
    verifyAbort.current = null;
    setChecking(false);
    setResult(null);
    setRevealed(false);
    setDraftKey(savedKey);
  }, [provider, savedKey]);

  useEffect(
    () => () => {
      verifyAbort.current?.abort();
    },
    [],
  );

  const model = modelFor(settings.models, provider);
  const trimmedDraft = draftKey.trim();
  const dirty = trimmedDraft !== savedKey;
  const priced = findPrice(provider, model) !== null;
  const keyLooksWrong = trimmedDraft.length > 0 && !looksLikeKey(provider, trimmedDraft);
  const overlayPct = Math.round(settings.autofillOverlayOpacity * 100);

  const pickProvider = useCallback(
    (next: ProviderId) => {
      if (next === provider) return;
      update({ provider: next });
    },
    [provider, update],
  );

  const setModel = useCallback(
    (value: string) => {
      setResult(null);
      update({ models: { ...settings.models, [provider]: value } });
    },
    [provider, settings.models, update],
  );

  const verifyAndSave = useCallback(() => {
    verifyAbort.current?.abort();
    const controller = new AbortController();
    verifyAbort.current = controller;

    setChecking(true);
    setResult(null);

    const targetProvider = provider;
    const candidate = trimmedDraft;

    void verifyKey(targetProvider, model, candidate, controller.signal)
      .then((outcome) => {
        if (controller.signal.aborted) return;
        if (outcome.ok) {
          setKey(targetProvider, candidate);
          setResult({ ok: true, message: `${outcome.message} saved.` });
        } else {
          setResult(outcome);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setChecking(false);
          if (verifyAbort.current === controller) verifyAbort.current = null;
        }
      });
  }, [provider, model, trimmedDraft, setKey]);

  const saveWithoutVerify = useCallback(() => {
    setKey(provider, trimmedDraft);
    setResult({ ok: true, message: trimmedDraft ? 'key saved without verification.' : 'key removed.' });
  }, [provider, trimmedDraft, setKey]);

  const toggleTrustedCdp = useCallback(
    (enable: boolean) => {
      update({ trustedInputCdp: enable });
      setCdpNotice(
        enable
          ? {
              ok: true,
              message: 'enabled — debugger attaches briefly only when standard dom input fails.',
            }
          : null,
      );
    },
    [update],
  );

  const handleShortcutKeyDown = useCallback(
    (meta: ShortcutMeta, event: ReactKeyboardEvent<HTMLButtonElement>) => {
      if (recordingId !== meta.id) return;
      event.preventDefault();
      event.stopPropagation();

      if (
        event.key === 'Escape' &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey &&
        !event.metaKey &&
        meta.id !== 'dismissSuggestion'
      ) {
        setRecordingId(null);
        setShortcutNotice(null);
        return;
      }

      if (
        (event.key === 'Backspace' || event.key === 'Delete') &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey &&
        !event.metaKey
      ) {
        update({ shortcuts: { ...settings.shortcuts, [meta.id]: '' } });
        setRecordingId(null);
        setShortcutNotice(`${meta.label} unbound.`);
        return;
      }

      const combo = shortcutFromKeyEvent(event);
      if (!combo) return;

      if (!meta.allowBareKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
        setShortcutNotice('include ctrl, alt, or cmd so normal typing is not intercepted.');
        return;
      }

      update({ shortcuts: { ...settings.shortcuts, [meta.id]: combo } });
      setRecordingId(null);
      setShortcutNotice(null);
    },
    [recordingId, settings.shortcuts, update],
  );

  const openChromeShortcuts = useCallback(() => {
    chrome.runtime
      .sendMessage({ type: 'open-chrome-shortcuts' } satisfies RuntimeMessage)
      .catch(() => {});
  }, []);

  const segClasses = (active: boolean) =>
    `cursor-pointer rounded-lg border px-2.5 py-1 text-[11px] transition-all duration-150 ease-out active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-soft ${
      active
        ? 'border-accent bg-accent-soft font-medium text-foreground'
        : 'border-border bg-elevated text-muted hover:border-border-strong hover:bg-elevated-hover hover:text-foreground'
    }`;

  return (
    <div data-settings className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto overscroll-contain p-3">
      <FieldGroup label="provider">
        <div className="flex flex-wrap gap-1.5">
          {PROVIDERS.map((id) => {
            const active = id === provider;
            const configured = hasKey(keys, id);
            return (
              <button
                key={id}
                type="button"
                data-provider={id}
                aria-pressed={active}
                className={`inline-flex items-center gap-1.5 ${segClasses(active)}`}
                onClick={() => pickProvider(id)}
              >
                <span>{PROVIDER_LABELS[id]}</span>
                {configured ? (
                  <>
                    <span className="h-1.5 w-1.5 rounded-full bg-success" aria-hidden="true" />
                    <span className="sr-only">key saved</span>
                  </>
                ) : null}
              </button>
            );
          })}
        </div>
      </FieldGroup>

      <Field
        label="model"
        htmlFor={modelInputId}
        hint={
          priced
            ? 'any id your key can reach works — the list is only a shortcut.'
            : 'unknown id: it will still run, but no cost will be shown.'
        }
      >
        <input
          id={modelInputId}
          data-model-input
          className={`${INPUT_CLASSES} font-mono`}
          list={`models-${provider}`}
          value={settings.models[provider]}
          onChange={(event) => setModel(event.target.value)}
          spellCheck={false}
          autoComplete="off"
        />
        <datalist id={`models-${provider}`}>
          {MODEL_SUGGESTIONS[provider].map((id) => (
            <option key={id} value={id} />
          ))}
        </datalist>
      </Field>

      <Field
        label={`api key — ${PROVIDER_LABELS[provider]}`}
        htmlFor={keyInputId}
        hint="kept in this browser, sent only to the provider you picked. each provider keeps its own."
      >
        <div className="flex items-center gap-1.5">
          <input
            id={keyInputId}
            className={`${INPUT_CLASSES} font-mono`}
            type={revealed ? 'text' : 'password'}
            value={draftKey}
            onChange={(event) => {
              setResult(null);
              setDraftKey(event.target.value);
            }}
            placeholder={savedKey ? maskKey(savedKey) : 'paste your key'}
            spellCheck={false}
            autoComplete="off"
          />
          <Button
            tone="quiet"
            onClick={() => setRevealed((current) => !current)}
            aria-pressed={revealed}
          >
            {revealed ? 'hide' : 'show'}
          </Button>
        </div>
      </Field>

      {keyLooksWrong ? (
        <Note tone="bad">
          that does not look like a {PROVIDER_LABELS[provider]} key — verify it before saving.
        </Note>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Button tone="accent" onClick={verifyAndSave} disabled={checking || !trimmedDraft}>
          {checking ? <Spinner /> : null}
          <span>{dirty ? 'verify & save' : 'verify key'}</span>
        </Button>

        {dirty && trimmedDraft ? (
          <Button tone="quiet" size="sm" onClick={saveWithoutVerify} disabled={checking}>
            save anyway
          </Button>
        ) : null}

        {savedKey && !dirty ? (
          <Button
            tone="quiet"
            size="sm"
            onClick={() => {
              setKey(provider, '');
              setDraftKey('');
              setResult({ ok: true, message: 'key removed.' });
            }}
          >
            remove
          </Button>
        ) : null}

        <a
          className="ml-auto text-[12px] text-accent underline-offset-2 transition-colors duration-150 hover:text-accent-hover hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          href={KEY_CONSOLES[provider]}
          target="_blank"
          rel="noreferrer"
        >
          get a key ↗
        </a>
      </div>

      {result ? <Note tone={result.ok ? 'good' : 'bad'}>{result.message}</Note> : null}

      {supportsEffort(provider) ? (
        <FieldGroup label="reasoning effort" hint="how hard the model thinks before answering.">
          <div className="flex flex-wrap gap-1.5">
            {EFFORTS.map((effort) => {
              const active = effort === settings.effort;
              return (
                <button
                  key={effort}
                  type="button"
                  aria-pressed={active}
                  className={segClasses(active)}
                  onClick={() => update({ effort })}
                >
                  {effort}
                </button>
              );
            })}
          </div>
        </FieldGroup>
      ) : null}

      <div className="flex flex-col gap-3 rounded-lg border border-border/70 bg-elevated/40 p-2.5">
        <FieldGroup label="autofill mode" hint={AUTOFILL_MODE_HINTS[settings.autofillMode]}>
          <div className="flex flex-wrap gap-1.5">
            {AUTOFILL_MODES.map((modeOption) => {
              const active = modeOption === settings.autofillMode;
              return (
                <button
                  key={modeOption}
                  type="button"
                  data-autofill-mode={modeOption}
                  aria-pressed={active}
                  className={segClasses(active)}
                  onClick={() => update({ autofillMode: modeOption })}
                >
                  {modeOption}
                </button>
              );
            })}
          </div>
        </FieldGroup>

        <Field
          label="suggestion borders opacity"
          htmlFor={overlayOpacityId}
          hint="0% makes borders completely transparent while keeping tab acceptance active."
        >
          <div className="flex items-center gap-2">
            <input
              id={overlayOpacityId}
              data-autofill-opacity
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={settings.autofillOverlayOpacity}
              onChange={(event) => update({ autofillOverlayOpacity: Number(event.target.value) })}
              aria-valuetext={overlayPct === 0 ? '0% transparent' : `${overlayPct}%`}
              className="flex-1 cursor-pointer accent-accent"
            />
            <span className="min-w-[82px] text-right font-mono text-[11px] tabular-nums text-muted">
              {overlayPct === 0 ? '0% (transparent)' : `${overlayPct}%`}
            </span>
          </div>
        </Field>

        <label className="flex cursor-pointer items-start gap-2 text-[12px] text-foreground">
          <input
            type="checkbox"
            data-autofill-tab
            className="mt-0.5 cursor-pointer accent-accent"
            checked={settings.autofillTabToAccept}
            onChange={(event) => update({ autofillTabToAccept: event.target.checked })}
          />
          <span className="flex flex-col">
            <span>accept suggestions with tab</span>
            <span className="text-[11px] text-subtle">
              press tab on the page to fill field by field, esc to dismiss.
            </span>
          </span>
        </label>

        <label className="flex cursor-pointer items-start gap-2 text-[12px] text-foreground">
          <input
            type="checkbox"
            data-auto-capture
            className="mt-0.5 cursor-pointer accent-accent"
            checked={settings.autoCapture}
            onChange={(event) => update({ autoCapture: event.target.checked })}
          />
          <span className="flex flex-col">
            <span>auto-screenshot on solve &amp; autofill</span>
            <span className="text-[11px] text-subtle">
              captures the active tab automatically when no screenshots are queued.
            </span>
          </span>
        </label>

        <label className="flex cursor-pointer items-start gap-2 text-[12px] text-foreground">
          <input
            type="checkbox"
            data-autofill-fast
            className="mt-0.5 cursor-pointer accent-accent"
            checked={settings.autofillFastMode}
            onChange={(event) => update({ autofillFastMode: event.target.checked })}
          />
          <span className="flex flex-col">
            <span>fast autofill (dom + text first)</span>
            <span className="text-[11px] text-subtle">
              skips the heavy screenshot and lowers thinking effort when page fields and text are
              already readable.
            </span>
          </span>
        </label>

        <Field
          label="autofill profile / memory"
          htmlFor={profileId}
          hint="kept locally; used for your real details and tone instead of placeholders. never put passwords or card numbers here."
        >
          <textarea
            id={profileId}
            data-autofill-profile
            className={`${INPUT_CLASSES} resize-y leading-snug`}
            rows={2}
            maxLength={2000}
            value={settings.autofillProfile}
            onChange={(event) => update({ autofillProfile: event.target.value })}
            placeholder="optional: name, email, role, bio, preferred writing tone…"
          />
        </Field>

        {cdpSupportedInBuild ? (
          <label className="flex cursor-pointer items-start gap-2 text-[12px] text-foreground">
            <input
              type="checkbox"
              data-trusted-cdp
              className="mt-0.5 cursor-pointer accent-accent"
              checked={settings.trustedInputCdp}
              onChange={(event) => toggleTrustedCdp(event.target.checked)}
            />
            <span className="flex flex-col">
              <span>trusted input engine (cdp)</span>
              <span className="text-[11px] text-subtle">
                optional fallback for protected editors (monaco, google docs) using chrome debugger.
              </span>
            </span>
          </label>
        ) : null}

        {cdpNotice ? <Note tone={cdpNotice.ok ? 'good' : 'bad'}>{cdpNotice.message}</Note> : null}
      </div>

      <div
        data-shortcuts-section
        className="flex flex-col gap-2.5 rounded-lg border border-border/70 bg-elevated/40 p-2.5"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium tracking-wide text-muted">
            commands &amp; shortcuts
          </span>
          <div className="flex items-center gap-1.5">
            <Button
              tone="quiet"
              size="sm"
              data-action="reset-shortcuts"
              onClick={() => {
                setRecordingId(null);
                setShortcutNotice(null);
                update({ shortcuts: { ...DEFAULT_SHORTCUTS } });
              }}
            >
              reset
            </Button>
            <Button
              tone="quiet"
              size="sm"
              data-action="chrome-shortcuts"
              onClick={openChromeShortcuts}
              title="open chrome://extensions/shortcuts"
            >
              chrome ↗
            </Button>
          </div>
        </div>

        <p className="m-0 text-[11px] leading-snug text-subtle">
          click any command and press your new key combo (backspace to clear). direct autofill
          works on any page without opening this window.
        </p>

        <div className="flex flex-col gap-1.5">
          {SHORTCUT_META.map((meta) => {
            const isRecording = recordingId === meta.id;
            const currentValue = settings.shortcuts[meta.id];
            return (
              <div
                key={meta.id}
                className="flex items-center justify-between gap-2 rounded-md border border-border/50 bg-canvas/60 px-2 py-1.5"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[11.5px] font-medium text-foreground">
                    {meta.label}
                  </div>
                  <div className="truncate text-[10.5px] text-subtle">{meta.hint}</div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    data-shortcut={meta.id}
                    aria-pressed={isRecording}
                    onClick={() => {
                      setShortcutNotice(null);
                      setRecordingId(isRecording ? null : meta.id);
                    }}
                    onBlur={() => {
                      if (isRecording) setRecordingId(null);
                    }}
                    onKeyDown={(event) => handleShortcutKeyDown(meta, event)}
                    className={`min-w-[88px] cursor-pointer rounded-md border px-2 py-1 text-center font-mono text-[10.5px] transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                      isRecording
                        ? 'border-accent bg-accent-soft font-semibold text-foreground'
                        : currentValue
                          ? 'border-border bg-elevated text-foreground hover:border-border-strong'
                          : 'border-border/60 bg-elevated/50 text-subtle hover:border-border-strong'
                    }`}
                  >
                    {isRecording ? 'press keys…' : formatShortcutDisplay(currentValue)}
                  </button>
                  {currentValue ? (
                    <button
                      type="button"
                      aria-label={`clear ${meta.label} shortcut`}
                      title="clear shortcut"
                      onClick={() => {
                        setRecordingId(null);
                        setShortcutNotice(null);
                        update({ shortcuts: { ...settings.shortcuts, [meta.id]: '' } });
                      }}
                      className="flex h-6 w-5 cursor-pointer items-center justify-center rounded border-0 bg-transparent text-[13px] text-subtle hover:text-foreground"
                    >
                      ×
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>

        {shortcutNotice ? <Note tone="info">{shortcutNotice}</Note> : null}
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field
          label="reply language"
          htmlFor={replyLangId}
          hint="auto mirrors the page's language."
        >
          <select
            id={replyLangId}
            className={INPUT_CLASSES}
            value={settings.replyLanguage}
            onChange={(event) => update({ replyLanguage: event.target.value })}
          >
            {REPLY_LANGUAGES.map((language) => (
              <option key={language} value={language}>
                {language}
              </option>
            ))}
          </select>
        </Field>

        <Field
          label="code language (when writing code)"
          htmlFor={codeLangId}
          hint="optional — only used when a task involves code."
        >
          <input
            id={codeLangId}
            className={INPUT_CLASSES}
            list="code-languages"
            value={settings.codeLanguage}
            onChange={(event) => update({ codeLanguage: event.target.value })}
            spellCheck={false}
          />
          <datalist id="code-languages">
            {CODE_LANGUAGES.map((language) => (
              <option key={language} value={language} />
            ))}
          </datalist>
        </Field>
      </div>

      <FieldGroup label="accent colour">
        <div className="flex flex-wrap items-center gap-2">
          {ACCENT_PRESETS.map((preset) => {
            const active = normalizeHex(settings.accent) === preset.hex;
            return (
              <button
                key={preset.hex}
                type="button"
                data-swatch={preset.name}
                aria-pressed={active}
                className={`h-6 w-6 cursor-pointer rounded-full border-2 p-0 transition-transform duration-150 ease-out hover:scale-110 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface ${
                  active
                    ? 'border-foreground ring-2 ring-surface ring-inset'
                    : 'border-transparent'
                }`}
                style={{ background: preset.hex }}
                onClick={() => update({ accent: preset.hex })}
                aria-label={preset.name}
                title={preset.name}
              />
            );
          })}
          <input
            className="h-6 w-8 cursor-pointer rounded-md border border-border bg-elevated p-0.5 transition-colors duration-150 hover:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            type="color"
            value={normalizeHex(settings.accent) ?? '#dd2f7f'}
            onChange={(event) => update({ accent: event.target.value })}
            aria-label="custom accent colour"
            title="custom accent colour"
          />
        </div>
      </FieldGroup>

      <p className="mt-1 mb-0 border-t border-border/60 pt-2.5 text-[11px] leading-relaxed text-subtle">
        tabwhisker has no server. your key, conversations, and autofill actions stay in this
        browser and go only to the provider you chose. passwords and payment fields are never read
        or filled.
      </p>
    </div>
  );
}
