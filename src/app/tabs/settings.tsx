// the settings tab.

import { useCallback, useState } from 'react';
import { Button, Field, Note, Spinner } from '~/app/components/bits';
import { useSettings } from '~/app/state/settings';
import {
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
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [revealed, setRevealed] = useState(false);

  const provider = settings.provider;
  const model = modelFor(settings.models, provider);
  const key = keys[provider];
  const priced = findPrice(provider, model) !== null;
  const keyLooksWrong = key.length > 0 && !looksLikeKey(provider, key);

  const pickProvider = useCallback(
    (next: ProviderId) => {
      setResult(null);
      update({ provider: next });
    },
    [update],
  );

  const setModel = useCallback(
    (value: string) => {
      setResult(null);
      update({ models: { ...settings.models, [provider]: value } });
    },
    [provider, settings.models, update],
  );

  const verify = useCallback(() => {
    setChecking(true);
    setResult(null);
    void verifyKey(provider, model, key)
      .then(setResult)
      .finally(() => setChecking(false));
  }, [provider, model, key]);

  return (
    <div className="tw-tab tw-settings">
      <Field label="provider">
        <div className="tw-segment">
          {PROVIDERS.map((id) => (
            <button
              key={id}
              type="button"
              className={id === provider ? 'tw-seg tw-seg-on' : 'tw-seg'}
              onClick={() => pickProvider(id)}
            >
              {PROVIDER_LABELS[id]}
            </button>
          ))}
        </div>
      </Field>

      <Field
        label="model"
        hint={
          priced
            ? 'any id your key can reach works — the list is only a shortcut.'
            : 'unknown id: it will still run, but no cost will be shown.'
        }
      >
        <input
          className="tw-input"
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
        hint="kept in this browser, sent only to the provider you picked. each provider keeps its own."
      >
        <div className="tw-row">
          <input
            className="tw-input"
            type={revealed ? 'text' : 'password'}
            value={key}
            onChange={(event) => {
              setResult(null);
              setKey(provider, event.target.value);
            }}
            placeholder={key ? maskKey(key) : 'paste your key'}
            spellCheck={false}
            autoComplete="off"
          />
          <Button tone="quiet" onClick={() => setRevealed((current) => !current)}>
            {revealed ? 'hide' : 'show'}
          </Button>
        </div>
      </Field>

      {keyLooksWrong ? (
        <Note tone="bad">
          that does not look like a {PROVIDER_LABELS[provider]} key. it will be saved anyway — verify
          it to be sure.
        </Note>
      ) : null}

      <div className="tw-row">
        <Button tone="accent" onClick={verify} disabled={checking || !key}>
          {checking ? <Spinner /> : null} verify key
        </Button>
        <a className="tw-link" href={KEY_CONSOLES[provider]} target="_blank" rel="noreferrer">
          get a key
        </a>
      </div>

      {result ? <Note tone={result.ok ? 'good' : 'bad'}>{result.message}</Note> : null}

      {supportsEffort(provider) ? (
        <Field label="reasoning effort" hint="how hard the model thinks before answering.">
          <div className="tw-segment">
            {EFFORTS.map((effort) => (
              <button
                key={effort}
                type="button"
                className={effort === settings.effort ? 'tw-seg tw-seg-on' : 'tw-seg'}
                onClick={() => update({ effort })}
              >
                {effort}
              </button>
            ))}
          </div>
        </Field>
      ) : null}

      <Field label="code language" hint="used when the question does not demand a particular one.">
        <input
          className="tw-input"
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

      <Field label="reply language" hint="auto mirrors the language of the question.">
        <select
          className="tw-input"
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

      <Field label="accent colour">
        <div className="tw-accents">
          {ACCENT_PRESETS.map((preset) => (
            <button
              key={preset.hex}
              type="button"
              className={
                normalizeHex(settings.accent) === preset.hex ? 'tw-swatch tw-swatch-on' : 'tw-swatch'
              }
              style={{ background: preset.hex }}
              onClick={() => update({ accent: preset.hex })}
              aria-label={preset.name}
              title={preset.name}
            />
          ))}
          <input
            className="tw-colour"
            type="color"
            value={normalizeHex(settings.accent) ?? '#dd2f7f'}
            onChange={(event) => update({ accent: event.target.value })}
            aria-label="custom accent colour"
            title="custom"
          />
        </div>
      </Field>

      <p className="tw-fineprint">
        tabwhisker has no server. your key and your conversations stay in this browser and go only
        to the provider you chose.
      </p>
    </div>
  );
}
