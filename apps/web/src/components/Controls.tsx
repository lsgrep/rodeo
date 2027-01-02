import { uiText } from '../workspaceText';
import React, { useCallback, useState, type ReactNode } from 'react';
import { Select, SelectTrigger, SelectContent, SelectItem } from './ui/select';
import {
  Combobox,
  ComboboxSearch,
  ComboboxTrigger,
  ComboboxContent,
  ComboboxItem,
  ComboboxEmpty,
  ComboboxList,
} from './ui/combobox';
import { Switch } from './ui/switch';
import { Checkbox } from './ui/checkbox';
import { ToggleGroupItem, ToggleGroup } from './ui/toggle-group';
import { Search } from 'lucide-react';
import { agentNames, acpUnavailable, agentName, type AcpAgent, type RunProvider, type ProviderId, type Project } from '@rodeo/protocol';
import { ProjectEmblemIcon, ProviderGlyph, RodeoIcon } from './Icons';

export type Choice<T extends string = string> = {
  value: T;
  label: string;
  icon?: ReactNode;
  detail?: string;
  group?: string;
  disabled?: boolean;
};

interface ChoiceProps<T extends string> {
  label: string;
  value: T;
  options: readonly Choice<T>[];
  onChange: (value: T) => void;
  className?: string;
}

export const agentOptions = (Object.keys(agentNames) as ProviderId[]).map((value) => ({
  value,
  label: agentNames[value],
  icon: <ProviderGlyph provider={value} size={14} tinted />,
}));

export function acpOptions(agents: AcpAgent[] = [], images = false): Choice<RunProvider>[] {
  return agents.map(agent => {
    const reason = acpUnavailable(agent, images);
    return {
      value: agent.id, label: agentName(agent.id), disabled: !!reason,
      detail: reason || (agent.autonomyMode === 'supervised' ? 'Ask in Inbox' : 'Autonomous'),
      icon: <ProviderGlyph provider={agent.id} size={14} tinted />,
    };
  });
}

export const gateOptions = [
  {
    value: 'auto',
    get label() { return uiText('Direct run'); },
    icon: <RodeoIcon name="run" size={14} />,
    get detail() { return uiText('Run without an inbox review.'); },
  },
  {
    value: 'plan_inbox',
    get label() { return uiText('Review plan'); },
    icon: <RodeoIcon name="pauseGate" size={14} />,
    get detail() { return uiText('Pause for plan approval in Inbox.'); },
  },
  {
    value: 'worktree_inbox',
    get label() { return uiText('Review diff'); },
    icon: <RodeoIcon name="diff" size={14} />,
    get detail() { return uiText('Send the resulting diff to Inbox.'); },
  },
] as const;
export const workspaceOptions = [
  { value: 'worktree', get label() { return uiText('Isolated worktree'); }, icon: <RodeoIcon name="branch" size={14} /> },
  { value: 'in-place', get label() { return uiText('In place'); }, icon: <RodeoIcon name="project" size={14} /> },
] as const;

export function projectOptions(projects: Project[]): Choice[] {
  return projects.map(({ id, name, emblem, icon }) => ({
    value: id,
    label: name,
    icon: <ProjectEmblemIcon emblem={emblem} icon={icon} size={14} />,
  }));
}

function OptionContent({ option }: { option: Choice }) {
  return (
    <>
      {option.icon && (
        <span className="ui-glyph" aria-hidden>
          {option.icon}
        </span>
      )}
      <span className="ui-item-copy">
        {option.label}
        {option.detail && <small>{option.detail}</small>}
      </span>
    </>
  );
}

export function Picker<T extends string>({
  label,
  value,
  options,
  onChange,
  className = '',
  name,
  title,
  disabled,
  icon,
}: ChoiceProps<T> & {
  name?: string;
  title?: string;
  disabled?: boolean;
  icon?: ReactNode;
}) {
  // A native modal makes body-level portals inert. Keep its menu inside the dialog.
  const [dialog, setDialog] = useState<HTMLDialogElement | null>(null);
  const trigger = React.useRef<HTMLButtonElement | null>(null);
  // A choice can replace the trigger with an autofocus input (custom model).
  const finalFocus = () => trigger.current?.isConnected ?? false;
  const attach = useCallback((node: HTMLButtonElement | null) => {
    trigger.current = node;
    if (node) setDialog(node.closest('dialog'));
  }, []);
  const selected = options.find((o) => o.value === value);
  const triggerIcon = selected?.icon ?? icon;
  const triggerProps = {
    ref: attach,
    className: ('ui-picker ' + className).trim(),
    'aria-label': label,
    title: title ?? selected?.label ?? label,
  };
  const content = (
    <>
      {triggerIcon && (
        <span className="ui-glyph" aria-hidden>
          {triggerIcon}
        </span>
      )}
      <span className="ui-value">{selected?.label ?? label}</span>
    </>
  );
  const common = { name, disabled: disabled || !options.length };
  if (options.length > 8) {
    return (
      <Combobox<Choice<T>>
        {...common}
        items={options}
        value={selected ?? null}
        isItemEqualToValue={(a, b) => a.value === b.value}
        itemToStringValue={(o) => o.value}
        itemToStringLabel={(o) => o.label}
        onValueChange={(o) => {
          if (o) onChange(o.value);
        }}
        autoHighlight
      >
        <ComboboxTrigger {...triggerProps}>{content}</ComboboxTrigger>
        <ComboboxContent
          finalFocus={finalFocus}
          container={dialog ?? undefined}
          align="start"
          className="ui-popup"
        >
          <div className="ui-search">
            <Search size={14} />
            <ComboboxSearch aria-label={'Search ' + label} placeholder={uiText('Search…')} />
          </div>
          <ComboboxEmpty className="ui-empty">{uiText('No matches')}</ComboboxEmpty>
          <ComboboxList className="ui-options" aria-label={label}>
            {(option: Choice<T>) => (
              <ComboboxItem className="ui-item" key={option.value} value={option} disabled={option.disabled}>
                <OptionContent option={option} />
              </ComboboxItem>
            )}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
    );
  }
  return (
    <Select<T>
      {...common}
      items={options}
      value={value}
      onValueChange={(next) => {
        if (next !== null) onChange(next);
      }}
    >
      <SelectTrigger {...triggerProps}>{content}</SelectTrigger>
      <SelectContent
        finalFocus={finalFocus}
        container={dialog ?? undefined}
        align="start"
        className="ui-popup"
        alignItemWithTrigger={false}
      >
        {options.map((option, i) => (
          <React.Fragment key={option.value}>
            {option.group && options[i - 1]?.group !== option.group && (
              <div className="ui-group">{option.group}</div>
            )}
            <SelectItem value={option.value} label={option.label} className="ui-item" disabled={option.disabled}>
              <OptionContent option={option} />
            </SelectItem>
          </React.Fragment>
        ))}
      </SelectContent>
    </Select>
  );
}

export function Segments<T extends string>({
  label,
  value,
  options,
  onChange,
  className = '',
}: ChoiceProps<T>) {
  return (
    <ToggleGroup
      aria-label={label}
      className={('segmented ' + className).trim()}
      value={[value]}
      onValueChange={([next]) => {
        const option = options.find((o) => o.value === next);
        if (option) onChange(option.value);
      }}
    >
      {options.map((option) => (
        <ToggleGroupItem key={option.value} value={option.value} className="seg-btn">
          {option.icon}
          {option.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

type BinaryProps = {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  name?: string;
};

export function Toggle({ label, checked, onChange, disabled, name }: BinaryProps) {
  return (
    <Switch
      className="ui-switch"
      aria-label={label}
      checked={checked}
      disabled={disabled}
      name={name}
      onCheckedChange={onChange}
    />
  );
}

export function TickBox({ label, checked, onChange, disabled, name }: BinaryProps) {
  return (
    <Checkbox
      className="ui-checkbox"
      aria-label={label}
      checked={checked}
      disabled={disabled}
      name={name}
      onCheckedChange={onChange}
    />
  );
}
