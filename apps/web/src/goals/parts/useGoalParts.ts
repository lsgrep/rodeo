import { useCallback, useEffect, useState } from 'react';
import type {
  ClaimRunSummary,
  FlowTrackRecord,
  GoalPartsCommand,
  GoalPartsLive,
  GoalPartsSummary,
  GoalPartsView,
} from '@rodeo/protocol';
import { api } from '../../api';

const every = 3000;

// Answers can arrive out of order. Keep the newest record, and start over when
// the goal was divided anew.
export const newer = (before: GoalPartsView | undefined, next: GoalPartsView) =>
  before && before.startedAt === next.startedAt && before.revision > next.revision ? before : next;

// What the running agents are doing changes all the time and is not part of the
// record, so it is read on its own while somebody looks.
function useLive(goalId: string, running: boolean) {
  const [live, setLive] = useState<GoalPartsLive>({});
  useEffect(() => {
    if (!running) return;
    const request = new AbortController();
    let inFlight = false;
    const read = () => {
      if (inFlight || document.visibilityState !== 'visible') return;
      inFlight = true;
      api.goalPartsLive(goalId, request.signal).then(
        (next) => {
          inFlight = false;
          setLive(next);
        },
        () => {
          inFlight = false;
        }
      );
    };
    read();
    const timer = setInterval(read, every);
    return () => {
      clearInterval(timer);
      request.abort();
    };
  }, [goalId, running]);
  return live;
}

export function useGoalParts(goalId: string, summary: GoalPartsSummary | undefined, refresh: () => Promise<void>) {
  const [view, setView] = useState<GoalPartsView>();
  const [selectedRunId, setSelectedRunId] = useState<string>();
  const [history, setHistory] = useState<{ pastRuns: ClaimRunSummary[]; trackRecords: FlowTrackRecord[] }>();
  const [error, setError] = useState('');
  const [sending, setSending] = useState<GoalPartsCommand['action']>();
  const [attempt, setAttempt] = useState(0);
  const exists = !!summary;
  const revision = summary?.revision;

  const [recentlyArchived, setRecentlyArchived] = useState(false);

  useEffect(() => {
    setSelectedRunId(undefined);
    setRecentlyArchived(false);
  }, [goalId]);

  useEffect(() => {
    if (!exists && !selectedRunId) {
      setView(undefined);
      const request = new AbortController();
      api.goalPartsHistory(goalId, request.signal).then(
        (data) => {
          if (!request.signal.aborted) setHistory(data);
        },
        () => {}
      );
      return () => request.abort();
    }
    const request = new AbortController();
    api.goalParts(goalId, request.signal, selectedRunId).then(
      (next) => {
        setView((before) => (selectedRunId ? next : newer(before, next)));
        setError('');
      },
      (reason: Error) => {
        if (!request.signal.aborted) setError(reason.message);
      }
    );
    return () => request.abort();
  }, [goalId, exists, revision, attempt, selectedRunId]);

  const send = useCallback(
    async (command: GoalPartsCommand) => {
      setSending(command.action);
      setError('');
      try {
        const next = await api.sendGoalParts(goalId, command);
        if (command.action === 'archive') {
          setSelectedRunId(undefined);
          setRecentlyArchived(true);
        } else if (command.action === 'remove') {
          setSelectedRunId(undefined);
          setRecentlyArchived(false);
        } else if (command.action === 'build') {
          setRecentlyArchived(false);
        }
        setView('ok' in next ? undefined : (before) => newer(before, next));
        await refresh();
        return true;
      } catch (reason) {
        setError((reason as Error).message);
        return false;
      } finally {
        setSending(undefined);
      }
    },
    [goalId, refresh]
  );
  const live = useLive(goalId, !!view?.working && !selectedRunId);
  return {
    view,
    live,
    error,
    sending,
    send,
    retry: () => setAttempt((n) => n + 1),
    history,
    selectedRunId,
    selectRun: setSelectedRunId,
    hasClaimHistory: recentlyArchived || !!(history?.pastRuns.length || selectedRunId),
  };
}

export interface GoalPartsState {
  view?: GoalPartsView;
  live: GoalPartsLive;
  error: string;
  sending?: GoalPartsCommand['action'];
  send: (command: GoalPartsCommand) => Promise<boolean>;
  retry: () => void;
  history?: { pastRuns: ClaimRunSummary[]; trackRecords: FlowTrackRecord[] };
  selectedRunId?: string;
  selectRun?: (runId?: string) => void;
  hasClaimHistory?: boolean;
}
