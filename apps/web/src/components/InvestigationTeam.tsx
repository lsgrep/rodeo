import { Check } from 'lucide-react';
import { investigators, agentNames, type Investigator, type DashboardSnapshot } from '@rodeo/protocol';
import { Picker, Segments } from './Controls';
import { ProviderGlyph, ProviderTag } from './Icons';

export type AgentInventory = Pick<DashboardSnapshot, 'runtimes' | 'agentDefaults'>;
type Props = AgentInventory & {
  team: Investigator[];
  reviewer?: Investigator;
  chooseTeam: (agents: Investigator[]) => void;
  chooseReviewer: (agent?: Investigator) => void;
  partial: boolean;
  proposalsOnly: boolean;
  toggleReview?: (value: boolean) => void;
};

export function InvestigationTeam({
  runtimes,
  agentDefaults,
  team,
  reviewer,
  chooseTeam,
  chooseReviewer,
  partial,
  proposalsOnly,
  toggleReview,
}: Props) {
  const available = investigators.filter((id) => (runtimes[id]?.vmAuthConfigured ?? runtimes[id]?.installed));
  return (
    <>
      {!partial && (
        <fieldset className="iv-team">
          <legend>Proposal agents</legend>
          {investigators.map((id) => {
            const selected = team.includes(id);
            const installed = (runtimes[id]?.vmAuthConfigured ?? runtimes[id]?.installed);
            return (
              <button
                key={id}
                type="button"
                aria-label={agentNames[id]}
                aria-pressed={selected}
                disabled={!installed && !selected}
                onClick={() => chooseTeam(selected ? team.filter((x) => x !== id) : [...team, id])}
              >
                <ProviderTag provider={id} />
                <small>{installed ? agentDefaults?.[id]?.model || 'CLI default' : 'VM login needed'}</small>
                <span>{selected && <Check size={13} />}</span>
              </button>
            );
          })}
          {!team.length && (
            <small>
              {available.length ? 'Select at least one agent.' : 'No supported agents detected.'}
            </small>
          )}
        </fieldset>
      )}
      {toggleReview && (
        <Segments<'full' | 'propose'>
          label="Run through"
          options={[
            { value: 'full', label: 'Include review' },
            { value: 'propose', label: 'Proposals only' },
          ]}
          value={proposalsOnly ? 'propose' : 'full'}
          onChange={(v) => toggleReview(v === 'propose')}
        />
      )}
      {!proposalsOnly && (
        <div className="iv-reviewer">
          <b>Reviewer</b>
          <Picker<Investigator | 'auto'>
            label="Reviewer"
            value={reviewer ?? 'auto'}
            options={[
              { value: 'auto', label: 'Automatic', detail: 'First successful agent in the team' },
              ...available.map((id) => ({
                value: id,
                label: agentNames[id],
                icon: <ProviderGlyph provider={id} size={14} tinted />,
                detail: agentDefaults?.[id]?.model || 'CLI default',
              })),
            ]}
            onChange={(value) => chooseReviewer(value === 'auto' ? undefined : value)}
          />
          <small>Reviews anonymous proposals in a fresh session.</small>
        </div>
      )}
    </>
  );
}
