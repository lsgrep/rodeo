import React from 'react';
import { Menu } from '@base-ui/react/menu';
import { Check, ChevronDown } from 'lucide-react';
import { agentEfforts, agentNames, type AgentOptions, type ProviderId } from '@rodeo/protocol';

export const effortLabel = (level: string) =>
  level === 'xhigh' ? 'Extra high' : level[0].toUpperCase() + level.slice(1);

// Antigravity model IDs already name their effort, such as gemini-4-neon-high.
export const separateEffort = (provider: ProviderId) => provider !== 'agy';

// Drop choices the agent no longer offers and choices that match the saved default.
export function launchOptions(provider: ProviderId, defaults: AgentOptions, chosen?: AgentOptions): AgentOptions {
  const efforts: readonly string[] = agentEfforts[provider];
  const effort = separateEffort(provider) ? chosen?.effort : '';
  return {
    model: chosen?.model && chosen.model !== defaults.model ? chosen.model : '',
    effort: effort && effort !== defaults.effort && efforts.includes(effort) ? effort : '',
  };
}

// The saved default comes first and selects ''. A blank default is the CLI's own choice.
function items(saved: string, choices: readonly string[], label: (value: string) => string) {
  return [...new Set([saved, ...choices.filter(Boolean)])].map((choice) => ({
    value: choice === saved ? '' : choice,
    label: choice ? label(choice) : 'CLI default',
    saved: !!choice && choice === saved,
  }));
}

function Choices({
  title,
  value,
  options,
  onChange,
}: {
  title: string;
  value: string;
  options: ReturnType<typeof items>;
  onChange: (value: string) => void;
}) {
  return (
    <Menu.Group>
      <Menu.GroupLabel className="model-menu-label">{title}</Menu.GroupLabel>
      <Menu.RadioGroup value={value} onValueChange={onChange}>
        {options.map((option) => (
          <Menu.RadioItem key={option.value} value={option.value} label={option.label} closeOnClick className="model-menu-item">
            <span className="model-menu-name">{option.label}</span>
            {option.saved && <small>Default</small>}
            <Menu.RadioItemIndicator keepMounted className="model-menu-check">
              <Check size={14} />
            </Menu.RadioItemIndicator>
          </Menu.RadioItem>
        ))}
      </Menu.RadioGroup>
    </Menu.Group>
  );
}

// Blank launch choices use System defaults. In chat, display the CLI's last
// report for blank fields without turning that report into an override.
export function LaunchModelMenu({
  provider,
  defaults,
  models,
  value,
  reported,
  disabled,
  onChange,
}: {
  provider: ProviderId;
  defaults: AgentOptions;
  models: string[];
  value: AgentOptions;
  reported?: Partial<AgentOptions>;
  disabled?: boolean;
  onChange: (next: AgentOptions) => void;
}) {
  const effort = separateEffort(provider);
  const model = value.model || reported?.model || defaults.model || (reported ? 'CLI default model' : 'Default model');
  const level = value.effort || reported?.effort || defaults.effort;
  const effortText = level ? effortLabel(level) : reported ? 'Default effort' : '';
  const summary = effort && effortText ? model + ' · ' + effortText : model;
  return (
    <Menu.Root>
      <Menu.Trigger
        className="composer-model-trigger"
        disabled={disabled}
        aria-label={agentNames[provider] + ' model' + (effort ? ' and effort' : '') + ', currently ' + summary}
        title={reported ? summary : 'Model' + (effort ? ' and effort' : '') + ' for this run'}
      >
        {reported ? <><span>{model}</span>{effort && ' · ' + effortText}</> : summary}
        <ChevronDown size={12} aria-hidden="true" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner className="ui-positioner" align="end" sideOffset={6} collisionPadding={10}>
          <Menu.Popup className="model-menu" aria-label={agentNames[provider] + ' model'}>
            <Choices
              title="Model"
              value={value.model}
              options={items(defaults.model, [...models, value.model], (id) => id)}
              onChange={(next) => onChange({ model: next, effort: effort ? value.effort : '' })}
            />
            {effort && (
              <Choices
                title="Effort"
                value={value.effort}
                options={items(defaults.effort, agentEfforts[provider], effortLabel)}
                onChange={(next) => onChange({ ...value, effort: next })}
              />
            )}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
