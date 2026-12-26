// single-column settings: provider select + connected dot, inline key verify,
// sliding segmented controls, shortcuts table, and general appearance.

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Button, INPUT_CLASSES, Note, Spinner } from '~/app/components/bits';
import { useSettings } from '~/app/state/settings';
import {
  CUSTOM_ENDPOINT_PRESETS,
  hasKey,
  isLocalBaseUrl,
  KEY_CONSOLES,
  looksLikeKey,
  maskKey,
  modelFor,
  MODEL_SUGGESTIONS,
  normalizeBaseUrl,
  PROVIDER_LABELS,
  supportsEffort,
} from '~/llm/models';
import { t, type I18nKey } from '~/shared/i18n';
import { EFFORTS, PROVIDERS, type Effort, type ProviderId } from '~/shared/types';
import { AgentSettingsSection } from './settings/agent-section';
import { AutofillSettingsSection } from './settings/autofill-section';
import { GeneralSettingsSection } from './settings/general-section';
import { SettingsRow, SettingsSection } from './settings/layout';
import { ShortcutsSettingsSection } from './settings/shortcuts-section';

export function SettingsTab({
  opacity,
  onChangeOpacity,
}: {
  opacity: number;
  onChangeOpacity(value: number): void;
}): JSX.Element {
  const { settings, keys, update, setKey } = useSettings();
  const lang = settings.uiLanguage;
  const provider = settings.provider;
  const savedKey = keys[provider];

  const [draftKey, setDraftKey] = useState(savedKey);
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<number | null>(null);
  const [draftCustomUrl, setDraftCustomUrl] = useState(settings.customBaseUrl);
  const verifyAbort = useRef<AbortController | null>(null);

  const providerSelectId = useId();
  const modelInputId = useId();
  const customUrlInputId = useId();
  const keyInputId = useId();
  const effortSelectId = useId();

  useEffect(() => {
    verifyAbort.current?.abort();
    verifyAbort.current = null;
    setChecking(false);
    setResult(null);
    setRevealed(false);
    setDownloadProgress(null);
    setDraftKey(savedKey);
  }, [provider, savedKey]);

  useEffect(() => {
    setDraftCustomUrl(settings.customBaseUrl);
  }, [settings.customBaseUrl]);

  useEffect(
    () => () => {
      verifyAbort.current?.abort();
    },
    [],
  );

  const model = modelFor(settings.models, provider);
  const isCustom = provider === 'custom';
  const isChromeAi = provider === 'chrome-ai';
  const customUrlValid = !isCustom || Boolean(normalizeBaseUrl(draftCustomUrl));
  const keyOptional = isChromeAi || (isCustom && isLocalBaseUrl(draftCustomUrl));
  const connected = hasKey(keys, provider, isCustom ? settings.customBaseUrl : undefined);
  const trimmedDraft = draftKey.trim();
  const dirty = trimmedDraft !== savedKey;
  const keyLooksWrong = !isChromeAi && trimmedDraft.length > 0 && !looksLikeKey(provider, trimmedDraft);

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
    setDownloadProgress(null);

    const targetProvider = provider;
    const candidate = trimmedDraft;
    const targetBaseUrl = targetProvider === 'custom' ? draftCustomUrl : undefined;

    void import('~/llm/stream')
      .then(({ verifyKey }) =>
        verifyKey(
          targetProvider,
          model,
          candidate,
          controller.signal,
          targetBaseUrl,
          targetProvider === 'chrome-ai'
            ? (progress) => {
                if (!controller.signal.aborted) setDownloadProgress(progress.percent);
              }
            : undefined,
        ),
      )
      .then((outcome) => {
        if (controller.signal.aborted) return;
        if (outcome.ok) {
          if (targetProvider === 'custom') {
            const normalized = normalizeBaseUrl(draftCustomUrl);
            if (normalized) update({ customBaseUrl: normalized });
          }
          setKey(targetProvider, candidate);
          setResult({
            ok: true,
            message: candidate
              ? t(lang, 'settings.verifiedAndSaved', { message: outcome.message })
              : outcome.message,
          });
        } else {
          setResult(outcome);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setChecking(false);
          setDownloadProgress(null);
          if (verifyAbort.current === controller) verifyAbort.current = null;
        }
      });
  }, [provider, model, trimmedDraft, draftCustomUrl, lang, setKey, update]);

  const saveWithoutVerify = useCallback(() => {
    setKey(provider, trimmedDraft);
    setResult({
      ok: true,
      message: t(lang, trimmedDraft ? 'settings.keySavedNoVerify' : 'settings.keyRemoved'),
    });
  }, [lang, provider, trimmedDraft, setKey]);

  return (
    <div
      data-settings
      className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain bg-surface p-3"
    >
      <SettingsSection id="ai" title={t(lang, 'settings.nav.ai')}>
        <SettingsRow
          label={t(lang, 'settings.provider')}
          htmlFor={providerSelectId}
          control={
            <div className="flex items-center gap-2">
              {connected ? (
                <span className="inline-flex items-center gap-1" title={t(lang, 'settings.keySavedSr')}>
                  <span className="h-2 w-2 rounded-full bg-success" aria-hidden="true" />
                  <span className="sr-only">{t(lang, 'settings.keySavedSr')}</span>
                </span>
              ) : null}
              <select
                id={providerSelectId}
                data-provider-select
                className={`${INPUT_CLASSES} w-auto max-w-[200px]`}
                value={provider}
                onChange={(event) => pickProvider(event.target.value as ProviderId)}
              >
                {PROVIDERS.map((id) => (
                  <option key={id} value={id}>
                    {PROVIDER_LABELS[id]}
                  </option>
                ))}
              </select>
            </div>
          }
        />

        {isCustom ? (
          <SettingsRow
            label={t(lang, 'settings.endpointLabel')}
            htmlFor={customUrlInputId}
            description={
              !customUrlValid
                ? t(lang, 'settings.endpointHttpsHint')
                : isLocalBaseUrl(draftCustomUrl)
                  ? t(lang, 'settings.endpointLocalHint')
                  : t(lang, 'settings.endpointRemoteHint')
            }
          >
            <input
              id={customUrlInputId}
              data-custom-base-url
              className={`${INPUT_CLASSES} font-mono`}
              value={draftCustomUrl}
              onChange={(event) => {
                const raw = event.target.value;
                setResult(null);
                setDraftCustomUrl(raw);
                const normalized = normalizeBaseUrl(raw);
                if (normalized) update({ customBaseUrl: normalized });
              }}
              placeholder="http://localhost:11434/v1"
              spellCheck={false}
              autoComplete="off"
            />
            <div className="flex flex-wrap gap-1">
              {CUSTOM_ENDPOINT_PRESETS.map((preset) => {
                const activePreset =
                  normalizeBaseUrl(draftCustomUrl) === normalizeBaseUrl(preset.baseUrl);
                return (
                  <button
                    key={preset.id}
                    type="button"
                    data-custom-preset={preset.id}
                    aria-pressed={activePreset}
                    className={`cursor-pointer rounded-sm border px-2 py-0.5 text-2xs transition-colors duration-[120ms] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface ${
                      activePreset
                        ? 'border-border-strong bg-canvas font-medium text-foreground'
                        : 'border-border bg-surface text-muted hover:border-border-strong hover:text-foreground'
                    }`}
                    onClick={() => {
                      setResult(null);
                      setDraftCustomUrl(preset.baseUrl);
                      update({
                        customBaseUrl: preset.baseUrl,
                        models: { ...settings.models, custom: preset.defaultModel },
                      });
                    }}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </SettingsRow>
        ) : null}

        <SettingsRow
          label={t(lang, 'settings.model')}
          htmlFor={modelInputId}
          description={
            isChromeAi
              ? t(lang, 'settings.modelChromeHint')
              : isCustom
                ? t(lang, 'settings.modelCustomHint')
                : t(lang, 'settings.modelPricedHint')
          }
          control={
            <div className="w-[180px] max-w-full">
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
            </div>
          }
        />

        {!isChromeAi ? (
          <SettingsRow
            label={
              keyOptional
                ? t(lang, 'settings.apiKeyOptional', { provider: PROVIDER_LABELS[provider] })
                : t(lang, 'settings.apiKey', { provider: PROVIDER_LABELS[provider] })
            }
            htmlFor={keyInputId}
            description={keyOptional ? t(lang, 'settings.apiKeyLocalHint') : t(lang, 'settings.apiKeyHint')}
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <input
                id={keyInputId}
                data-api-key-input
                className={`${INPUT_CLASSES} min-w-[120px] flex-1 font-mono`}
                type={revealed ? 'text' : 'password'}
                value={draftKey}
                onChange={(event) => {
                  setResult(null);
                  setDraftKey(event.target.value);
                }}
                placeholder={
                  savedKey
                    ? maskKey(savedKey)
                    : keyOptional
                      ? t(lang, 'settings.optionalLocalhost')
                      : t(lang, 'settings.pasteKey')
                }
                spellCheck={false}
                autoComplete="off"
              />
              <Button
                tone="quiet"
                size="sm"
                onClick={() => setRevealed((current) => !current)}
                aria-pressed={revealed}
              >
                {t(lang, revealed ? 'settings.hide' : 'settings.show')}
              </Button>
              <Button
                tone="accent"
                size="md"
                data-verify-key
                onClick={verifyAndSave}
                disabled={checking || !customUrlValid || (!keyOptional && !trimmedDraft)}
              >
                {checking ? <Spinner /> : null}
                <span>
                  {keyOptional && !trimmedDraft
                    ? t(lang, 'settings.verifyEndpoint')
                    : dirty
                      ? t(lang, 'settings.verifySave')
                      : t(lang, 'settings.verifyKey')}
                </span>
              </Button>
            </div>

            {keyLooksWrong ? (
              <Note tone="bad">
                {t(lang, 'settings.keyLooksWrong', { provider: PROVIDER_LABELS[provider] })}
              </Note>
            ) : null}

            <div className="flex flex-wrap items-center gap-2">
              {dirty && trimmedDraft ? (
                <Button tone="quiet" size="sm" onClick={saveWithoutVerify} disabled={checking}>
                  {t(lang, 'settings.saveAnyway')}
                </Button>
              ) : null}

              {savedKey && !dirty ? (
                <Button
                  tone="quiet"
                  size="sm"
                  onClick={() => {
                    setKey(provider, '');
                    setDraftKey('');
                    setResult({ ok: true, message: t(lang, 'settings.keyRemoved') });
                  }}
                >
                  {t(lang, 'settings.remove')}
                </Button>
              ) : null}

              <a
                className="ml-auto text-xs text-accent underline-offset-2 transition-colors duration-150 hover:text-accent-hover hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
                href={KEY_CONSOLES[provider]}
                target="_blank"
                rel="noreferrer"
              >
                {t(lang, 'settings.getKey')}
              </a>
            </div>

            {result ? <Note tone={result.ok ? 'good' : 'bad'}>{result.message}</Note> : null}
          </SettingsRow>
        ) : (
          <SettingsRow
            control={
              <div className="flex w-full flex-wrap items-center gap-2">
                <Button tone="accent" size="md" data-verify-key onClick={verifyAndSave} disabled={checking}>
                  {checking ? <Spinner /> : null}
                  <span>{t(lang, 'settings.checkAvailability')}</span>
                </Button>
                <a
                  className="ml-auto text-xs text-accent underline-offset-2 transition-colors duration-150 hover:text-accent-hover hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
                  href={KEY_CONSOLES[provider]}
                  target="_blank"
                  rel="noreferrer"
                >
                  {t(lang, 'settings.chromeAiGuide')}
                </a>
              </div>
            }
          >
            {checking && downloadProgress !== null ? (
              <div className="flex flex-col gap-1" data-chrome-ai-progress>
                <div className="h-1 w-full overflow-hidden rounded-sm bg-elevated">
                  <div
                    className="h-full w-full origin-left bg-accent transition-transform duration-150 motion-reduce:transition-none"
                    style={{
                      transform: `scaleX(${Math.max(0.02, Math.min(1, downloadProgress / 100))})`,
                    }}
                  />
                </div>
                <span className="font-mono text-2xs tabular-nums text-muted">
                  {t(lang, 'settings.chromeAiDownloading', { pct: downloadProgress })}
                </span>
              </div>
            ) : null}
            {result ? <Note tone={result.ok ? 'good' : 'bad'}>{result.message}</Note> : null}
          </SettingsRow>
        )}

        {supportsEffort(provider) ? (
          <SettingsRow
            dataAttr={{ 'data-effort-row': 'true' }}
            label={t(lang, 'settings.effort')}
            description={t(lang, 'settings.effortHint')}
            htmlFor={effortSelectId}
            control={
              <select
                id={effortSelectId}
                data-effort-select
                className={`${INPUT_CLASSES} w-auto`}
                value={settings.effort}
                onChange={(event) => update({ effort: event.target.value as Effort })}
              >
                {EFFORTS.map((effort) => (
                  <option key={effort} value={effort}>
                    {t(lang, `settings.effort.${effort}` as I18nKey)}
                  </option>
                ))}
              </select>
            }
          />
        ) : null}
      </SettingsSection>

      <AgentSettingsSection settings={settings} lang={lang} update={update} />

      <AutofillSettingsSection settings={settings} lang={lang} update={update} />

      <ShortcutsSettingsSection settings={settings} lang={lang} update={update} />

      <GeneralSettingsSection
        settings={settings}
        lang={lang}
        update={update}
        opacity={opacity}
        onChangeOpacity={onChangeOpacity}
      />
    </div>
  );
}
