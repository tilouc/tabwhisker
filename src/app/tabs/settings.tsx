// the settings tab: provider selection, per-provider keys with pre-save
// verification, model id, reasoning effort, languages, and live accent picker.

import { useCallback, useEffect, useId, useRef, useState } from 'react';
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
import { findPrice } from '~/shared/pricing';
import { EFFORTS, PROVIDERS, type ProviderId } from '~/shared/types';

export function SettingsTab(): JSX.Element {
  const { settings, keys, update, setKey } = useSettings();
  const provider = settings.provider;
  const savedKey = keys[provider];

  const [draftKey, setDraftKey] = useState(savedKey);
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [revealed, setRevealed] = useState(false);
  const verifyAbort = useRef<AbortController | null>(null);

  const modelInputId = useId();
  const keyInputId = useId();
  const codeLangId = useId();
  const replyLangId = useId();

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

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field
          label="code language"
          htmlFor={codeLangId}
          hint="used when the question does not force one."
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

        <Field
          label="reply language"
          htmlFor={replyLangId}
          hint="auto mirrors the question's language."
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
        tabwhisker has no server. your key and your conversations stay in this browser and go only
        to the provider you chose.
      </p>
    </div>
  );
}
