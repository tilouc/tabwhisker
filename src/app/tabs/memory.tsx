// dedicated memory tab: a calm line-separated list, never nested boxes.

import { useCallback, useId, useMemo, useState } from 'react';
import { useMemory } from '~/app/state/memory';
import { t, type I18nKey, type UiLanguage } from '~/shared/i18n';
import {
  countMemoryAnswers,
  isLongAnswer,
  MAX_MEMORY_VALUE_LEN,
  PERSON_SCOPES,
  type PersonScope,
} from '~/shared/memory';

const SCOPE_LABEL_KEY: Record<PersonScope, I18nKey> = {
  self: 'memory.scopeSelf',
  emergency: 'memory.scopeEmergency',
  guarantor: 'memory.scopeGuarantor',
  parent: 'memory.scopeParent',
  referee: 'memory.scopeReferee',
  other: 'memory.scopeOther',
};

const PRIORITY_MEMORY_KEYS: readonly string[] = [
  'self:first_name',
  'self:last_name',
  'self:email',
  'self:phone',
  'self:city',
];

function memorySortRank(questionKey: string): number {
  const idx = PRIORITY_MEMORY_KEYS.indexOf(questionKey);
  return idx === -1 ? PRIORITY_MEMORY_KEYS.length : idx;
}

export function MemoryTab({ lang }: { lang: UiLanguage }): JSX.Element {
  const mem = useMemory();
  const searchId = useId();

  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<{
    label: string;
    value: string;
    personScope: PersonScope;
    replaceAnswerId?: string;
    isNew: boolean;
  } | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmErase, setConfirmErase] = useState(false);

  const totalAnswers = countMemoryAnswers(mem.memory);
  const hasMemoryToErase = totalAnswers > 0 || mem.memory.ignoredSites.length > 0;

  const filteredEntries = useMemo(() => {
    const q = query.trim().toLowerCase();
    const entries = Object.values(mem.memory.entries).sort((a, b) => {
      const rankDiff = memorySortRank(a.questionKey) - memorySortRank(b.questionKey);
      if (rankDiff !== 0) return rankDiff;
      return a.displayLabel.localeCompare(b.displayLabel);
    });
    if (!q) return entries;
    return entries.filter(
      (entry) =>
        entry.displayLabel.toLowerCase().includes(q) ||
        entry.answers.some((a) => a.value.toLowerCase().includes(q)),
    );
  }, [mem.memory.entries, query]);

  const handleSaveEdit = useCallback(async () => {
    if (!editing) return;
    if (!editing.label.trim() || editing.value.trim().length < 2) return;
    await mem.upsert({
      label: editing.label,
      value: editing.value,
      personScope: editing.personScope,
      mode: editing.replaceAnswerId ? 'replace' : 'add',
      ...(editing.replaceAnswerId ? { replaceAnswerId: editing.replaceAnswerId } : {}),
    });
    setEditing(null);
  }, [editing, mem]);

  const heading =
    totalAnswers === 0
      ? t(lang, 'memory.empty')
      : totalAnswers === 1
        ? t(lang, 'memory.countTitleOne')
        : t(lang, 'memory.countTitle', { count: totalAnswers });

  return (
    <div className="body" data-memory-tab>
      <div className="col">
        <h2 className="tabular">{heading}</h2>

        <div className="find">
          <input
            id={searchId}
            type="search"
            data-memory-search
            className="field"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t(lang, 'memory.searchPlaceholder')}
            aria-label={t(lang, 'memory.searchPlaceholder')}
          />
          <button
            type="button"
            className="key"
            data-action="memory-add"
            onClick={() => {
              setConfirmDeleteId(null);
              setEditing({
                label: '',
                value: '',
                personScope: 'self',
                isNew: true,
              });
            }}
          >
            {t(lang, 'memory.add')}
          </button>
        </div>

        {editing ? (
          <div data-memory-editor className="mem-editor">
            <div className="mem-editor-top">
              <input
                type="text"
                data-memory-edit-label
                className="field"
                value={editing.label}
                disabled={!editing.isNew}
                onChange={(event) => setEditing({ ...editing, label: event.target.value })}
                placeholder={t(lang, 'memory.labelPlaceholder')}
                aria-label={t(lang, 'memory.labelPlaceholder')}
              />
              <select
                data-memory-edit-scope
                className="pick"
                value={editing.personScope}
                disabled={!editing.isNew}
                onChange={(event) =>
                  setEditing({ ...editing, personScope: event.target.value as PersonScope })
                }
                aria-label={t(lang, 'memory.scopeSelf')}
              >
                {PERSON_SCOPES.map((scope) => (
                  <option key={scope} value={scope}>
                    {t(lang, SCOPE_LABEL_KEY[scope])}
                  </option>
                ))}
              </select>
            </div>
            <textarea
              data-memory-edit-value
              className="field area"
              rows={3}
              maxLength={MAX_MEMORY_VALUE_LEN}
              value={editing.value}
              onChange={(event) => setEditing({ ...editing, value: event.target.value })}
              placeholder={t(lang, 'memory.valuePlaceholder')}
              aria-label={t(lang, 'memory.valuePlaceholder')}
            />
            <div className="mem-editor-actions">
              <button
                type="button"
                className="key main"
                data-action="memory-save"
                disabled={!editing.label.trim() || editing.value.trim().length < 2}
                onClick={() => void handleSaveEdit()}
              >
                {t(lang, 'memory.save')}
              </button>
              <button
                type="button"
                className="say"
                data-action="memory-cancel"
                onClick={() => setEditing(null)}
              >
                {t(lang, 'memory.cancel')}
              </button>
            </div>
          </div>
        ) : null}

        {filteredEntries.length === 0 ? (
          query.trim() ? (
            <p className="soft" data-memory-empty role="status" style={{ padding: '16px 0' }}>
              {t(lang, 'memory.empty')}
            </p>
          ) : null
        ) : (
          <div data-memory-list>
            {filteredEntries.map((entry) =>
              entry.answers.map((ans) => {
                const rowKey = `${entry.questionKey}:${ans.id}`;
                const isLong = isLongAnswer(ans.value);
                const confirmingDelete = confirmDeleteId === rowKey;
                return (
                  <div key={rowKey} data-memory-row={entry.questionKey} className="row">
                    <div className="row-main">
                      <span className="row-label">
                        <span>{entry.displayLabel}</span>
                        {entry.personScope !== 'self' ? (
                          <span className="row-tag">{t(lang, SCOPE_LABEL_KEY[entry.personScope])}</span>
                        ) : null}
                        {ans.sourceDomain ? (
                          <span className="row-tag">
                            {t(lang, 'memory.savedOn', { domain: ans.sourceDomain })}
                          </span>
                        ) : null}
                        {isLong ? (
                          <span className="row-tag">{t(lang, 'memory.checkBeforeSending')}</span>
                        ) : null}
                      </span>
                      <b>{ans.value}</b>
                    </div>
                    <div className="row-actions">
                      {confirmingDelete ? (
                        <>
                          <button
                            type="button"
                            className="say bad-live"
                            data-action="memory-delete-confirm"
                            onClick={() => {
                              void mem.removeAnswer(entry.questionKey, ans.id);
                              setConfirmDeleteId(null);
                            }}
                          >
                            {t(lang, 'memory.confirm')}
                          </button>
                          <button
                            type="button"
                            className="say"
                            data-action="memory-delete-cancel"
                            onClick={() => setConfirmDeleteId(null)}
                          >
                            {t(lang, 'memory.cancel')}
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="say"
                            data-action="memory-edit"
                            onClick={() => {
                              setConfirmDeleteId(null);
                              setEditing({
                                label: entry.displayLabel,
                                value: ans.value,
                                personScope: entry.personScope,
                                replaceAnswerId: ans.id,
                                isNew: false,
                              });
                            }}
                          >
                            {t(lang, 'memory.edit')}
                          </button>
                          <button
                            type="button"
                            className="say bad"
                            data-action="memory-delete"
                            onClick={() => setConfirmDeleteId(rowKey)}
                          >
                            {t(lang, 'memory.delete')}
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              }),
            )}
          </div>
        )}

        {hasMemoryToErase ? (
          <div className="mem-foot">
            {mem.memory.ignoredSites.length > 0 ? (
              <div className="mem-ignored" data-memory-ignored-sites>
                <h3>{t(lang, 'memory.ignoredSites')}</h3>
                <div className="mem-ignored-list">
                  {mem.memory.ignoredSites.map((domain) => (
                    <div key={domain} className="mem-ignored-row">
                      <span>{domain}</span>
                      <button
                        type="button"
                        className="say"
                        data-action="memory-allow-site"
                        onClick={() => void mem.allowSite(domain)}
                      >
                        {t(lang, 'memory.allowAgain')}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            <div className="mem-erase-row">
              {confirmErase ? (
                <>
                  <span className="status-text" role="alert" style={{ color: 'var(--bad)' }}>
                    {t(lang, 'memory.eraseAllConfirm')}
                  </span>
                  <button
                    type="button"
                    className="key sm"
                    data-action="memory-erase-confirm"
                    onClick={() => {
                      void mem.eraseAll().then(() => setConfirmErase(false));
                    }}
                  >
                    {t(lang, 'memory.confirm')}
                  </button>
                  <button
                    type="button"
                    className="say"
                    data-action="memory-erase-cancel"
                    onClick={() => setConfirmErase(false)}
                  >
                    {t(lang, 'memory.cancel')}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="say bad"
                  data-action="memory-erase-all"
                  onClick={() => setConfirmErase(true)}
                >
                  {t(lang, 'memory.eraseAll')}
                </button>
              )}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
