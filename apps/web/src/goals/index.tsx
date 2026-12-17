import { api } from '../api';
import { Picker } from '../components/Controls';
import { RunMetricLog } from '../components/GoalMetricsPanel';
import { GoalResults } from '../components/GoalResults';
import { GoalTree, GoalsWorkspace } from '../components/GoalsWorkspace';
import { Problems } from '../components/Problems';
import type { GoalViews } from '../goalViews';

export const goalViews: GoalViews = {
  Tree: GoalTree,
  Metrics: RunMetricLog,
  Page(props) {
    const { view, problemId, snapshot, project, openProblem, refresh, openRun, progress } = props;
    if (view === 'results' && problemId) {
      return (
        <GoalResults key={problemId.split('/')[0]} snapshot={snapshot} selected={problemId}
          openGoal={props.openGoal} openProblem={openProblem} refresh={refresh} />
      );
    }
    if (view === 'problems' && problemId) {
      return (
        <Problems snapshot={snapshot} project={project} selected={problemId} select={openProblem}
          openRun={openRun} refresh={refresh} progress={progress} />
      );
    }
    return <GoalsWorkspace key={project + '-' + (props.goalId ?? '')} {...props} />;
  },
  Link({ run, goals, refresh, toast }) {
    return (
      <div className="card">
        <div style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 8 }}>
          Goal Link
        </div>
        <Picker
          value={run.goalId || ''}
          onChange={async (next) => {
            const gid = next || null;
            await api.assignRunGoal(run.id, gid);
            await refresh();
            toast(gid ? 'Linked Run to Goal ledger' : 'Cleared Goal link');
          }}
          label="Run goal"
          options={[
            { value: '', label: 'No goal' },
            ...goals.filter((g) => g.projectId === run.projectId).map((g) => ({ value: g.id, label: g.title })),
          ]}
        />
        <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 7 }}>
          Works for terminal-discovered CLI sessions too — keeps every related instruction under one Goal.
        </div>
      </div>
    );
  },
};
