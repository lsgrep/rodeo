import { uiText } from '../workspaceText';
import { api } from '../api';
import { lazyWithRecovery } from '../chunkRecovery';
import { Picker } from '../components/Controls';
import { RunMetricLog } from '../components/GoalMetricsPanel';
import type { GoalViews } from '../goalViews';

const GoalTree = lazyWithRecovery(async () => ({ default: (await import('../components/GoalsWorkspace')).GoalTree }));
const GoalsWorkspace = lazyWithRecovery(async () => ({ default: (await import('../components/GoalsWorkspace')).GoalsWorkspace }));

export const goalViews: GoalViews = {
  Tree: GoalTree,
  Metrics: RunMetricLog,
  Page(props) {
    return <GoalsWorkspace key={props.project + '-' + (props.goalId ?? '')} {...props} />;
  },
  Link({ run, goals, refresh, toast }) {
    return (
      <div className="card">
        <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 8 }}>
          {uiText('Goal Link')}</div>
        <Picker
          value={run.goalId || ''}
          onChange={async (next) => {
            const gid = next || null;
            await api.assignRunGoal(run.id, gid);
            await refresh();
            toast(gid ? uiText('Linked Run to Goal ledger') : uiText('Cleared Goal link'));
          }}
          label={uiText('Run goal')}
          options={[
            { value: '', label: uiText('No goal') },
            ...goals.filter((g) => g.projectId === run.projectId).map((g) => ({ value: g.id, label: g.title })),
          ]}
        />
        <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 7 }}>
          {uiText('Works for terminal-discovered CLI sessions too — keeps every related instruction under one Goal.')}</div>
      </div>
    );
  },
};
