import { useCallback, useId, useMemo, useState } from 'react';
import { Button, INPUT_CLASSES, Note, SegmentedControl } from '~/app/components/bits';
import { useMemory } from '~/app/state/memory';
import { t, type I18nKey, type UiLanguage } from '~/shared/i18n';
import {
  countMemoryAnswers,
  isLongAnswer,
  MAX_MEMORY_VALUE_LEN,
  PERSON_SCOPES,
  type PersonScope,
} from '~/shared/memory';
import { MAX_PROFILE_CHARS, type Settings } from '~/shared/settings';
import { SettingsRow, SettingsSection } from './layout';

const SCOPE_LABEL_KEY: Record<PersonScope, I18nKey> = {
  self: 'memory.scopeSelf',
  emergency: 'memory.scopeEmergency',
  guarantor: 'memory.scopeGuarantor',
  parent: 'memory.scopeParent',
  referee: 'memory.scopeReferee',
  other: 'memory.scopeOther',
};

export function AutofillSettingsSection({
  settings,
  lang,
  update,
}: {
  settings: Settings;
  lang: UiLanguage;
  update: (patch: Partial<Settings>) => void;
}): JSX.Element {
  const aiNotesId = useId();
  const searchId = useId();
  const currentMode = settings.autofillMode === 'off' ? 'off' : 'on';
  const mem = useMemory();

  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<{
    label: string;
    value: string;
    personScope: PersonScope;
    replaceAnswerId?: string;
    isNew: boolean;
  } | null>(null);
  const [confirmErase, setConfirmErase] = useState(false);

  const totalAnswers = countMemoryAnswers(mem.memory);
  const hasMemoryToErase = totalAnswers > 0 || mem.memory.ignoredSites.length > 0;

  const filteredEntries = useMemo(() => {
    const q = query.trim().toLowerCase();
    const entries = Object.values(mem.memory.entries).sort((a, b) =>
      a.displayLabel.localeCompare(b.displayLabel),
    );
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

  return (
    <SettingsSection id="autofill" title={t(lang, 'memory.title')}>
      <div className="flex flex-col gap-2 py-2" data-memory-settings>
        <div className="flex items-center gap-1.5">
          <input
            id={searchId}
            type="search"
            data-memory-search
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t(lang, 'memory.searchPlaceholder')}
            className={`${INPUT_CLASSES} h-7 flex-1 text-xs`}
          />
          <Button
            tone="accent"
            size="sm"
            data-action="memory-add"
            onClick={() =>
              setEditing({
                label: '',
                value: '',
                personScope: 'self',
                isNew: true,
              })
            }
          >
            {t(lang, 'memory.add')}
          </Button>
        </div>

        {editing ? (
          <div
            data-memory-editor
            className="flex flex-col gap-1.5 rounded-md border border-border bg-elevated p-2"
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <input
                type="text"
                data-memory-edit-label
                value={editing.label}
                disabled={!editing.isNew}
                onChange={(event) => setEditing({ ...editing, label: event.target.value })}
                placeholder={t(lang, 'memory.labelPlaceholder')}
                className={`${INPUT_CLASSES} h-7 min-w-[120px] flex-1 text-xs`}
              />
              <select
                data-memory-edit-scope
                value={editing.personScope}
                disabled={!editing.isNew}
                onChange={(event) =>
                  setEditing({ ...editing, personScope: event.target.value as PersonScope })
                }
                className={`${INPUT_CLASSES} h-7 w-28 max-w-full text-xs`}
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
              rows={2}
              maxLength={MAX_MEMORY_VALUE_LEN}
              value={editing.value}
              onChange={(event) => setEditing({ ...editing, value: event.target.value })}
              placeholder={t(lang, 'memory.valuePlaceholder')}
              className={`${INPUT_CLASSES} h-auto min-h-[52px] resize-y py-1 text-xs leading-snug`}
            />
            <div className="flex items-center gap-1.5">
              <Button
                tone="accent"
                size="sm"
                data-action="memory-save"
                disabled={!editing.label.trim() || editing.value.trim().length < 2}
                onClick={() => void handleSaveEdit()}
              >
                {t(lang, 'memory.save')}
              </Button>
              <Button
                tone="quiet"
                size="sm"
                data-action="memory-cancel"
                onClick={() => setEditing(null)}
              >
                {t(lang, 'memory.cancel')}
              </Button>
            </div>
          </div>
        ) : null}

        {filteredEntries.length === 0 ? (
          <p className="m-0 py-2 text-xs text-subtle" data-memory-empty>
            {t(lang, 'memory.empty')}
          </p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0" data-memory-list>
            {filteredEntries.map((entry) =>
              entry.answers.map((ans) => {
                const isLong = isLongAnswer(ans.value);
                return (
                  <li
                    key={`${entry.questionKey}:${ans.id}`}
                    data-memory-row={entry.questionKey}
                    className="flex flex-col gap-1 rounded-md border border-border bg-elevated px-2 py-1.5"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-2xs font-medium text-muted">
                            {entry.displayLabel}
                          </span>
                          {entry.personScope !== 'self' ? (
                            <span className="rounded-sm border border-border bg-canvas px-1 text-2xs text-subtle">
                              {t(lang, SCOPE_LABEL_KEY[entry.personScope])}
                            </span>
                          ) : null}
                          {ans.sourceDomain ? (
                            <span className="text-2xs text-subtle">
                              {t(lang, 'memory.savedOn', { domain: ans.sourceDomain })}
                            </span>
                          ) : null}
                          {isLong ? (
                            <span className="text-2xs text-subtle">
                              {t(lang, 'memory.checkBeforeSending')}
                            </span>
                          ) : null}
                        </div>
                        <div className="mt-0.5 break-words text-xs text-foreground">
                          {ans.value.length > 140 ? `${ans.value.slice(0, 140)}…` : ans.value}
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-1">
                        <Button
                          tone="quiet"
                          size="sm"
                          data-action="memory-edit"
                          onClick={() =>
                            setEditing({
                              label: entry.displayLabel,
                              value: ans.value,
                              personScope: entry.personScope,
                              replaceAnswerId: ans.id,
                              isNew: false,
                            })
                          }
                        >
                          {t(lang, 'memory.edit')}
                        </Button>
                        <Button
                          tone="quiet"
                          size="sm"
                          data-action="memory-delete"
                          onClick={() => void mem.removeAnswer(entry.questionKey, ans.id)}
                        >
                          {t(lang, 'memory.delete')}
                        </Button>
                      </div>
                    </div>
                  </li>
                );
              }),
            )}
          </ul>
        )}

        <div className="flex flex-wrap items-center justify-end gap-1.5 pt-1">
          {confirmErase ? (
            <Note tone="bad" className="flex w-full items-center justify-between gap-2 py-1 text-2xs">
              <span>{t(lang, 'memory.eraseAllConfirm')}</span>
              <div className="flex items-center gap-1">
                <Button
                  tone="quiet"
                  size="sm"
                  data-action="memory-erase-confirm"
                  onClick={() => {
                    void mem.eraseAll().then(() => setConfirmErase(false));
                  }}
                >
                  {t(lang, 'memory.confirm')}
                </Button>
                <Button
                  tone="plain"
                  size="sm"
                  data-action="memory-erase-cancel"
                  onClick={() => setConfirmErase(false)}
                >
                  {t(lang, 'memory.cancel')}
                </Button>
              </div>
            </Note>
          ) : (
            <Button
              tone="quiet"
              size="sm"
              data-action="memory-erase-all"
              disabled={!hasMemoryToErase}
              onClick={() => setConfirmErase(true)}
            >
              {t(lang, 'memory.eraseAll')}
            </Button>
          )}
        </div>
      </div>

      {mem.memory.ignoredSites.length > 0 ? (
        <SettingsRow label={t(lang, 'memory.ignoredSites')}>
          <ul className="m-0 flex list-none flex-col gap-1 p-0" data-memory-ignored-sites>
            {mem.memory.ignoredSites.map((domain) => (
              <li
                key={domain}
                className="flex items-center justify-between rounded-md border border-border bg-elevated px-2 py-1 text-xs"
              >
                <span className="font-mono text-2xs text-foreground">{domain}</span>
                <Button
                  tone="quiet"
                  size="sm"
                  data-action="memory-allow-site"
                  onClick={() => void mem.allowSite(domain)}
                >
                  {t(lang, 'memory.allowAgain')}
                </Button>
              </li>
            ))}
          </ul>
        </SettingsRow>
      ) : null}

      <SettingsRow
        label={t(lang, 'memory.aiNotesTitle')}
        htmlFor={aiNotesId}
        description={t(lang, 'memory.aiNotesHint')}
      >
        <textarea
          id={aiNotesId}
          data-ai-notes
          rows={3}
          maxLength={MAX_PROFILE_CHARS}
          value={settings.aiNotes}
          onChange={(event) => update({ aiNotes: event.target.value })}
          className={`${INPUT_CLASSES} h-auto min-h-[64px] resize-y py-1.5 font-mono leading-snug`}
        />
      </SettingsRow>

      <SettingsRow
        label={t(lang, 'settings.autofillMode')}
        description={t(
          lang,
          settings.autofillMode === 'off' ? 'settings.modeHint.off' : 'settings.modeHint.suggest',
        )}
        control={
          <SegmentedControl
            ariaLabel={t(lang, 'settings.autofillMode')}
            value={currentMode}
            onChange={(value) =>
              update({ autofillMode: value === 'off' ? 'off' : 'suggest' })
            }
            options={[
              {
                value: 'on',
                label: t(lang, 'settings.mode.on'),
                dataAttr: { 'data-autofill-mode': 'on' },
              },
              {
                value: 'off',
                label: t(lang, 'settings.mode.off'),
                dataAttr: { 'data-autofill-mode': 'off' },
              },
            ]}
          />
        }
      />

      <SettingsRow
        label={t(lang, 'settings.catProactive')}
        description={t(lang, 'settings.catProactiveHint')}
        control={
          <SegmentedControl
            ariaLabel={t(lang, 'settings.catProactive')}
            value={settings.catProactive ? 'on' : 'off'}
            onChange={(value) => update({ catProactive: value === 'on' })}
            options={[
              {
                value: 'on',
                label: t(lang, 'settings.mode.on'),
                dataAttr: { 'data-cat-proactive': 'on' },
              },
              {
                value: 'off',
                label: t(lang, 'settings.mode.off'),
                dataAttr: { 'data-cat-proactive': 'off' },
              },
            ]}
          />
        }
      />
    </SettingsSection>
  );
}
