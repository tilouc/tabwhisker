// single-column settings matching fenetre.html:
// the cat, ai (if you want it), look, shortcuts, your data.

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useSettings } from '~/app/state/settings';
import {
  CUSTOM_ENDPOINT_PRESETS,
  isLocalBaseUrl,
  KEY_CONSOLES,
  looksLikeKey,
  maskKey,
  modelFor,
  MODEL_SUGGESTIONS,
  normalizeBaseUrl,
  PROVIDER_LABELS,
  providerReadiness,
} from '~/llm/models';
import { t } from '~/shared/i18n';
import { MAX_PROFILE_CHARS } from '~/shared/settings';
import { PROVIDERS, type ProviderId } from '~/shared/types';
import { CatSettingsSection } from './settings/cat-section';
import { DataSettingsSection } from './settings/data-section';
import { LookSettingsSection } from './settings/look-section';
import { ShortcutsSettingsSection } from './settings/shortcuts-section';

export function SettingsTab(): JSX.Element {
  const {
    settings,
    keys,
    chromeAiStatus,
    chromeAiChecking,
    chromeAiProgress,
    startChromeAiCheck,
    update,
    setTheme,
    setKey,
  } = useSettings();
  const lang = settings.uiLanguage;
  const provider = settings.provider;
  const savedKey = keys[provider];

  const [draftKey, setDraftKey] = useState(savedKey);
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [draftCustomUrl, setDraftCustomUrl] = useState(settings.customBaseUrl);
  const verifyAbort = useRef<AbortController | null>(null);

  const providerSelectId = useId();
  const modelInputId = useId();
  const customUrlInputId = useId();
  const keyInputId = useId();
  const aiNotesId = useId();

  useEffect(() => {
    verifyAbort.current?.abort();
    verifyAbort.current = null;
    setChecking(false);
    setResult(null);
    setRevealed(false);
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
  const connected = providerReadiness(
    keys,
    provider,
    isCustom ? settings.customBaseUrl : undefined,
    chromeAiStatus,
  ).showConnectedDot;
  const effectiveChecking = isChromeAi ? chromeAiChecking : checking;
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
    if (provider === 'chrome-ai') {
      setResult(null);
      void startChromeAiCheck().then((outcome) => {
        if (outcome.error) {
          setResult({ ok: false, message: outcome.error });
        } else if (outcome.status === 'available') {
          setResult({
            ok: true,
            message: t(lang, 'settings.chromeAiReady'),
          });
        } else {
          setResult({
            ok: false,
            message:
              outcome.status === 'downloadable' || outcome.status === 'downloading'
                ? t(lang, 'header.chromeAiDownload')
                : t(lang, 'header.chromeAiUnavailable'),
          });
        }
      });
      return;
    }

    verifyAbort.current?.abort();
    const controller = new AbortController();
    verifyAbort.current = controller;

    setChecking(true);
    setResult(null);

    const targetProvider = provider;
    const candidate = trimmedDraft;
    const targetBaseUrl = targetProvider === 'custom' ? draftCustomUrl : undefined;

    void import('~/llm/stream')
      .then(({ verifyKey }) =>
        verifyKey(targetProvider, model, candidate, controller.signal, targetBaseUrl),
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
          if (verifyAbort.current === controller) verifyAbort.current = null;
        }
      });
  }, [provider, model, trimmedDraft, draftCustomUrl, lang, setKey, startChromeAiCheck, update]);

  const saveWithoutVerify = useCallback(() => {
    setKey(provider, trimmedDraft);
    setResult({
      ok: true,
      message: t(lang, trimmedDraft ? 'settings.keySavedNoVerify' : 'settings.keyRemoved'),
    });
  }, [lang, provider, trimmedDraft, setKey]);

  return (
    <div className="body" data-settings>
      <div className="col">
        <CatSettingsSection settings={settings} lang={lang} update={update} />

        <section className="set" data-settings-section="ai">
          <h3>{t(lang, 'settings.secAi')}</h3>

          <div className="opt wrap">
            <div>
              <label htmlFor={providerSelectId} className="opt-title">
                {t(lang, 'settings.provider')}
              </label>
              <span className="opt-hint">
                {isChromeAi
                  ? t(lang, 'settings.providerChromeHint')
                  : isCustom
                    ? t(lang, 'settings.endpointRemoteHint')
                    : t(lang, 'settings.apiKeyHint')}
              </span>
            </div>
            <div className="opt-select-wrap">
              <select
                id={providerSelectId}
                data-provider-select
                className="pick"
                value={provider}
                onChange={(event) => pickProvider(event.target.value as ProviderId)}
              >
                {PROVIDERS.map((id) => (
                  <option key={id} value={id}>
                    {PROVIDER_LABELS[id]}
                  </option>
                ))}
              </select>
              {connected ? (
                <span
                  data-connected-dot
                  className="opt-dot"
                  title={t(lang, 'settings.keySavedSr')}
                >
                  <span className="sr-only">{t(lang, 'settings.keySavedSr')}</span>
                </span>
              ) : null}
            </div>
          </div>

          {isChromeAi ? (
            <>
              <button
                type="button"
                className="key"
                data-verify-key
                onClick={verifyAndSave}
                disabled={effectiveChecking}
              >
                {effectiveChecking ? t(lang, 'chat.running') : t(lang, 'settings.checkAvailability')}
              </button>

              {chromeAiChecking && chromeAiProgress !== null ? (
                <div style={{ marginTop: '12px' }} data-chrome-ai-progress>
                  <div className="progress-track">
                    <div
                      className="progress-fill"
                      style={{
                        transform: `scaleX(${Math.max(0.02, Math.min(1, chromeAiProgress / 100))})`,
                      }}
                    />
                  </div>
                  <p className="soft tabular" style={{ fontSize: '12.5px', marginTop: '4px' }}>
                    {t(lang, 'settings.chromeAiDownloading', { pct: chromeAiProgress })}
                  </p>
                </div>
              ) : null}

              {result ? (
                <p
                  className={`status-line ${result.ok ? 'ok' : 'soft'}`}
                  role={result.ok ? 'status' : 'alert'}
                  style={{ marginTop: '8px' }}
                >
                  {result.message}
                </p>
              ) : null}

              <div className="opt wrap" style={{ marginTop: '14px' }}>
                <div>
                  <label htmlFor={modelInputId} className="opt-title">
                    {t(lang, 'settings.model')}
                  </label>
                  <span className="opt-hint">{t(lang, 'settings.modelChromeHint')}</span>
                </div>
                <input
                  id={modelInputId}
                  data-model-input
                  className="field mono"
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

              <div className="set-actions">
                <a href={KEY_CONSOLES[provider]} target="_blank" rel="noreferrer">
                  {t(lang, 'settings.chromeAiGuide')}
                </a>
              </div>
            </>
          ) : (
            <>
              {isCustom ? (
                <div className="opt wrap">
                  <div>
                    <label htmlFor={customUrlInputId} className="opt-title">
                      {t(lang, 'settings.endpointLabel')}
                    </label>
                    <span className="opt-hint">
                      {!customUrlValid
                        ? t(lang, 'settings.endpointHttpsHint')
                        : isLocalBaseUrl(draftCustomUrl)
                          ? t(lang, 'settings.endpointLocalHint')
                          : t(lang, 'settings.endpointRemoteHint')}
                    </span>
                  </div>
                  <input
                    id={customUrlInputId}
                    data-custom-base-url
                    className="field mono"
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
                  <div className="preset-row">
                    {CUSTOM_ENDPOINT_PRESETS.map((preset) => {
                      const activePreset =
                        normalizeBaseUrl(draftCustomUrl) === normalizeBaseUrl(preset.baseUrl);
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          className="preset-btn"
                          data-custom-preset={preset.id}
                          aria-pressed={activePreset}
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
                </div>
              ) : null}

              <div className="opt wrap">
                <div>
                  <label htmlFor={modelInputId} className="opt-title">
                    {t(lang, 'settings.model')}
                  </label>
                  <span className="opt-hint">
                    {isCustom
                      ? t(lang, 'settings.modelCustomHint')
                      : t(lang, 'settings.modelPricedHint')}
                  </span>
                </div>
                <input
                  id={modelInputId}
                  data-model-input
                  className="field mono"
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

              <div className="opt wrap">
                <div>
                  <label htmlFor={keyInputId} className="opt-title">
                    {keyOptional
                      ? t(lang, 'settings.apiKeyOptional', { provider: PROVIDER_LABELS[provider] })
                      : t(lang, 'settings.apiKey', { provider: PROVIDER_LABELS[provider] })}
                  </label>
                  <span className="opt-hint">
                    {keyOptional ? t(lang, 'settings.apiKeyLocalHint') : t(lang, 'settings.apiKeyHint')}
                  </span>
                </div>
                <div className="opt-control-row">
                  <input
                    id={keyInputId}
                    data-api-key-input
                    className="field mono"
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
                  <button
                    type="button"
                    className="say"
                    onClick={() => setRevealed((current) => !current)}
                    aria-pressed={revealed}
                  >
                    {t(lang, revealed ? 'settings.hide' : 'settings.show')}
                  </button>
                </div>

                {keyLooksWrong ? (
                  <p className="status-line bad" role="alert">
                    {t(lang, 'settings.keyLooksWrong', { provider: PROVIDER_LABELS[provider] })}
                  </p>
                ) : null}

                <div className="set-actions" style={{ width: '100%' }}>
                  <button
                    type="button"
                    className="key"
                    data-verify-key
                    onClick={verifyAndSave}
                    disabled={checking || !customUrlValid || (!keyOptional && !trimmedDraft)}
                  >
                    {checking
                      ? t(lang, 'chat.running')
                      : keyOptional && !trimmedDraft
                        ? t(lang, 'settings.verifyEndpoint')
                        : dirty
                          ? t(lang, 'settings.verifySave')
                          : t(lang, 'settings.verifyKey')}
                  </button>

                  {dirty && trimmedDraft ? (
                    <button
                      type="button"
                      className="say"
                      onClick={saveWithoutVerify}
                      disabled={checking}
                    >
                      {t(lang, 'settings.saveAnyway')}
                    </button>
                  ) : null}

                  {savedKey && !dirty ? (
                    <button
                      type="button"
                      className="say bad"
                      onClick={() => {
                        setKey(provider, '');
                        setDraftKey('');
                        setResult({ ok: true, message: t(lang, 'settings.keyRemoved') });
                      }}
                    >
                      {t(lang, 'settings.remove')}
                    </button>
                  ) : null}

                  <a className="push" href={KEY_CONSOLES[provider]} target="_blank" rel="noreferrer">
                    {t(lang, 'settings.getKey')}
                  </a>
                </div>

                {result ? (
                  <p
                    className={`status-line ${result.ok ? 'ok' : 'bad'}`}
                    role={result.ok ? 'status' : 'alert'}
                  >
                    {result.message}
                  </p>
                ) : null}
              </div>
            </>
          )}

          <div className="opt wrap" style={{ marginTop: '10px' }}>
            <div>
              <label htmlFor={aiNotesId} className="opt-title">
                {t(lang, 'memory.aiNotesTitle')}
              </label>
              <span className="opt-hint">{t(lang, 'memory.aiNotesHint')}</span>
            </div>
            <textarea
              id={aiNotesId}
              data-ai-notes
              className="field area mono"
              rows={3}
              maxLength={MAX_PROFILE_CHARS}
              value={settings.aiNotes}
              onChange={(event) => update({ aiNotes: event.target.value })}
            />
          </div>
        </section>

        <LookSettingsSection settings={settings} lang={lang} update={update} setTheme={setTheme} />

        <ShortcutsSettingsSection settings={settings} lang={lang} update={update} />

        <DataSettingsSection settings={settings} lang={lang} update={update} />
      </div>
    </div>
  );
}
