import { useEffect, useState } from 'react';
import type { Goal, GoalCheck, GoalGraph, GoalResult, WorkSummary } from '@rodeo/protocol';
import { api } from '../api';

// Refetch when the dashboard shows new work, a new move or a new result.
export function graphRevision(
  goal: Goal,
  check: GoalCheck | undefined,
  items: Pick<WorkSummary, 'id' | 'revision'>[],
  results: Pick<GoalResult, 'id'>[]
) {
  const cycle = check?.cycles?.[0];
  return JSON.stringify([
    goal.updatedAt,
    cycle?.at,
    cycle?.decisions?.length,
    cycle?.traceRevision,
    cycle?.events.length,
    check?.finishedAt,
    items.map((p) => [p.id, p.revision]),
    results.map((r) => r.id),
  ]);
}

// The graph is read on demand: every run in summary, plus one run in full.
export function useGoalGraph(goalId: string, runId: string | undefined, revision: string) {
  const [saved, setSaved] = useState<{ runId?: string; graph: GoalGraph }>();
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    setError(false);
    api.goalGraph(goalId, request.signal, runId).then(
      (data) => {
        if (!request.signal.aborted) setSaved({ runId, graph: data });
      },
      () => {
        if (!request.signal.aborted) setError(true);
      }
    );
    return () => request.abort();
  }, [goalId, revision, attempt, runId]);
  return {
    graph: saved?.graph.goalId === goalId && saved.runId === runId ? saved.graph : undefined,
    error,
    retry: () => setAttempt((n) => n + 1),
  };
}
