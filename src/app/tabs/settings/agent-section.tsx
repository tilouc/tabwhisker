import { useId, useRef, useState } from 'react';
import { Button, INPUT_CLASSES, Note, SegmentedControl } from '~/app/components/bits';
import { IconChevronRight, IconClose } from '~/app/components/icons';
import { ACCENT_PRESETS, DEFAULT_ACCENT, normalizeHex } from '~/shared/accent';
import { AGENT_MODES, SITE_RULE_KINDS, type SiteRuleKind } from '~/shared/agent-safety';
import { t, type I18nKey, type UiLanguage } from '~/shared/i18n';
import { resolveAgentBorderColor, type Settings } from '~/shared/settings';
import { normalizeBlockedDomain } from '~/shared/site-guard';
import { SettingsRow, SettingsSection } from './layout';

export function AgentSettingsSection({
  settings,
  lang,
  update,
}: {
  settings: Settings;
  lang: UiLanguage;
  update: (patch: Partial<Settings>) => void;
}): JSX.Element {
  const [draftRuleHost, setDraftRuleHost] = useState('');
  const [draftRuleKind, setDraftRuleKind] = useState<SiteRuleKind>('allow');
  const [ruleError, setRuleError] = useState<string | null>(null);

  const agentTurnsId = useId();
  const agentInstructionsId = useId();
  const lastLimitedTurnsRef = useRef<number>(
    settings.agentMaxTurns > 0 ? settings.agentMaxTurns : 25,
  );
  if (settings.agentMaxTurns > 0) {
    lastLimitedTurnsRef.current = settings.agentMaxTurns;
  }
  const isUnlimited = settings.agentMaxTurns === 0;

  return (
    <SettingsSection id="agent" title={t(lang, 'settings.nav.agent')}>
      <SettingsRow
        label={t(lang, 'settings.agentMode')}
        description={t(lang, `settings.agentModeHint.${settings.agentMode}` as I18nKey)}
        control={
          <SegmentedControl
            ariaLabel={t(lang, 'settings.agentMode')}
            value={settings.agentMode}
            onChange={(value) => update({ agentMode: value })}
            options={AGENT_MODES.map((m) => ({
              value: m,
              label: t(lang, `agent.mode.${m}` as I18nKey),
              dataAttr: { 'data-agent-mode-setting': m },
            }))}
          />
        }
      >
        {settings.agentMode === 'auto' && !settings.agentAutoNoticeShown ? (
          <Note tone="info" className="flex items-start justify-between gap-2 text-2xs">
            <span>{t(lang, 'agent.autoNotice')}</span>
            <Button
              tone="quiet"
              size="sm"
              data-action="dismiss-auto-notice"
              onClick={() => update({ agentAutoNoticeShown: true })}
            >
              {t(lang, 'agent.autoNoticeDismiss')}
            </Button>
          </Note>
        ) : null}
      </SettingsRow>

      <SettingsRow
        label={t(lang, 'settings.agentBorder')}
        description={t(lang, 'settings.agentBorderHint')}
        control={
          <input
            type="checkbox"
            data-agent-border-toggle
            aria-label={t(lang, 'settings.agentBorder')}
            className="tw-check"
            checked={settings.agentPageBorder}
            onChange={(event) => update({ agentPageBorder: event.target.checked })}
          />
        }
      >
        {settings.agentPageBorder ? (
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            <span className="text-2xs text-subtle">{t(lang, 'settings.agentBorderColor')}</span>
            <button
              type="button"
              data-agent-border-color-default
              aria-pressed={!settings.agentBorderColor}
              onClick={() => update({ agentBorderColor: '' })}
              className={`inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-sm border px-2 text-2xs transition-colors duration-[120ms] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface ${
                !settings.agentBorderColor
                  ? 'border-border-strong bg-canvas font-medium text-foreground'
                  : 'border-border bg-surface text-muted hover:border-border-strong hover:text-foreground'
              }`}
            >
              <span
                className="h-2.5 w-2.5 shrink-0 rounded-full"
                style={{ background: normalizeHex(settings.accent) ?? DEFAULT_ACCENT }}
                aria-hidden="true"
              />
              <span>{t(lang, 'settings.agentBorderColorDefault')}</span>
            </button>
            {ACCENT_PRESETS.map((preset) => {
              const selected = normalizeHex(settings.agentBorderColor) === preset.hex;
              return (
                <button
                  key={preset.hex}
                  type="button"
                  data-agent-border-swatch={preset.name}
                  aria-pressed={selected}
                  aria-label={preset.name}
                  title={preset.name}
                  onClick={() => update({ agentBorderColor: preset.hex })}
                  className={`h-4 w-4 cursor-pointer rounded-full border p-0 transition-transform duration-100 active:scale-[0.97] motion-reduce:active:scale-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface ${
                    selected
                      ? 'border-foreground ring-2 ring-surface ring-inset'
                      : 'border-transparent'
                  }`}
                  style={{ background: preset.hex }}
                />
              );
            })}
            <input
              type="color"
              data-agent-border-color-input
              aria-label={t(lang, 'settings.agentBorderColor')}
              title={t(lang, 'settings.agentBorderColor')}
              value={resolveAgentBorderColor(settings)}
              onChange={(event) => update({ agentBorderColor: event.target.value })}
              className="h-5 w-6 cursor-pointer rounded-sm border border-border bg-surface p-0.5"
            />
          </div>
        ) : null}
      </SettingsRow>

      <SettingsRow
        label={t(lang, 'settings.agentHighlight')}
        description={t(lang, 'settings.agentHighlightHint')}
        control={
          <input
            type="checkbox"
            data-agent-highlight-toggle
            aria-label={t(lang, 'settings.agentHighlight')}
            className="tw-check"
            checked={settings.agentHighlightActions}
            onChange={(event) => update({ agentHighlightActions: event.target.checked })}
          />
        }
      />

      <SettingsRow
        label={t(lang, 'settings.agentBlockPrivateIps')}
        description={t(lang, 'settings.agentBlockPrivateIpsHint')}
        control={
          <input
            type="checkbox"
            data-agent-block-ips-toggle
            aria-label={t(lang, 'settings.agentBlockPrivateIps')}
            className="tw-check"
            checked={settings.agentBlockPrivateIps}
            onChange={(event) => update({ agentBlockPrivateIps: event.target.checked })}
          />
        }
      />

      <SettingsRow
        label={t(lang, 'settings.agentMaxTurns')}
        htmlFor={agentTurnsId}
        description={
          isUnlimited ? t(lang, 'settings.agentMaxTurnsUnlimitedHint') : t(lang, 'settings.agentMaxTurnsHint')
        }
        control={
          <div className="flex items-center gap-2">
            <input
              id={agentTurnsId}
              data-agent-max-turns
              type="range"
              min={5}
              max={100}
              step={5}
              value={isUnlimited ? lastLimitedTurnsRef.current : settings.agentMaxTurns}
              onChange={(event) => update({ agentMaxTurns: Number(event.target.value) })}
              className={`tw-fader w-20${isUnlimited ? ' opacity-45' : ''}`}
            />
            <span
              data-agent-max-turns-value
              className="min-w-[24px] text-right font-mono text-2xs tabular-nums text-muted"
            >
              {isUnlimited ? '∞' : settings.agentMaxTurns}
            </span>
            <button
              type="button"
              data-agent-max-turns-unlimited
              aria-pressed={isUnlimited}
              className={`h-7 cursor-pointer rounded-sm border px-2 text-2xs font-medium transition-colors duration-[120ms] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface ${
                isUnlimited
                  ? 'border-border-strong bg-canvas text-foreground'
                  : 'border-border bg-surface text-muted hover:border-border-strong hover:text-foreground'
              }`}
              onClick={() =>
                update({ agentMaxTurns: isUnlimited ? lastLimitedTurnsRef.current : 0 })
              }
            >
              {t(lang, 'settings.noLimit')}
            </button>
          </div>
        }
      />

      <SettingsRow
        label={t(lang, 'settings.agentInstructions')}
        htmlFor={agentInstructionsId}
        description={t(lang, 'settings.agentInstructionsHint')}
      >
        <textarea
          id={agentInstructionsId}
          data-agent-instructions
          className={`${INPUT_CLASSES} h-auto min-h-[54px] resize-y py-1.5 leading-snug`}
          rows={2}
          maxLength={1500}
          value={settings.agentCustomInstructions}
          onChange={(event) => update({ agentCustomInstructions: event.target.value })}
          placeholder={t(lang, 'settings.agentInstructionsPlaceholder')}
        />
      </SettingsRow>

      <details data-settings-section="agent-site-rules" className="group">
        <summary className="flex cursor-pointer list-none items-center gap-1.5 px-3 py-2.5 select-none text-xs font-medium text-foreground transition-colors duration-[120ms] hover:bg-elevated-hover focus-visible:outline-none">
          <span className="inline-flex text-subtle transition-transform duration-150 group-open:rotate-90 motion-reduce:transition-none">
            <IconChevronRight size={14} />
          </span>
          <span>{t(lang, 'settings.agentSiteRules')}</span>
          <span className="ml-auto font-mono text-2xs tabular-nums text-subtle">
            {Object.keys(settings.siteRules).length}
          </span>
        </summary>
        <div className="flex flex-col gap-2 border-t border-border px-3 py-2.5">
          <p className="m-0 text-2xs leading-snug text-subtle">{t(lang, 'settings.agentSiteRulesHint')}</p>
          <div className="flex flex-wrap items-center gap-1.5">
            <input
              type="text"
              data-agent-rule-host
              className={`${INPUT_CLASSES} min-w-[120px] flex-1 font-mono text-2xs`}
              value={draftRuleHost}
              onChange={(e) => {
                setDraftRuleHost(e.target.value);
                setRuleError(null);
              }}
              placeholder="example.com"
              spellCheck={false}
            />
            <select
              data-agent-rule-kind
              value={draftRuleKind}
              onChange={(e) => setDraftRuleKind(e.target.value as SiteRuleKind)}
              className={`${INPUT_CLASSES} w-auto font-mono text-2xs`}
              aria-label={t(lang, 'settings.agentSiteRules')}
            >
              {SITE_RULE_KINDS.map((k) => (
                <option key={k} value={k}>
                  {t(lang, `settings.siteRule.${k}` as I18nKey)}
                </option>
              ))}
            </select>
            <Button
              tone="accent"
              size="sm"
              data-agent-add-rule
              onClick={() => {
                const clean = normalizeBlockedDomain(draftRuleHost);
                if (!clean) {
                  setRuleError(t(lang, 'settings.invalidDomain'));
                  return;
                }
                update({
                  siteRules: {
                    ...settings.siteRules,
                    [clean]: { rule: draftRuleKind, setAt: new Date().toISOString() },
                  },
                });
                setDraftRuleHost('');
                setRuleError(null);
              }}
            >
              {t(lang, 'settings.add')}
            </Button>
          </div>
          {ruleError ? <Note tone="bad">{ruleError}</Note> : null}
          {Object.keys(settings.siteRules).length > 0 ? (
            <div className="flex max-h-32 flex-col gap-1 overflow-y-auto">
              {Object.entries(settings.siteRules).map(([host, entry]) => (
                <div
                  key={host}
                  className="flex items-center justify-between gap-2 rounded-sm border border-border bg-surface px-2 py-1 text-2xs"
                >
                  <span className="min-w-0 flex-1 truncate font-mono text-foreground">{host}</span>
                  <span className="font-mono text-2xs text-muted">
                    {t(lang, `settings.siteRule.${entry.rule}` as I18nKey)}
                  </span>
                  <button
                    type="button"
                    aria-label={t(lang, 'settings.removeRuleAria', { host })}
                    onClick={() => {
                      const next = { ...settings.siteRules };
                      delete next[host];
                      update({ siteRules: next });
                    }}
                    className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded-sm border-0 bg-transparent text-subtle hover:text-foreground"
                  >
                    <IconClose size={14} className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      </details>
    </SettingsSection>
  );
}
