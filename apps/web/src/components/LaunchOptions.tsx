import { uiText } from '../workspaceText';
import React, { useCallback, useMemo, useState } from 'react';
import { Popover } from '@base-ui/react/popover';
import { Check, ChevronDown, Plus, RotateCcw, Search } from 'lucide-react';
import {
  agentEfforts,
  agentNames,
  initialAgents,
  isAcp,
  type AgentDefaults,
  type AgentOptions,
  type PipelineTaskProvider,
  type ProviderId,
  type RunProvider,
} from '@rodeo/protocol';
import { Picker, agentOptions as defaultAgentChoices, type Choice } from './Controls';
import { EffortGauge, ProviderGlyph, ProviderTag } from './Icons';

export const effortLabel = (level: string) =>
  level === 'xhigh' ? 'Extra high' : level ? level[0].toUpperCase() + level.slice(1) : '';

// Antigravity model IDs already name their effort, such as gemini-4-neon-high.
export const separateEffort = (provider: ProviderId) => provider !== 'agy';

const VALID_CUSTOM_MODEL = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]*(?:\[1m\])?$/;

export function isBuiltInProvider(provider?: RunProvider | PipelineTaskProvider): provider is ProviderId {
  return provider === 'claude' || provider === 'codex' || provider === 'agy';
}

// Drop choices the agent no longer offers and choices that match the saved default.
export function launchOptions(provider: ProviderId, defaults: AgentOptions, chosen?: AgentOptions): AgentOptions {
  const efforts: readonly string[] = agentEfforts[provider];
  const effort = separateEffort(provider) ? chosen?.effort : '';
  return {
    model: chosen?.model && chosen.model !== defaults.model ? chosen.model : '',
    effort: effort && effort !== defaults.effort && efforts.includes(effort) ? effort : '',
  };
}

/** Compact human summary for a pipeline task's configured model/effort override or default. */
export function modelOptionSummary(
  provider: ProviderId,
  defaults: AgentOptions,
  chosen?: AgentOptions
): { model: string; effort: string; summary: string; hasOverride: boolean } {
  const showEffort = separateEffort(provider);
  const model = chosen?.model || defaults.model || '';
  const level = showEffort ? chosen?.effort || defaults.effort || '' : '';
  const effort = level ? effortLabel(level) : '';
  const modelText = model || uiText('Default model');
  const summary = showEffort && effort ? `${modelText} · ${effort}` : modelText;
  const hasOverride = Boolean(
    (chosen?.model && chosen.model !== defaults.model) ||
      (showEffort && chosen?.effort && chosen.effort !== defaults.effort)
  );
  return { model, effort, summary, hasOverride };
}

type OptionEntry = {
  value: string;
  raw: string;
  label: string;
  saved: boolean;
  isCliDefault: boolean;
};

// The saved default comes first and selects ''. A blank default is the CLI's own choice.
function buildItems(saved: string, choices: readonly string[], label: (value: string) => string): OptionEntry[] {
  return [...new Set([saved, ...choices.filter(Boolean)])].map((choice) => ({
    value: choice === saved ? '' : choice,
    raw: choice,
    label: choice ? label(choice) : uiText('CLI default'),
    saved: !!choice && choice === saved,
    isCliDefault: !choice,
  }));
}

// A blank launch choice follows System defaults. In chat the CLI owns blank
// fields, so show its last report without turning that report into an override.
export function LaunchModelMenu({
  provider,
  defaults,
  models,
  value,
  reported,
  disabled,
  variant = 'quiet',
  showAgentGlyph = true,
  fullWidth = false,
  align = 'end',
  onChange,
}: {
  provider: ProviderId;
  defaults: AgentOptions;
  models: string[];
  value: AgentOptions;
  reported?: Partial<AgentOptions>;
  disabled?: boolean;
  variant?: 'quiet' | 'control';
  showAgentGlyph?: boolean;
  fullWidth?: boolean;
  align?: 'start' | 'end' | 'center';
  onChange: (next: AgentOptions) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [dialog, setDialog] = useState<HTMLDialogElement | null>(null);

  const attachTrigger = useCallback((node: HTMLButtonElement | null) => {
    if (node) setDialog(node.closest('dialog'));
  }, []);

  const effort = separateEffort(provider);
  const model =
    value.model ||
    reported?.model ||
    defaults.model ||
    (reported ? uiText('CLI default model') : 'Default model');
  const level = value.effort || reported?.effort || defaults.effort;
  const effortText = level ? effortLabel(level) : reported ? uiText('Default effort') : '';
  const summary = effort && effortText ? model + ' · ' + effortText : model;
  const hasOverride = Boolean(value.model || (effort && value.effort));

  const allModels = useMemo(
    () => buildItems(defaults.model, [...models, value.model], (id) => id),
    [defaults.model, models, value.model]
  );

  const allEfforts = useMemo(
    () => buildItems(defaults.effort, agentEfforts[provider], effortLabel),
    [defaults.effort, provider]
  );

  const trimmedQuery = query.trim();
  const filteredModels = useMemo(() => {
    if (!trimmedQuery) return allModels;
    const q = trimmedQuery.toLowerCase();
    return allModels.filter(
      (item) => item.label.toLowerCase().includes(q) || item.raw.toLowerCase().includes(q)
    );
  }, [allModels, trimmedQuery]);

  const canUseCustomModel =
    trimmedQuery.length > 0 &&
    VALID_CUSTOM_MODEL.test(trimmedQuery) &&
    !allModels.some((item) => item.raw.toLowerCase() === trimmedQuery.toLowerCase());

  const selectModel = (nextModelValue: string) => {
    onChange({ model: nextModelValue, effort: effort ? value.effort : '' });
    setQuery('');
    if (!effort) setOpen(false);
  };

  const applyCustomModel = () => {
    if (!canUseCustomModel) return;
    const nextVal = trimmedQuery === defaults.model ? '' : trimmedQuery;
    onChange({ model: nextVal, effort: effort ? value.effort : '' });
    setQuery('');
    if (!effort) setOpen(false);
  };

  const triggerClass = [
    'composer-model-trigger',
    variant === 'control' ? 'model-trigger-control' : '',
    fullWidth ? 'model-trigger-full' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <Popover.Root
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (!nextOpen) setQuery('');
      }}
    >
      <Popover.Trigger
        ref={attachTrigger}
        className={triggerClass}
        data-override={hasOverride || undefined}
        disabled={disabled}
        aria-label={
          agentNames[provider] + ' model' + (effort ? ' and effort' : '') + ', currently ' + summary
        }
        title={reported ? summary : 'Model' + (effort ? ' and effort' : '') + ' for this run'}
      >
        {showAgentGlyph && <ProviderGlyph provider={provider} size={13} tinted />}
        <span className="composer-model-label">{summary}</span>
        {effort && level && <EffortGauge level={level} size={11.5} className="composer-effort-gauge" />}
        <ChevronDown size={12} className="composer-model-chevron" aria-hidden="true" />
      </Popover.Trigger>
      <Popover.Portal container={dialog ?? undefined}>
        <Popover.Positioner
          className="ui-positioner"
          align={align}
          sideOffset={6}
          collisionPadding={10}
        >
          <Popover.Popup className="model-menu" aria-label={agentNames[provider] + ' model'}>
            <header className="model-menu-header">
              <div className="model-menu-identity">
                <ProviderTag provider={provider} />
                <Popover.Title className="model-menu-title">
                  {effort ? uiText('Model & effort') : uiText('Model')}
                </Popover.Title>
              </div>
              {hasOverride ? (
                <button
                  type="button"
                  className="model-menu-reset"
                  onClick={() => onChange({ model: '', effort: '' })}
                >
                  <RotateCcw size={11} aria-hidden="true" />
                  {uiText('Reset')}
                </button>
              ) : (
                <span className="model-menu-badge">{uiText('Default')}</span>
              )}
            </header>

            <div className="model-menu-search">
              <Search size={13} aria-hidden="true" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    if (canUseCustomModel) applyCustomModel();
                    else if (filteredModels.length === 1) selectModel(filteredModels[0].value);
                  }
                }}
                aria-label={uiText('Filter or enter custom model ID')}
                placeholder={uiText('Filter or enter model ID…')}
                spellCheck={false}
              />
            </div>

            <div className="model-menu-section">
              <div className="model-menu-label">{uiText('Model')}</div>
              <div
                className="model-menu-list"
                role="radiogroup"
                aria-label={uiText('Model')}
              >
                {filteredModels.map((option) => {
                  const checked = option.value === value.model;
                  return (
                    <button
                      key={option.raw || '__cli_default__'}
                      type="button"
                      role="radio"
                      aria-checked={checked}
                      data-checked={checked || undefined}
                      className="model-menu-item"
                      onClick={() => selectModel(option.value)}
                    >
                      <span
                        className={
                          option.isCliDefault ? 'model-menu-name' : 'model-menu-name mono'
                        }
                      >
                        {option.label}
                      </span>
                      {option.saved && !option.isCliDefault && (
                        <small className="model-menu-pill">{uiText('Default')}</small>
                      )}
                      {option.saved && option.isCliDefault && (
                        <small className="model-menu-pill">{uiText('Saved')}</small>
                      )}
                      <span className="model-menu-check" data-checked={checked || undefined}>
                        <Check size={13.5} aria-hidden="true" />
                      </span>
                    </button>
                  );
                })}
                {canUseCustomModel && (
                  <button
                    type="button"
                    className="model-menu-item model-menu-custom"
                    onClick={applyCustomModel}
                  >
                    <Plus size={13} aria-hidden="true" />
                    <span className="model-menu-name mono">{trimmedQuery}</span>
                    <small className="model-menu-pill">{uiText('Custom ID')}</small>
                  </button>
                )}
                {!filteredModels.length && !canUseCustomModel && (
                  <div className="model-menu-empty">
                    {trimmedQuery
                      ? uiText('Enter a valid model ID (letters, digits, ., _, :, /, -)')
                      : uiText('No models listed')}
                  </div>
                )}
              </div>
            </div>

            {effort && (
              <div className="model-menu-section model-effort-section">
                <div className="model-menu-label">
                  <span>{uiText('Effort')}</span>
                  {level && <span className="model-effort-active">{effortLabel(level)}</span>}
                </div>
                <div
                  className="model-effort-grid"
                  role="radiogroup"
                  aria-label={uiText('Effort')}
                >
                  {allEfforts.map((option) => {
                    const checked = option.value === value.effort;
                    return (
                      <button
                        key={option.raw || '__cli_default_effort__'}
                        type="button"
                        role="radio"
                        aria-checked={checked}
                        data-checked={checked || undefined}
                        className="model-effort-chip"
                        title={
                          option.saved && !option.isCliDefault
                            ? `${option.label} (${uiText('Default')})`
                            : option.label
                        }
                        onClick={() => onChange({ ...value, effort: option.value })}
                      >
                        <EffortGauge level={option.raw || defaults.effort} size={11.5} />
                        <span>{option.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/**
 * Unified Agent + Model + Effort selector for Pipelines (Stage Inspector, Judge Gate,
 * Synthesizer / Reviser, Second Opinion, and Solo Fallback).
 */
export function PipelineAgentModelPicker<P extends RunProvider | PipelineTaskProvider = RunProvider>({
  label,
  provider,
  providerChoices,
  agentDefaults,
  agentModels,
  options,
  disabled,
  layout = 'inline',
  onProviderChange,
  onOptionsChange,
}: {
  label: string;
  provider: P;
  providerChoices?: readonly Choice<P>[];
  agentDefaults?: AgentDefaults;
  agentModels?: Partial<Record<ProviderId, string[]>>;
  options?: AgentOptions;
  disabled?: boolean;
  layout?: 'inline' | 'stacked';
  onProviderChange: (provider: P) => void;
  onOptionsChange: (next: AgentOptions) => void;
}) {
  const choices = (providerChoices ?? (defaultAgentChoices as unknown as readonly Choice<P>[]));
  const builtIn = isBuiltInProvider(provider) ? provider : undefined;
  const savedDefaults = builtIn
    ? agentDefaults?.[builtIn] ?? initialAgents[builtIn]
    : undefined;
  const models = builtIn ? agentModels?.[builtIn] ?? [] : [];
  const currentOptions = options ?? { model: '', effort: '' };

  if (layout === 'stacked') {
    return (
      <div className="pipeline-agent-stack">
        <Picker
          className="compact-select pipeline-agent-select-full"
          label={label}
          disabled={disabled}
          value={provider}
          onChange={(next) => {
            onProviderChange(next);
            if (next !== provider) {
              const nextBuiltIn = isBuiltInProvider(next) ? next : undefined;
              const nextDefaults = nextBuiltIn
                ? agentDefaults?.[nextBuiltIn] ?? initialAgents[nextBuiltIn]
                : undefined;
              onOptionsChange(
                nextBuiltIn && nextDefaults
                  ? launchOptions(nextBuiltIn, nextDefaults, undefined)
                  : { model: '', effort: '' }
              );
            }
          }}
          options={choices}
        />
        {builtIn && savedDefaults && !isAcp(builtIn) && (
          <LaunchModelMenu
            provider={builtIn}
            defaults={savedDefaults}
            models={models}
            value={currentOptions}
            disabled={disabled}
            variant="control"
            showAgentGlyph={false}
            fullWidth
            align="start"
            onChange={(next) => onOptionsChange(launchOptions(builtIn, savedDefaults, next))}
          />
        )}
      </div>
    );
  }

  return (
    <div
      className="pipeline-agent-control"
      data-has-model={Boolean(builtIn && savedDefaults) || undefined}
    >
      <Picker
        className="compact-select pipeline-agent-part"
        label={label}
        disabled={disabled}
        value={provider}
        onChange={(next) => {
          onProviderChange(next);
          if (next !== provider) {
            onOptionsChange({ model: '', effort: '' });
          }
        }}
        options={choices}
      />
      {builtIn && savedDefaults && !isAcp(builtIn) && (
        <LaunchModelMenu
          provider={builtIn}
          defaults={savedDefaults}
          models={models}
          value={currentOptions}
          disabled={disabled}
          variant="control"
          showAgentGlyph={false}
          align="end"
          onChange={(next) => onOptionsChange(launchOptions(builtIn, savedDefaults, next))}
        />
      )}
    </div>
  );
}
