import { Dictation } from './components/Dictation';

import { SidebarBuild } from './components/BuildFooter';
import { AgentLibrary } from './components/AgentLibrary';
import { MemoryLibrary, SaveFromRun, useRecall } from './components/Memory';
import { getDesktopBridge, isDesktopApp } from './desktop';
import { WorkspaceAppearance } from './components/WorkspaceLanguage';
import { ReadySoundMenu } from './components/ReadySoundMenu';
import { playReadySound, unlockReadySound } from './readySound';
import { Briefings } from './components/Briefings';
import { uiText } from './workspaceText';
import type { GoalViews } from './goalViews';
import { cardRoute, goalRoute, machineId, navigateSpa, referenceHref, routineFor, shouldInterceptNavigation, workspacePage } from './routing';
import { MachineStatus } from './components/MachineStatus';
import { WorkspaceSearch, matchComposerFocusShortcut, recentLimit, shortcutKey, type WorkspaceDestination } from './components/WorkspaceSearch';
import { SessionCost } from './components/SessionCost';
import { SessionTicket, TicketAnchor } from './components/SessionTicket';
import { RunWorkspace } from './components/RunWorkspace';
import { ActionButton, Button } from './components/ui/button';
import { LoadingScene, Orbit, WorkMark, RunActivity, RunWave, runActivity } from './components/ActivityMotion';
import { UpgradeMentions } from './components/UpgradeMentions';
import { useLaunchMentions } from './components/useLaunchMentions';
import { FileDropZone, messageAttachments, preventFileNavigation } from './components/LaunchImages';
import { type MessageDrafts, useMessageDraft } from './components/messageDrafts';
import { RunActions, SoloCommands } from './components/SoloCommands';
import { RunComposer } from './components/RunComposer';
import { RunListItem, runOriginTag, sidebarRunRows } from './components/RunListItem';
import { ProjectWorktreeButton } from './components/ProjectWorktrees';
import { ProjectSuggestions } from './components/ProjectSuggestions';
import { ProjectRepositories, useProjectVcs } from './components/ProjectRepositories';
import { AppsNav } from './components/AppsNav';
import { GithubAvatar, WorkItemsPage, workItemPrompt } from './components/WorkItemsPage';
import { githubIssueGroups, isActiveWorkItem, projectForWorkItem } from './githubIssues';
import { ticketSearchText, workApps, workPageId, workQueueEntries } from './workQueue';
import { Input } from './components/ui/input';
import { Picker, projectOptions, agentOptions, acpOptions, gateOptions, Segments, TickBox, workspaceOptions } from './components/Controls';
import { agentNames, isAcp, acpUnavailable, type RunProvider, initialAgents, integrationIds, isIntegrationId, isReviewSource, isReplyPlaceholder, leadingSignal } from '@rodeo/protocol';
import { LaunchModelMenu, launchOptions } from './components/LaunchOptions';
import { Routines, type RoutineFilter } from './components/Routines';
import { RoutineEditor, type RoutineTarget } from './components/RoutineEditor';
import { kindOf } from './components/routineText';
import { Fragment, Suspense, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { lazyWithRecovery } from './chunkRecovery';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Menu } from '@base-ui/react/menu';
import { ChartColumn, Gauge, PanelLeftClose, PanelLeftOpen, PanelRight, ChevronDown } from 'lucide-react';
import type {
  AutonomyMode,
  DashboardSnapshot,
  DefinitionRef,
  Goal,
  InboxItem,
  WorkItem,
  LiveRunProgress,
  Pipeline,
  Project,
  ProviderId,
  Routine,
  RoutineGateMode,
  LaunchPreferences,
  RunRecord,
  ServerWsMessage,
  ShipCommand,
  SmartShipPreview,
  SoloSession,
} from '@rodeo/protocol';
import { api, wsHub } from './api';
import { mergeFetchedSoloMessages, withLaunch, WorkspaceRefresh } from './workspaceRefresh';
import {
  ProjectEmblemIcon,
  ProviderTag,
  RodeoIcon,
  RunWord,
  type IconName,
} from './components/Icons';
import { DeleteItem } from './components/DeleteItem';
import { DefinitionEditor, type EditorTarget } from './components/DefinitionEditor';
import { Transcript, type StepExpandMode } from './components/Transcript';
import { formatRelativeAndDate } from './utils/time';

const SystemLogs = lazyWithRecovery(async () => ({ default: (await import('./components/SystemLogs')).SystemLogs }));
const SystemOverview = lazyWithRecovery(async () => ({ default: (await import('./components/SystemOverview')).SystemOverview }));
const TokenUsage = lazyWithRecovery(async () => ({ default: (await import('./components/TokenUsage')).TokenUsage }));
const IntegrationSettings = lazyWithRecovery(async () => ({ default: (await import('./components/IntegrationSettings')).IntegrationSettings }));
const SystemUpgrades = lazyWithRecovery(async () => ({ default: (await import('./components/SystemUpgrades')).SystemUpgrades }));
const WorkspaceDiff = lazyWithRecovery(async () => ({ default: (await import('./components/WorkspaceDiff')).WorkspaceDiff }));
const PtyTerminal = lazyWithRecovery(async () => ({ default: (await import('./components/PtyTerminal')).PtyTerminal }));
const PipelinesPage = lazyWithRecovery(async () => ({ default: (await import('./components/PipelinesPage')).PipelinesPage }));

const sidebarKey = 'rodeo.sidebarCollapsed';
const SYSTEM_PAGES = [
  ['system', 'Overview', <Gauge size={15} className="nav-icon" />],
  ['usage', 'Usage', <ChartColumn size={15} className="nav-icon" />],
  ['integrations', 'Integrations', <RodeoIcon name="plug" size={15} className="nav-icon" />],
  ['upgrades', 'Upgrades', <RodeoIcon name="spark" size={15} className="nav-icon" />],
  ['logs', 'Logs', <RodeoIcon name="terminal" size={15} className="nav-icon" />],
] as const;
const HASH_VIEWS = [
  ...integrationIds, 'briefings', 'briefings/archive', 'pipelines', 'routines', 'runs', 'projects', 'memory',
  ...SYSTEM_PAGES.map(([id]) => id),
] as const;
type ViewId = 'inbox' | 'goals' | (typeof HASH_VIEWS)[number];
type StudioTab = 'transcript' | 'diff' | 'tui';
function legacyPipelineIdFromRunsHash(hash: string) {
  const raw = hash.match(/^#runs\/(.+)$/)?.[1];
  if (!raw) return '';
  const decoded = decodeURIComponent(raw);
  if (decoded.startsWith('run-pipe-')) return decoded.slice('run-'.length);
  if (decoded.startsWith('pipe-')) return decoded;
  return '';
}
function viewFromHash(hash: string, hasGoals: boolean): ViewId {
  if (!hasGoals && /^#(goals|problems|actions|results)/.test(hash)) return 'inbox';
  if (/^#(goals|problems|actions|results)/.test(hash)) return 'goals';
  if (hash === '#briefings/archive') return 'briefings/archive';
  if (legacyPipelineIdFromRunsHash(hash)) return 'pipelines';
  const name = hash.slice(1).split('/')[0];
  if (name === 'token-usage') return 'usage';
  return HASH_VIEWS.find(id => id === name) ?? 'inbox';
}
function runIdFromHash(hash: string) {
  if (legacyPipelineIdFromRunsHash(hash)) return '';
  const id = hash.match(/^#runs\/(.+)$/)?.[1];
  return id ? decodeURIComponent(id) : '';
}
function pipelineIdFromHash(hash: string) {
  const legacy = legacyPipelineIdFromRunsHash(hash);
  if (legacy) return legacy;
  const id = hash.match(/^#pipelines\/(.+)$/)?.[1];
  return id ? decodeURIComponent(id) : '';
}

function LaunchElapsed() {
  const [start] = useState(Date.now);
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [start]);
  return <span role="timer" style={{ color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
    {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
  </span>;
}

export function App({ goalViews, drafts }: { goalViews?: GoalViews; drafts: MessageDrafts }) {
  const hasGoals = !!goalViews;
  const device = machineId(location.hostname);
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  useEffect(() => {
    document.title = hasGoals ? 'Rodeo — Projects, Goals, Routines & Runs' : 'Rodeo — Projects, Routines & Runs';
  }, [hasGoals]);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try {
      return window.localStorage.getItem(sidebarKey) === 'true';
    } catch {
      return false;
    }
  });
  const sidebarLabel = sidebarCollapsed ? uiText('Expand sidebar') : uiText('Collapse sidebar');
  // The rail shows icons only, so its tooltips carry the name and count.
  const railTitle = (label: string, count = 0) =>
    sidebarCollapsed ? (count > 0 ? `${label}: ${count}` : label) : undefined;
  function toggleSidebar() {
    const collapsed = !sidebarCollapsed;
    setSidebarCollapsed(collapsed);
    try {
      window.localStorage.setItem(sidebarKey, String(collapsed));
    } catch {
      // The toggle still works when browser storage is disabled.
    }
  }
  const [runsListCollapsed, setRunsListCollapsed] = useState(() => {
    try {
      return window.localStorage.getItem('rodeo.runsListCollapsed') === 'true';
    } catch {
      return false;
    }
  });
  function toggleRunsList() {
    const collapsed = !runsListCollapsed;
    setRunsListCollapsed(collapsed);
    try {
      window.localStorage.setItem('rodeo.runsListCollapsed', String(collapsed));
    } catch {
      // Ignore storage errors.
    }
  }

  const [view, setView] = useState<ViewId>(() => viewFromHash(location.hash, hasGoals));
  const [card, setCard] = useState(() => cardRoute(location.hash));
  const [activeRunId, setActiveRunId] = useState<string>(() => runIdFromHash(location.hash));
  const [activePipelineId, setActivePipelineId] = useState<string>(() => pipelineIdFromHash(location.hash));
  const inboxTab = view === 'inbox' || view === 'briefings' || view === 'briefings/archive' ? view : null;
  const inSystem = SYSTEM_PAGES.some(([id]) => id === view);
  const mainRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (inSystem && mainRef.current) mainRef.current.scrollTop = 0;
  }, [view, inSystem]);
  const [goalPath, setGoalPath] = useState<string | undefined>(() => location.hash.split('#goals/')[1]);
  const { goalId, section: goalSection, runId: engineRun, runView } = goalRoute(goalPath);
  useEffect(() => {
    if ((view === 'goals' || inboxTab) && mainRef.current) mainRef.current.scrollTop = 0;
  }, [view, goalId, inboxTab]);
  useEffect(() => {
    const navigate = () => {
      const next = viewFromHash(location.hash, hasGoals);
      const target = cardRoute(location.hash);
      setCard(target);
      if (target?.view === 'routines') {
        setRoutineFilter('all');
        setExpandedRoutineId(target.id);
        setActiveProject('all');
      }
      const runId = next === 'runs' && runIdFromHash(location.hash);
      if (runId) {
        setActiveProject('all');
        setStudioSearch('');
        setRunOriginFilter('all');
        return openRunRef.current(runId);
      }
      const pipeId = next === 'pipelines' && pipelineIdFromHash(location.hash);
      if (pipeId) {
        setActiveProject('all');
        setActivePipelineId(pipeId);
      }
      if (hasGoals && /^#(goals|problems|actions|results)/.test(location.hash)) {
        setGoalPath(location.hash.split('#goals/')[1]);
        if (location.hash !== '#goals') setActiveProject('all');
      }
      setView(next);
    };
    window.addEventListener('hashchange', navigate);
    return () => window.removeEventListener('hashchange', navigate);
  }, [hasGoals]);
  useEffect(() => {
    if (card && card.view !== view) setCard(undefined);
    const hash = view === 'goals' ? '#goals' + (goalPath ? '/' + goalPath : '')
      : view === 'pipelines' ? '#pipelines' + (activePipelineId ? '/' + encodeURIComponent(activePipelineId) : '')
      : view === 'runs' ? '#runs' + (activeRunId ? '/' + encodeURIComponent(activeRunId) : '')
      : card?.view === view ? card.hash
      : view === 'inbox' ? '' : '#' + view;
    if (location.hash === hash) return;
    const url = location.pathname + location.search + hash;
    // A new view or a new run is a new history entry, so Back returns to it.
    if (workspacePage(location.hash) !== workspacePage(hash)) window.history.pushState(null, '', url);
    else window.history.replaceState(null, '', url);
  }, [view, goalPath, activeRunId, activePipelineId, card]);
  const [activeProject, setActiveProject] = useState<string>('all');
  const [snapshotFailed, setSnapshotFailed] = useState(false);

  // Studio / Active Run state
  const [activeDetail, setActiveDetail] = useState<{ kind: 'solo'; solo: SoloSession; run?: RunRecord } | null>(null);
  const [studioTab, setStudioTab] = useState<StudioTab>('transcript');
  const [selectedTerminal, setPtyMode] = useState<'agent' | 'zsh'>('agent');
  const [ptyEpoch, setPtyEpoch] = useState<number>(0);
  const [stepExpandMode, setStepExpandMode] = useState<StepExpandMode>('compact');
  const [wideStudio, setWideStudio] = useState(false);
  // Details start closed so the session has the full width. They close again when the layout changes.
  const [showRunDetails, setShowRunDetails] = useState(false);
  useEffect(() => {
    const media = window.matchMedia('(min-width: 1450px)');
    const resize = () => {
      setWideStudio(media.matches);
      setShowRunDetails(false);
    };
    resize();
    media.addEventListener('change', resize);
    return () => media.removeEventListener('change', resize);
  }, []);
  const [changingAutonomy, setChangingAutonomy] = useState(false);
  const showTools = stepExpandMode !== 'messages';
  const [detailRequest] = useState(() => new WorkspaceRefresh());
  const touchNextRun = useRef(false);
  const [detailError, setDetailError] = useState(false);
  const [liveProgressMap, setLiveProgressMap] = useState<Record<string, LiveRunProgress>>({});
  const [transcriptHighlight, setTranscriptHighlight] = useState<string>('');
  const [studioSearch, setStudioSearch] = useState<string>('');
  const followLatest = useRef(true);
  const [showLatest, setShowLatest] = useState(false);
  const [fullHistory, setFullHistory] = useState('');
  const studioBodyRef = useRef<HTMLDivElement | null>(null);
  const lastDiskSyncStepRef = useRef<Record<string, number>>({});
  const streamClockRef = useRef(0);
  const lastStreamClockBySoloRef = useRef<Record<string, number>>({});
  const createdClockByMsgRef = useRef<Map<string, number>>(new Map());
  const pendingDeltasRef = useRef<Record<string, Record<string, string>>>({});
  const deltaRafRef = useRef<number | undefined>(undefined);

  const flushPendingDeltas = useCallback(() => {
    if (deltaRafRef.current !== undefined) {
      window.cancelAnimationFrame(deltaRafRef.current);
      deltaRafRef.current = undefined;
    }
    const batch = pendingDeltasRef.current;
    const targetIds = Object.keys(batch);
    if (!targetIds.length) return;
    pendingDeltasRef.current = {};
    setActiveDetail((prev) => {
      if (!prev) return prev;
      const byMessage = batch[prev.solo.id];
      if (!byMessage) return prev;
      return {
        ...prev,
        solo: {
          ...prev.solo,
          messages: (prev.solo.messages || []).map((m) => {
            const delta = byMessage[m.id];
            if (!delta) return m;
            return { ...m, text: (isReplyPlaceholder(m, prev.solo.worktreeSetup) ? '' : m.text) + delta };
          }),
        },
      };
    });
  }, []);
  useEffect(() => () => {
    if (deltaRafRef.current !== undefined) window.cancelAnimationFrame(deltaRafRef.current);
  }, []);

  // Inbox & Deck Quick Launch Composer
  const [dictating, setDictating] = useState(false);
  const qlDraft = useMessageDraft(drafts, 'inbox');
  const { text: qlInput, issue: qlIssue, sending: launching } = qlDraft;
  const [qlProjectId, setQlProjectId] = useState<string>('');
  const [qlMode, setQlMode] = useState<'auto' | 'solo'>('auto');
  const qlMentions = useLaunchMentions(qlInput, qlProjectId);
  const [qlProvider, setQlProvider] = useState<RunProvider>();
  const defaultAgent = snapshot?.agentDefaults?.provider ?? 'claude';
  const [qlAgentOptions, setQlAgentOptions] = useState<LaunchPreferences['agentOptions']>({});
  const [agentModels, setAgentModels] = useState<Partial<Record<ProviderId, string[]>>>({});
  const qlAgent = isAcp(qlProvider) ? defaultAgent : qlProvider ?? defaultAgent;
  const qlDefaults = (snapshot?.agentDefaults ?? initialAgents)[qlAgent];
  const qlOptions = launchOptions(qlAgent, qlDefaults, qlAgentOptions[qlAgent]);
  const [qlWorktree, setQlWorktree] = useState<boolean>(false);
  const [qlGate, setQlGate] = useState<RoutineGateMode>('auto');
  const [runOriginFilter, setRunOriginFilter] = useState<'all' | 'rodeo' | 'discovered'>('all');

  // Routines filter, and the ID of the open routine or of what a link pointed at
  const [routineFilter, setRoutineFilter] = useState<RoutineFilter>('all');
  const [expandedRoutineId, setExpandedRoutineId] = useState<string | null>(card?.view === 'routines' ? card.id : null);

  // Smart Ship Modal
  const [shipModalOpen, setShipModalOpen] = useState<boolean>(false);
  const [shipProject, setShipProject] = useState<Project | null>(null);
  const [shipCommand, setShipCommand] = useState<ShipCommand | null>(null);
  const [shipInboxId, setShipInboxId] = useState<string | undefined>(undefined);
  const [shipPreview, setShipPreview] = useState<SmartShipPreview | null>(null);
  const [shipSelectedFiles, setShipSelectedFiles] = useState<Record<string, boolean>>({});
  const [shipCommitMsg, setShipCommitMsg] = useState<string>('');
  const [shippingBusy, setShippingBusy] = useState<boolean>(false);
  const shipDialogRef = useRef<HTMLDialogElement | null>(null);
  useLayoutEffect(() => {
    if (!shipModalOpen || !shipProject || !shipCommand) return;
    const el = shipDialogRef.current;
    if (!el) return;
    if (!el.open) el.showModal();
    return () => {
      if (el.open) el.close();
    };
  }, [shipModalOpen, shipProject, shipCommand]);

  const [upgradeScope, setUpgradeScope] = useState<DefinitionRef>();
  const [upgradePrompt,setUpgradePrompt] = useState('');
  function openUpgrades(scope?: DefinitionRef, initialPrompt='') {
    setUpgradePrompt(initialPrompt);
    setUpgradeScope(scope);
    setView('upgrades');
  }

  const [editor, setEditor] = useState<EditorTarget | RoutineTarget | null>(null);

  // Toasts
  const [toasts, setToasts] = useState<{ id: number; text: string }[]>([]);
  const pushToast = useCallback((text: string) => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev, { id, text }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3600);
  }, []);

  const loaded = !!snapshot;
  useEffect(() => {
    if (!loaded || !card || card.view !== view) return;
    const routine = card.collection === 'routines' && routineFor(snapshot.routines, card.id);
    const target = document.getElementById(routine ? 'routines-' + routine.id : card.target);
    if (!target) {
      pushToast('This item is no longer available in the workspace.');
      return;
    }
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'center' });
  }, [card, view, loaded, pushToast]);

  const [snapshotRequest] = useState(() => new WorkspaceRefresh());
  const refreshSnapshot = useCallback(() => snapshotRequest.run('snapshot', async signal => {
    setSnapshotFailed(false);
    try {
      const snap = await api.getSnapshot(signal);
      if (signal.aborted) return;
      // A newly built UI can be served while an older daemon finishes live investigations.
      snap.workSignals ??= {};
      setSnapshot(snap);
      setLiveProgressMap(previous => {
        const stopped = snap.solos.filter(s => s.status !== 'running' && previous[s.id]);
        if (!stopped.length) return previous;
        const next = {...previous};
        for (const s of stopped) delete next[s.id];
        return next;
      });
      // Restoring an earlier configuration may remove a selected definition.
      setActiveProject((id) => snap.projects.some((p) => p.id === id) ? id : 'all');
      setQlProjectId((id) => snap.projects.some((p) => p.id === id) ? id : snap.projects[0]?.id || '');
      setActiveRunId((prev) => {
        if (prev) return prev;
        return snap.runs[0]?.id || snap.solos[0]?.id || '';
      });
    } catch (err: any) {
      if (signal.aborted) return;
      setSnapshotFailed(true);
      pushToast(`Snapshot error: ${err.message}`);
    }
  }), [snapshotRequest, pushToast]);

  const loadRunDetail = useCallback(
    async (id: string, highlightQ?: string, touch = false) => {
      if (!id) return;
      if (id.startsWith('pipe-') || id.startsWith('run-pipe-')) {
        const cleanId = id.startsWith('run-pipe-') ? id.slice('run-'.length) : id;
        setActivePipelineId(cleanId);
        setView('pipelines');
        return;
      }
      const limit = fullHistory === id ? Number.MAX_SAFE_INTEGER : undefined;
      if (touch) detailRequest.cancel();
      return detailRequest.run(JSON.stringify([id, highlightQ, limit, showTools]), async signal => {
        const fetchStartClock = streamClockRef.current;
        try {
          const detail = await api.getSessionDetail(id, highlightQ, touch, limit, showTools, signal);
          if (signal.aborted) return;
          setDetailError(false);
          if (detail.kind === 'pipeline') {
            setActivePipelineId(detail.pipeline.id);
            setView('pipelines');
            return;
          }
          flushPendingDeltas();
          const hadLiveStream = (lastStreamClockBySoloRef.current[detail.solo.id] ?? 0) > fetchStartClock;
          let createdSinceFetchStart: Set<string> | undefined;
          if (hadLiveStream) {
            createdSinceFetchStart = new Set<string>();
            for (const [msgId, msgClock] of createdClockByMsgRef.current) {
              if (msgClock > fetchStartClock) createdSinceFetchStart.add(msgId);
            }
          }
          setActiveDetail((prev) => ({
            ...detail,
            solo: mergeFetchedSoloMessages(prev?.solo, detail.solo, hadLiveStream, createdSinceFetchStart),
          }));
        } catch {
          if (!signal.aborted) setDetailError(true);
        }
      });
    },
    [detailRequest, showTools, fullHistory, flushPendingDeltas]
  );

  // The socket's opening state.updated starts the first reads. Fall back to
  // HTTP promptly when an upgrade is slow or WebSockets are unavailable.
  const [ready, setReady] = useState(false);
  const initialBootAtRef = useRef(0);
  useEffect(() => {
    if (!ready) {
      if (wsHub.connected) setReady(true);
      const timer = window.setTimeout(() => setReady(true), 300);
      return () => window.clearTimeout(timer);
    }
    initialBootAtRef.current = performance.now();
    void refreshSnapshot();
    return () => snapshotRequest.cancel();
  }, [ready, refreshSnapshot, snapshotRequest]);

  useEffect(() => {
    if (activeProject !== 'all') setQlProjectId(activeProject);
  }, [activeProject]);

  useEffect(() => {
    if (ready && activeRunId && view === 'runs') {
      void loadRunDetail(activeRunId, transcriptHighlight, touchNextRun.current);
      touchNextRun.current = false;
      return () => detailRequest.cancel();
    }
  }, [ready, activeRunId, view, loadRunDetail, transcriptHighlight, detailRequest]);

  const needsRefresh = useRef(false);
  const syncWorkspace = useEffectEvent(() => {
    if (!ready) return setReady(true);
    if (document.hidden) {
      needsRefresh.current = true;
      return;
    }
    needsRefresh.current = false;
    void refreshSnapshot();
    if (activeRunId && view === 'runs') void loadRunDetail(activeRunId, transcriptHighlight);
  });

  const wakeWorkspace = useEffectEvent(() => {
    if (needsRefresh.current || (view === 'runs' && activeRunId)) syncWorkspace();
  });
  useEffect(() => {
    let timer: number;
    function wake() {
      // Browsers commonly deliver both focus and visibilitychange on return.
      window.clearTimeout(timer);
      if (!document.hidden) timer = window.setTimeout(wakeWorkspace, 50);
    }
    window.addEventListener('focus', wake);
    document.addEventListener('visibilitychange', wake);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', wake);
      document.removeEventListener('visibilitychange', wake);
    };
  }, []);

  // Only views that render live steps need the transcript stream.
  useEffect(() => {
    const watch = () => {
      const detail = view === 'runs' || view === 'pipelines';
      wsHub.watchProgress(detail && !document.hidden ? 'delta' : 'summary');
    };
    watch();
    document.addEventListener('visibilitychange', watch);
    return () => document.removeEventListener('visibilitychange', watch);
  }, [view]);

  const stateUpdateTimerRef = useRef<number | undefined>(undefined);
  const consumedInitialOpenRef = useRef(false);
  useEffect(() => () => window.clearTimeout(stateUpdateTimerRef.current), []);

  const handleEvent = useEffectEvent((msg: ServerWsMessage) => {
    if (msg.type === 'state.updated') {
      if (!ready) {
        consumedInitialOpenRef.current = true;
        setReady(true);
        return;
      }
      if (!consumedInitialOpenRef.current && performance.now() - initialBootAtRef.current < 450) {
        consumedInitialOpenRef.current = true;
        return;
      }
      consumedInitialOpenRef.current = true;
      if (stateUpdateTimerRef.current === undefined) {
        stateUpdateTimerRef.current = window.setTimeout(() => {
          stateUpdateTimerRef.current = undefined;
          syncWorkspace();
        }, 120);
      }
    } else if (msg.type === 'work.ready') {
      void playReadySound();
    } else if (msg.type === 'toast') {
      pushToast(msg.message);
    } else if (msg.type === 'message.created') {
      const clock = ++streamClockRef.current;
      lastStreamClockBySoloRef.current[msg.targetId] = clock;
      createdClockByMsgRef.current.set(msg.message.id, clock);
      if (createdClockByMsgRef.current.size > 256) {
        const oldest = createdClockByMsgRef.current.keys().next().value;
        if (oldest !== undefined) createdClockByMsgRef.current.delete(oldest);
      }
      flushPendingDeltas();
      setActiveDetail((prev) => {
        if (!prev) return prev;
        if (msg.targetId !== prev.solo.id) return prev;
        const cur = prev.solo.messages || [];
        if (cur.some((m) => m.id === msg.message.id)) return prev;
        return {
          ...prev,
          solo: {
            ...prev.solo,
            status: isReplyPlaceholder(msg.message) ? 'running' : prev.solo.status,
            queuedMessages: prev.solo.queuedMessages?.filter(m => m.id !== msg.message.id),
            messages: [...cur, msg.message],
          },
        };
      });
    } else if (msg.type === 'message.delta') {
      const clock = ++streamClockRef.current;
      lastStreamClockBySoloRef.current[msg.targetId] = clock;
      const byTarget = (pendingDeltasRef.current[msg.targetId] ??= {});
      byTarget[msg.messageId] = (byTarget[msg.messageId] ?? '') + msg.delta;
      if (deltaRafRef.current === undefined) {
        deltaRafRef.current = window.requestAnimationFrame(flushPendingDeltas);
      }
    } else if (msg.type === 'session.progress') {
      const p = msg.progress;
      setLiveProgressMap((prev) => {
        if (p.phase === 'done') {
          const next = { ...prev };
          delete next[p.targetId];
          return next;
        }
        return { ...prev, [p.targetId]: p };
      });
      const curTarget = activeDetail?.solo.id;
      const steps = lastDiskSyncStepRef.current;
      if (p.phase === 'done') delete steps[p.targetId];
      // Native replies replace the streaming placeholder. Fetch each new Codex
      // message immediately even if its delta no longer has a matching row.
      const newReply = p.provider === 'codex' && p.phase === 'responding' && steps[p.targetId] !== p.stepCount;
      if (!document.hidden && view === 'runs' && p.targetId === curTarget &&
          (p.phase === 'done' || newReply || p.stepCount - (steps[p.targetId] ?? -15) >= 16)) {
        if (p.phase !== 'done') steps[p.targetId] = p.stepCount;
        void loadRunDetail(activeRunId, transcriptHighlight);
      }
    }
  });
  useEffect(() => wsHub.subscribe(handleEvent), []);
  useEffect(unlockReadySound, []);

  const projects = snapshot?.projects || [];
  const vcs = useProjectVcs(projects, view === 'projects');
  const workEntries = useMemo(() => workQueueEntries(snapshot?.workQueue), [snapshot?.workQueue]);
  const activeWorkPage = isIntegrationId(view) ? workPageId(view) : undefined;
  const githubIssues = view === 'projects' && snapshot?.workQueue?.enabled.includes('github')
    ? githubIssueGroups(snapshot.workQueue.items.filter(isActiveWorkItem), projects)
    : undefined;
  const goals = snapshot?.goals || [];

  // Restore the saved Quick Launch choices once, when the first snapshot arrives.
  const launchPreferencesLoaded = useRef(false);
  useEffect(() => {
    const saved = snapshot?.launchPreferences;
    if (!saved || launchPreferencesLoaded.current) return;
    launchPreferencesLoaded.current = true;
    setQlProjectId(snapshot.projects.some((p) => p.id === saved.projectId) ? saved.projectId : snapshot.projects[0]?.id || '');
    setQlProvider(saved.provider === defaultAgent ? undefined : saved.provider || undefined);
    setQlMode(saved.mode === 'solo' ? 'solo' : 'auto');
    setQlGate(saved.gateMode);
    setQlWorktree(saved.worktree);
    setQlAgentOptions(saved.agentOptions);
  }, [snapshot, defaultAgent]);
  useEffect(() => {
    api.getAgentModels().then(setAgentModels).catch(() => {
      /* The saved default model is still listed. */
    });
  }, []);
  useEffect(() => {
    // A provider that becomes the default no longer has a separate picker option.
    setQlProvider((current) => current === defaultAgent ? undefined : current);
  }, [defaultAgent]);
  const saveLaunchPreferences = (change: Partial<LaunchPreferences>) => {
    const mode = change.mode ?? qlMode;
    const next: LaunchPreferences = {
      projectId: qlProjectId,
      provider: qlProvider ?? '',
      pipeline: mode === 'auto',
      mode,
      gateMode: qlGate,
      worktree: qlWorktree,
      agentOptions: qlAgentOptions,
      ...change,
    };
    api.saveLaunchPreferences(next).catch((err: Error) => pushToast(`Could not save launch preferences: ${err.message}`));
  };
  function openGoal(id?: string) {
    setGoalPath(id);
    setView('goals');
    if (mainRef.current) mainRef.current.scrollTop = 0;
  }
  function changeProject(id: string) {
    setActiveProject(id);
    if (view === 'goals') openGoal();
  }
  async function removeRoutine(routine: Routine) {
    await api.deleteRoutine(routine.id);
    setExpandedRoutineId(null);
    setCard(undefined);
    await refreshSnapshot();
    pushToast(uiText('Deleted “%@”').replace('%@', () => routine.title));
  }
  async function routineSaved(routine: Routine, created: boolean) {
    setEditor(null);
    await refreshSnapshot();
    pushToast((created ? uiText('Created “%@”') : uiText('Saved “%@”')).replace('%@', () => routine.title));
    // A filter must not hide what was just saved.
    if (!matchesActiveProject(routine.projectId)) setActiveProject(routine.projectId);
    if (routineFilter !== kindOf(routine)) setRoutineFilter('all');
    if (!created) return;
    setExpandedRoutineId(routine.id);
    setCard(cardRoute(referenceHref({ kind: 'routine', id: routine.id })!));
    setView('routines');
  }
  const routines = snapshot?.routines || [];
  const githubViewer = snapshot?.workQueue?.githubViewer;
  const pipelines = snapshot?.pipelines || [];
  const runs = useMemo(
    () => (snapshot?.runs || []).filter((r) => r.sessionKind !== 'pipeline'),
    [snapshot?.runs]
  );
  const inbox = snapshot?.inbox.filter(item => item.type === 'action') ?? [];
  const briefings = snapshot?.inbox.filter(item => item.type === 'briefing') ?? [];
  const navView = inboxTab ? 'inbox' : view;
  const unreadBriefings = briefings.filter(item => item.status === 'unread').length;
  const seenInboxIdsRef = useRef<Set<string> | null>(null);

  useEffect(() => {
    const desktop = getDesktopBridge();
    if (!desktop) return;
    void desktop.setBadgeCount?.(inbox.length);

    const currentIds = new Set(inbox.map((item) => item.id));
    if (seenInboxIdsRef.current === null) {
      seenInboxIdsRef.current = currentIds;
      return;
    }

    const unseen = inbox.filter((item) => !seenInboxIdsRef.current!.has(item.id));
    seenInboxIdsRef.current = currentIds;
    if (unseen.length > 0 && (document.hidden || !document.hasFocus())) {
      const first = unseen[0]!;
      const body =
        unseen.length === 1
          ? first.title || uiText('An agent run needs your attention.')
          : `${unseen.length} items waiting in Inbox`;
      void desktop.notify('Rodeo', body, 'inbox');
    }
  }, [inbox]);

  useEffect(() => {
    const desktop = getDesktopBridge();
    if (!desktop?.onNavigate) return;
    return desktop.onNavigate((target) => {
      if (target === 'inbox') {
        setView('inbox');
        return;
      }
      if (target === 'goals' && hasGoals) {
        openGoal();
        return;
      }
      if (target === 'settings' || target === 'agents') {
        setView('system');
        return;
      }
      const view = target === 'checks' ? 'routines' : target;
      if ((HASH_VIEWS as readonly string[]).includes(view)) {
        setView(view as ViewId);
      }
    });
  }, [hasGoals]);
  const rules = snapshot?.rules || [];

  const projectMap = useMemo(() => {
    const m = new Map<string, Project>();
    for (const p of projects) m.set(p.id, p);
    return m;
  }, [projects]);

  const goalMap = useMemo(() => {
    const m = new Map<string, Goal>();
    for (const g of goals) m.set(g.id, g);
    return m;
  }, [goals]);

  const matchesActiveProject = useCallback(
    (projectId?: string) => {
      if (activeProject === 'all') return true;
      if (!projectId || projectId === 'all') return true;
      return projectId === activeProject;
    },
    [activeProject]
  );

  const selectedProject = useMemo(() => {
    if (activeProject !== 'all' && projectMap.get(activeProject)) {
      return projectMap.get(activeProject)!;
    }
    return projects[0] || null;
  }, [activeProject, projectMap, projects]);

  // Project filter for pages that list work per project. The selection is shared across those pages.
  const projectFilter = (
    <Picker
      className="compact-select project-filter"
      label={uiText('Project')}
      title={activeProject === 'all' ? uiText('All projects') : undefined}
      value={activeProject}
      onChange={(next) => changeProject(next)}
      options={[
        { value: 'all', label: uiText('All'), icon: <ProjectEmblemIcon emblem="all" size={14} /> },
        ...projectOptions(projects),
      ]}
    />
  );
  const shipProjectForFilter = activeProject !== 'all' ? projectMap.get(activeProject) : undefined;
  const shipMenu = shipProjectForFilter && shipProjectForFilter.shipCommands.length > 0 && (
    <Menu.Root>
      <Menu.Trigger
        className="btn btn-sm ship-menu-trigger"
        aria-label={`${uiText('Ship')} ${shipProjectForFilter.name}`}
        title={`${uiText('Ship')} ${shipProjectForFilter.name}`}
      >
        {/* Icon only: the project filter beside it names the project, and the rail is narrow. */}
        <RodeoIcon name="ship" size={14} />
        <ChevronDown size={13} />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner align="end" sideOffset={6} className="ship-positioner">
          <Menu.Popup className="ship-menu">
            {shipProjectForFilter.shipCommands.map((sc) => (
              <Menu.Item key={sc.id} onClick={() => void openShipModal(shipProjectForFilter, sc)}>
                <RodeoIcon name={sc.icon as IconName} size={14} />
                {sc.label}
              </Menu.Item>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );

  // The inbox is a global view. Project filters apply only on per-project pages.
  const filteredInbox = inbox;

  const openRoutine = routineFor(routines, expandedRoutineId);

  const filteredRuns = useMemo(() => {
    return runs.filter((r) => {
      if (!matchesActiveProject(r.projectId)) return false;
      if (runOriginFilter === 'rodeo' && r.origin === 'discovered_cli') return false;
      if (runOriginFilter === 'discovered' && r.origin !== 'discovered_cli') return false;
      if (studioSearch.trim()) {
        const q = studioSearch.toLowerCase();
        const hay = `${r.title} ${r.originLabel} ${r.branchName || ''} ${r.outcomeSummary} ${ticketSearchText(r.ticket)}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [runs, matchesActiveProject, runOriginFilter, studioSearch]);

  // Reorder just the sidebar, leaving the selected transcript and fallback run alone.
  const sidebarRows = useMemo(() => sidebarRunRows(filteredRuns, liveProgressMap), [filteredRuns, liveProgressMap]);

  // The snapshot only carries the most recent runs; say so when the unfiltered list is truncated.
  const runsTotal = snapshot?.runsTotal ?? runs.length;
  const runsUnfiltered = activeProject === 'all' && runOriginFilter === 'all' && !studioSearch.trim();
  const runsCountLabel =
    runsUnfiltered && runsTotal > filteredRuns.length
      ? `${filteredRuns.length} of ${runsTotal}`
      : String(filteredRuns.length);

  const activeRunRecord = useMemo<RunRecord | undefined>(() => {
    const matched =
      runs.find((r) => r.id === activeRunId || r.sessionId === activeRunId) ||
      activeDetail?.run;
    if (matched) return matched;
    if (activeDetail?.kind === 'solo' && activeDetail.solo.id === activeRunId) {
      const s = activeDetail.solo;
      return {
        id: s.id,
        ticket: s.ticket,
        projectId: '',
        sessionId: s.id,
        sessionKind: 'solo' as const,
        provider: s.provider,
        origin: s.origin === 'discovered' ? ('discovered_cli' as const) : ('quick_launch' as const),
        originLabel: s.origin === 'discovered' ? 'CLI Discovered' : 'Rodeo Launch',
        title: s.title,
        instruction: s.summary || s.title,
        status: s.status,
        repoPath: s.cwd,
        worktreePath: s.worktreePath,
        branchName: s.branchName,
        diffStat: s.diffStat,
        outcomeSummary: s.summary || s.title,
        nativeId: s.nativeId,
        createdAt: s.createdAt || s.updatedAt,
        updatedAt: s.updatedAt,
      };
    }
    return filteredRuns[0];
  }, [runs, activeRunId, activeDetail, filteredRuns]);

  const openPipeline = useCallback((pipelineOrRunId: string) => {
    const cleanId = pipelineOrRunId.startsWith('run-pipe-')
      ? pipelineOrRunId.slice('run-'.length)
      : pipelineOrRunId;
    setActivePipelineId(cleanId);
    setView('pipelines');
  }, []);

  const openRunInStudio = useCallback(
    (id: string, tab: StudioTab = 'transcript', highlight = '') => {
      if (id.startsWith('pipe-') || id.startsWith('run-pipe-')) {
        openPipeline(id);
        return;
      }
      const matchedPipeRun = snapshot?.runs.find(
        (r) => (r.id === id || r.sessionId === id) && r.sessionKind === 'pipeline'
      );
      if (matchedPipeRun?.sessionId) {
        openPipeline(matchedPipeRun.sessionId);
        return;
      }
      if (id !== activeRunId) {
        setFullHistory('');
        detailRequest.cancel();
        setActiveDetail(null);
        setDetailError(false);
      }
      if (highlight && !showTools) setStepExpandMode('compact');
      if (view === 'runs' && id === activeRunId && highlight === transcriptHighlight) {
        void loadRunDetail(id, highlight, true);
      } else {
        touchNextRun.current = true;
      }
      setActiveRunId(id);
      setStudioTab(tab);
      setTranscriptHighlight(highlight);
      setView('runs');
    },
    [activeRunId, view, transcriptHighlight, showTools, loadRunDetail, detailRequest, openPipeline, snapshot?.runs]
  );
  const openRunRef = useRef(openRunInStudio);
  openRunRef.current = openRunInStudio;

  // ---- SMART SHIP HANDLERS ----
  const openShipModal = useCallback(
    async (proj: Project, cmd: ShipCommand, inboxId?: string, repoPathOverride?: string) => {
      setShipProject(proj);
      setShipCommand(cmd);
      setShipInboxId(inboxId);
      setShipPreview(null);
      setShipModalOpen(true);

      if (cmd.kind === 'git_commit_push') {
        try {
          const prev = await api.previewShip(proj.id, repoPathOverride || cmd.cwd);
          setShipPreview(prev);
          const sel: Record<string, boolean> = {};
          for (const f of prev.files) {
            sel[f.path] = f.defaultChecked;
          }
          setShipSelectedFiles(sel);
          setShipCommitMsg(prev.suggestedCommitMessage);
        } catch (err: any) {
          setShipModalOpen(false);
          pushToast(`Git preview failed: ${err.message}`);
        }
      }
    },
    [pushToast]
  );

  const handleConfirmShip = async () => {
    if (!shipProject || !shipCommand) return;
    setShippingBusy(true);
    try {
      if (shipCommand.kind === 'git_commit_push') {
        const files = Object.entries(shipSelectedFiles)
          .filter(([, checked]) => checked)
          .map(([p]) => p);
        const res = await api.commitAndPush({
          projectId: shipProject.id,
          repoPath: shipPreview?.repoPath,
          files,
          commitMessage: shipCommitMsg,
          push: true,
          inboxId: shipInboxId,
        });
        setShipModalOpen(false);
        await refreshSnapshot();
        pushToast(`Committed & pushed (${files.length} files, 0 AI tokens)`);
        openRunInStudio(res.run.id);
      } else {
        const res = await api.executeShipCommand({
          projectId: shipProject.id,
          commandId: shipCommand.id,
          inboxId: shipInboxId,
        });
        setShipModalOpen(false);
        await refreshSnapshot();
        openRunInStudio(res.run.id);
      }
    } catch (err: any) {
      pushToast(`Ship failed: ${err.message}`);
    } finally {
      setShippingBusy(false);
    }
  };

  // Fill the inbox composer in the matching project when one exists.
  const askAboutWorkItem = (item: WorkItem) => {
    const project = projectForWorkItem(item, projects);
    if (project) setQlProjectId(project.id);
    qlDraft.edit({ text: workItemPrompt(item), issue: item.kind === 'issue' ? item : undefined });
    setView('inbox');
    requestAnimationFrame(() => document.getElementById('launch-task')?.focus());
  };

  // ---- QUICK LAUNCH ----
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'p' || e.isComposing || e.defaultPrevented) return;
      if (
        document.querySelector('dialog[open], [aria-modal=true], .modal-backdrop') ||
        (e.target instanceof Element && e.target.closest('.xterm'))
      )
        return;
      e.preventDefault();
      setView('inbox');
      requestAnimationFrame(() => document.getElementById('launch-task')?.focus());
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, []);
  const qlAttachments = messageAttachments(qlDraft, pushToast);

  const acpReason = isAcp(qlProvider)
    ? acpUnavailable(snapshot?.acpAgents?.find(a => a.id === qlProvider), qlAttachments.imageAttached)
    : undefined;

  const launchText = qlMentions.hasRequest || !qlAttachments.textAttached ? qlInput.trim() : `${qlInput.trim()} Use the pasted text below.`.trim();
  const recall = useRecall(qlProjectId, launchText, view === 'inbox', launching, () => {
    changeProject(qlProjectId);
    setView('memory');
  });
  const handleQuickLaunch = async () => {
    if (dictating || !(qlMentions.hasRequest || qlAttachments.textAttached) || qlMentions.unresolved || acpReason || launching) return;
    try {
      const targetProjId = qlProjectId || (activeProject !== 'all' ? activeProject : projects[0]?.id);
      const res = await qlDraft.submit(async () => api.launchRun({
        projectId: targetProjId,
        memories: await recall.selection(),
        githubIssueId: qlIssue?.source === 'github' ? qlIssue.id : undefined,
        ticketId: qlIssue?.source === 'jira' ? qlIssue.id : undefined,
        provider: qlProvider,
        mode: qlMode,
        instruction: launchText,
        mentions: qlMentions.selected.length
          ? qlMentions.selected.map(({kind, id, token}) => ({kind, id, token}))
          : undefined,
        images: await qlAttachments.encode(),
        texts: qlAttachments.texts(),
        useWorktree: qlWorktree,
        gateMode: qlGate,
        settings: !isAcp(qlProvider) && (qlOptions.model || qlOptions.effort) ? qlOptions : undefined,
      }));
      if (!res) return;
      recall.reset();
      // A read started before dispatch can omit the new task. Open from the
      // receipt and reconcile with a fresh snapshot in the background.
      snapshotRequest.cancel();
      setSnapshot(current => current && withLaunch(current, res));
      if (res.targetKind === 'pipeline') {
        openPipeline(res.pipeline?.id || res.targetId);
      } else {
        openRunInStudio(res.run?.id || res.targetId, 'transcript');
        if (res.solo) setActiveDetail({ kind: 'solo', solo: res.solo, run: res.run });
      }
      void refreshSnapshot();
      pushToast(
        res.targetKind === 'pipeline'
          ? 'Rodeo proposed a Pipeline — review stages & approve the gate to launch'
          : 'Rodeo launched Solo Run'
      );
    } catch (err: any) {
      pushToast(`Launch failed: ${err.message}`);
    }
  };

  // ---- INBOX RESOLUTION ----
  const handleInboxPrimary = async (item: InboxItem) => {
    if (item.primaryAction === 'ship_commit_push') {
      const proj = projectMap.get(item.projectId);
      if (!proj) {
        pushToast('The project for this run is unavailable.');
        return;
      }
      const gitCmd =
        proj.shipCommands.find((c) => c.kind === 'git_commit_push') || proj.shipCommands[0];
      if (gitCmd) {
        await openShipModal(proj, gitCmd, item.id, item.repoPath);
        return;
      }
    }
    if (item.primaryAction === 'resume_approve') {
      const res = await api.resolveInboxItem(item.id, 'approve_resume');
      await refreshSnapshot();
      pushToast('Approved plan & resumed session (--resume)');
      if (res.resumedSessionId) openRunInStudio(res.resumedSessionId);
      return;
    }
    if (item.primaryAction === 'open_goal' && item.goalId) {
      openGoal(item.goalId);
      return;
    }
    if (item.primaryAction === 'spawn_fix_run') {
      const res = await api.resolveInboxItem(item.id, 'spawn_fix');
      await refreshSnapshot();
      pushToast('Dispatched worktree fix Run');
      if (res.spawnedSessionId) openRunInStudio(res.spawnedSessionId);
      return;
    }
    await api.resolveInboxItem(item.id, 'acknowledge');
    await refreshSnapshot();
  };

  const ptyMode = isAcp(activeRunRecord?.provider) ? 'zsh' : selectedTerminal;
  const setup = activeDetail?.solo.worktreeSetup;
  const setupBlocked = setup && setup.status !== 'ready';
  const workspacePath =
    activeDetail?.solo.worktreePath ||
    activeDetail?.solo.telemetry?.projectRootCwd ||
    activeDetail?.solo.cwd ||
    activeRunRecord?.worktreePath ||
    activeRunRecord?.repoPath;
  const shellPath = activeRunRecord?.worktreePath || activeRunRecord?.repoPath || '';
  const workspaceBranch = activeRunRecord?.branchName || activeDetail?.solo.branchName;

  const activeSessionTargetId = activeDetail?.solo.id || '';
  // The URL can name a run or its underlying session. While detail loads,
  // only trust a matching record, never the first filtered run as a fallback.
  const soloComposerId = activeSessionTargetId ||
    (activeRunRecord?.id === activeRunId || activeRunRecord?.sessionId === activeRunId
      ? activeRunRecord.sessionId || activeRunId
      : '');
  const showSoloComposer = activeRunRecord?.sessionKind === 'solo' && !!soloComposerId;
  useEffect(() => {
    function focusComposer(e: KeyboardEvent) {
      if (
        document.querySelector('dialog[open], [aria-modal=true], .modal-backdrop, [role=menu], [role=listbox]') ||
        (e.target instanceof Element && e.target.closest('.xterm'))
      )
        return;
      const targetEl = e.target instanceof HTMLElement ? e.target : null;
      const editable = !!targetEl?.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""], [role="combobox"]');
      const kind = matchComposerFocusShortcut(e, editable);
      if (!kind) return;
      const focusField = (el: HTMLElement | null) => {
        if (!el) return false;
        el.focus();
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
          const len = el.value.length;
          try { el.setSelectionRange(len, len); } catch { /* ignore */ }
        }
        return true;
      };
      if (view === 'runs' && showSoloComposer) {
        if (studioTab !== 'transcript') {
          if (kind !== 'modifier') return;
          e.preventDefault();
          setStudioTab('transcript');
          requestAnimationFrame(() => focusField(document.getElementById('run-follow-up')));
          return;
        }
        const input = document.getElementById('run-follow-up');
        if (input && document.activeElement !== input) {
          e.preventDefault();
          focusField(input);
        }
        return;
      }
      const existing = document.getElementById('run-follow-up') ?? document.getElementById('launch-task');
      if (existing && document.activeElement !== existing) {
        e.preventDefault();
        focusField(existing);
      }
    }
    window.addEventListener('keydown', focusComposer);
    return () => window.removeEventListener('keydown', focusComposer);
  }, [view, showSoloComposer, studioTab]);
  const soloProvider = activeDetail?.kind === 'solo' ? activeDetail.solo.provider : undefined;
  const phaseFor = (run: RunRecord, progress = liveProgressMap[run.sessionId || run.id]) =>
    runActivity(run, progress);
  const goalsSignal = leadingSignal(Object.values(snapshot?.workSignals ?? {}));
  const hasActiveRun = runs.some((run) => phaseFor(run));
  const hasActivePipeline = pipelines.some((p) => p.status === 'running');
  const pipelinesAtGateCount = pipelines.filter((p) =>
    ['draft', 'paused_at_gate', 'awaiting_pick'].includes(p.status)
  ).length;
  const liveProgress = activeSessionTargetId ? liveProgressMap[activeSessionTargetId] : undefined;
  const mergeRequestNumber = /\/merge_requests\/(\d+)/.exec(activeRunRecord?.prUrl ?? '')?.[1];
  const pullRequestNumber = /\/pull\/(\d+)/.exec(activeRunRecord?.prUrl ?? '')?.[1];
  const reviewSource = activeRunRecord && snapshot?.workQueue?.items.find(item =>
    item.reviewRuns?.some(run => run.runId === activeRunRecord.id))?.source;
  const activePhase = activeRunRecord ? phaseFor(activeRunRecord, liveProgress) : '';

  const liveState = activeDetail?.kind === 'solo' && activeDetail.solo.telemetry?.liveState;
  const watchRun = !!activePhase || liveState === 'rodeo_pty' || liveState === 'external_cli';
  // Reconcile during quiet external CLI sessions or when WebSocket connectivity is degraded.
  useEffect(() => {
    if (view !== 'runs' || !activeRunId) return;
    const timer = window.setInterval(() => {
      if (!document.hidden && (!wsHub.connected || liveState === 'external_cli')) syncWorkspace();
    }, 12000);
    return () => window.clearInterval(timer);
  }, [view, activeRunId, liveState]);

  const transcriptRows =
    activeDetail?.kind === 'solo'
      ? activeDetail.solo.messages
      : undefined;
  const totalTurns = activeDetail?.kind === 'solo' ? activeDetail.solo.telemetry?.totalTurns : undefined;
  const jumpToLatest = () => {
    const body = studioBodyRef.current;
    if (body) body.scrollTop = body.scrollHeight;
    followLatest.current = true;
    setShowLatest(false);
  };

  useLayoutEffect(() => {
    followLatest.current = !transcriptHighlight;
    setShowLatest(false);
    if (studioBodyRef.current) studioBodyRef.current.scrollTop = 0;
  }, [activeRunId, studioTab, stepExpandMode, transcriptHighlight, view]);

  useLayoutEffect(() => {
    if (view === 'runs' && studioTab === 'transcript' && followLatest.current) jumpToLatest();
  }, [activeRunId, studioTab, stepExpandMode, transcriptRows, liveProgress?.stepCount, view, transcriptHighlight]);

  useEffect(() => {
    if (transcriptHighlight && activeSessionTargetId) {
      studioBodyRef.current?.querySelector('.msg-highlight')?.scrollIntoView({ block: 'center' });
    }
  }, [activeSessionTargetId, transcriptHighlight, studioTab, stepExpandMode]);

  // Deep links and transcript search can open records outside the dashboard window.
  // Keep their labels in memory without retaining transcripts or pipeline stages.
  const [olderItems, setOlderItems] = useState<WorkspaceDestination[]>([]);
  const rememberOlder = useCallback((item: WorkspaceDestination) => {
    setOlderItems(items => [item, ...items.filter(other => other.id !== item.id || other.view !== item.view)].slice(0, recentLimit));
  }, []);
  const rememberPipeline = useCallback((pipeline: Pipeline) => {
    rememberOlder({
      view: 'pipelines', id: pipeline.id, title: pipeline.title, icon: 'pipeline',
      project: pipeline.projectId, detail: uiText('Pipeline'),
    });
  }, [rememberOlder]);
  useEffect(() => {
    if (view !== 'runs' || activeDetail?.kind !== 'solo' || !snapshot) return;
    const { solo, run } = activeDetail;
    if (solo.isInternalSubrun || (solo.id !== activeRunId && run?.id !== activeRunId)) return;
    if (snapshot.solos.some(s => s.id === solo.id) || runs.some(r => r.sessionId === solo.id || r.id === solo.id)) return;
    rememberOlder({
      view: 'runs', id: run?.id ?? solo.id, sessionKey: solo.id, icon: 'run',
      title: run?.title ?? solo.title, provider: run?.provider ?? solo.provider,
      project: run?.projectId, detail: uiText('Run'),
    });
  }, [view, activeRunId, activeDetail, snapshot, runs, rememberOlder]);

  const currentItemId = view === 'runs' ? soloComposerId
    : view === 'pipelines' ? activePipelineId
    : view === 'goals' ? goalId
    : view === 'routines' ? openRoutine?.id
    : card?.collection === view ? card.id
    : undefined;

  return (
    <div className="app-v2" onDragOver={preventFileNavigation} onDrop={preventFileNavigation}>
      {/* FULL-HEIGHT LEFT SIDEBAR */}
      <aside id="workspace-sidebar" className={`sidebar-v2 ${sidebarCollapsed ? 'sidebar-rail' : ''}`}>
        <div className="brand-v2">
          {isDesktopApp() && !device ? (
            <div className="brand-left">
              <RodeoIcon name="rodeoMark" size={24} />
              <span>Rodeo</span>
            </div>
          ) : (
            <a
              href={device ? 'https://rdo.run/dashboard' : '/'}
              target={device ? '_top' : undefined}
              className="brand-left brand-home-link"
              title={device ? uiText('Back to Devices') : uiText('Back to Rodeo Home')}
              onClick={(e) => {
                if (device || !shouldInterceptNavigation(e)) return;
                e.preventDefault();
                navigateSpa('/');
              }}
            >
              <RodeoIcon name="rodeoMark" size={24} />
              <span>Rodeo</span>
            </a>
          )}
        </div>

        <div className="sidebar-scroll">
          <div className="nav-group-label">{uiText('Workspace')}</div>
          {(
            [
              ['inbox', 'inbox', uiText('Inbox'), inbox.length + unreadBriefings, inbox.length > 0],
              ...(hasGoals ? [['goals', 'goal', uiText('Goals'), goals.length, false] as const] : []),
              ['pipelines', 'pipeline', uiText('Pipelines'), pipelines.length, pipelinesAtGateCount > 0],
              ['routines', 'routine', uiText('Routines'), routines.length, false],
              ['runs', 'run', uiText('Runs'), runsTotal, false],
            ] as const
          ).map(([id, ico, label, count, urgent]) => (
            <Fragment key={id}>
            <button
              className={`nav-item ${navView === id ? 'active' : ''}`}
              aria-current={navView === id ? 'page' : undefined}
              aria-keyshortcuts={id === 'inbox' ? 'Meta+P Control+P' : undefined}
              title={id === 'inbox' ? `${railTitle(label, count) ?? 'Inbox'} (${shortcutKey('P')})` : railTitle(label, count)}
              onClick={() => id === 'goals' ? openGoal() : setView(id)}
            >
              <span className="nav-left">
                <RodeoIcon name={ico} size={16} className="nav-icon" />
                <span>{label}</span>
                {id === 'goals' && goalsSignal && view !== 'goals' && <WorkMark signal={goalsSignal} />}
                {id === 'pipelines' && view !== 'pipelines' && hasActivePipeline && (
                  <span className="run-activity" role="img" aria-label={uiText('Pipeline in progress')}><RunWave /></span>
                )}
                {id === 'runs' && view !== 'runs' && hasActiveRun && (
                  <span className="run-activity" role="img" aria-label={uiText('Run in progress')}><RunWave /></span>
                )}
              </span>
              {(count > 0 || id === 'inbox') && (
                <span className="nav-right">
                  {count > 0 && (
                    <span className={`nav-count ${urgent ? 'urgent' : ''}`}>{count}</span>
                  )}
                  {id === 'inbox' && <kbd className="nav-kbd">{shortcutKey('P')}</kbd>}
                </span>
              )}
            </button>
            {id === 'goals' && goalViews && snapshot && view === 'goals' && !sidebarCollapsed && (
              <ErrorBoundary resetKey={`${view}:${goalId ?? ''}`} fallback={null}>
                <Suspense fallback={null}>
                  <goalViews.Tree snapshot={snapshot} project={activeProject} goalId={goalId} openGoal={openGoal} />
                </Suspense>
              </ErrorBoundary>
            )}
            </Fragment>
          ))}

          <AppsNav entries={workEntries} active={activeWorkPage} rail={sidebarCollapsed} onSelect={setView} />

          <div className="nav-group-label">{uiText('Telemetry & Setup')}</div>
          {(
            [
              ['memory', 'rules', 'Memory', 0],
              ['projects', 'project', uiText('Projects & Rules'), projects.length],
            ] as const
          ).map(([id, ico, label, count]) => (
            <button
              key={id}
              className={`nav-item ${view === id ? 'active' : ''}`}
              aria-current={view === id ? 'page' : undefined}
              title={railTitle(label, count)}
              onClick={() => setView(id)}
            >
              <span className="nav-left">
                <RodeoIcon name={ico} size={16} className="nav-icon" />
                <span>{label}</span>
              </span>
              {count > 0 && <span className="nav-count">{count}</span>}
            </button>
          ))}
          <nav className="system-nav" aria-labelledby="system-label">
            <div id="system-label" className="nav-left">
              <RodeoIcon name="audit" size={16} className="nav-icon" />
              {uiText('System')}</div>
            <div id="system-pages">
              {SYSTEM_PAGES.map(([id, label, icon]) => (
                <button
                  key={id}
                  className={`nav-item ${view === id ? 'active' : ''}`}
                  aria-current={view === id ? 'page' : undefined}
                  title={railTitle(uiText(label))}
                  onClick={() => {
                    if (!inSystem) {
                      setUpgradePrompt('');
                      setUpgradeScope(undefined);
                    }
                    setView(id);
                  }}
                >
                  <span className="nav-left">{icon}<span>{uiText(label)}</span></span>
                  {id === 'upgrades' && snapshot?.systemVersion && (
                    <span className="nav-count">v{snapshot.systemVersion}</span>
                  )}
                </button>
              ))}
            </div>
          </nav>
        </div>
        <SidebarBuild rail={sidebarCollapsed} />
      </aside>

      {/* ROW 1: TOPBAR */}
      <header className="topbar-v2">
        <Button
          variant="ghost"
          size="icon-lg"
          className="sidebar-toggle"
          aria-controls="workspace-sidebar"
          aria-expanded={!sidebarCollapsed}
          aria-label={sidebarLabel}
          title={sidebarLabel}
          onClick={toggleSidebar}
        >
          {sidebarCollapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
        </Button>
        {snapshot && (
          <WorkspaceSearch
            snapshot={snapshot}
            olderItems={olderItems}
            currentKey={currentItemId ? view + ':' + currentItemId : undefined}
            jump={({ view: page, id, project, highlight }) => {
              const targetCard = id && (page === 'projects' || page === 'routines')
                ? cardRoute('#' + page + '/' + encodeURIComponent(id))
                : undefined;
              setCard(targetCard);
              if (page === 'pipelines') {
                if (activeProject !== 'all' && project && project !== activeProject) {
                  setActiveProject('all');
                }
                if (id) openPipeline(id);
                else setView('pipelines');
                return;
              }
              if (page === 'runs' && id) {
                if (activeProject !== 'all' && (!project || project !== activeProject)) {
                  setActiveProject('all');
                }
                setStudioSearch('');
                setRunOriginFilter('all');
                openRunInStudio(id, 'transcript', highlight ?? '');
                return;
              }
              if (project) setActiveProject(project);
              if (page === 'goals') setGoalPath(id);
              if (page === 'routines') {
                setRoutineFilter('all');
                setExpandedRoutineId(id ?? null);
              }
              if (!inSystem && !id) {
                setUpgradePrompt('');
                setUpgradeScope(undefined);
              }
              setView(page);
              if (targetCard) return;
              requestAnimationFrame(() => {
                const target =
                  page === 'inbox'
                    ? document.getElementById('launch-task') ?? mainRef.current
                    : id
                      ? document.getElementById(page + '-' + id)
                      : mainRef.current;
                target?.focus({ preventScroll: true });
                target?.scrollIntoView({ block: 'center' });
              });
            }}
          />
        )}
        <MachineStatus device={device} platform={snapshot?.machinePlatform} />
        <WorkspaceAppearance><ReadySoundMenu /></WorkspaceAppearance>
      </header>

      {/* ROW 3: MAIN CONTENT */}
      <main tabIndex={-1} className={inSystem ? 'main-v2 system-main' : 'main-v2'} key={inSystem ? 'system' : activeWorkPage ?? navView} ref={mainRef}>
        {!snapshot ? (
          <div className="workspace-loading" role="status">
            {snapshotFailed ? (
              <>
                {uiText('Could not load your workspace.')}<Button variant="outline" onClick={() => void refreshSnapshot()}>{uiText('Retry')}</Button>
              </>
            ) : <LoadingScene>{uiText('Loading workspace…')}</LoadingScene>}
          </div>
        ) : <ErrorBoundary resetKey={`${view}:${activeProject}:${goalId ?? ''}`}>
          <Suspense fallback={<div className="workspace-loading" role="status"><LoadingScene>{uiText('Loading workspace…')}</LoadingScene></div>}>
        {view === 'memory' && (selectedProject ?
          <MemoryLibrary key={selectedProject.id} project={selectedProject} projects={projects} onProject={changeProject}/>
          : <p className="view-container">Add a project to use Memory.</p>)}
        {view === 'logs' && <SystemLogs projects={snapshot.projects}/>}
        {view === 'usage' && <TokenUsage />}
        {view === 'integrations' && (
          <IntegrationSettings queue={snapshot.workQueue} refreshSnapshot={refreshSnapshot} />
        )}
        {view === 'system' && (
          <SystemOverview snapshot={snapshot} refreshSnapshot={refreshSnapshot} pushToast={pushToast}
            navigate={(to) => {
              if (to === 'upgrades' || to === 'logs') setView(to);
              else {
                setActiveProject('all');
                setView(to);
              }
            }}
          />
        )}
        {inSystem && (
          <div hidden={view !== 'upgrades'}>
          <SystemUpgrades
            snapshot={snapshot}
            initialPrompt={upgradePrompt}
            scope={upgradeScope}
            setScope={setUpgradeScope}
            onApplied={(version) => {
              void refreshSnapshot();
              pushToast(`System configuration v${version} saved`);
            }}
          />
          </div>
        )}
        {goalViews && view === 'goals' && (
          <goalViews.Page
            snapshot={snapshot} project={activeProject} goalId={goalId}
            engineRun={engineRun} runView={runView} goalSection={goalSection}
            onGoalSection={section => setGoalPath(section ? goalId + '/' + section : goalId)}
            openGoal={openGoal} refresh={refreshSnapshot}
            projectFilter={projectFilter} createGoal={() => setEditor({ kind: 'goal' })}
            editGoal={id => openUpgrades({ kind: 'goal', id })} openRun={openRunInStudio} progress={liveProgressMap}
          />
        )}
        {/* ==================== VIEW 1: INBOX & COMMAND COMPOSER ==================== */}
        {inboxTab && (
          <div className={`view-container ${inboxTab === 'inbox' ? 'inbox-home' : 'briefings'}`}>
            <header className="inbox-head">
              <h1>{uiText('Inbox')}</h1>
              <Segments<'inbox' | 'briefings' | 'briefings/archive'>
                label={uiText('Inbox')} value={inboxTab} onChange={setView}
                options={[
                  { value: 'inbox', label: `${uiText('Actions')} (${filteredInbox.length})` },
                  { value: 'briefings', label: `${uiText('Briefings')} (${unreadBriefings})` },
                  { value: 'briefings/archive', label: uiText('Archive') },
                ]}
              />
            </header>
            {inboxTab !== 'inbox' ? (
              <Briefings key={inboxTab} archived={inboxTab === 'briefings/archive'}
                items={briefings} refresh={refreshSnapshot} openRun={openRunInStudio}
                openRoutines={() => setView('routines')} openBriefings={() => setView('briefings')} />
            ) : <>
            <FileDropZone className="inbox-hero" drafts={drafts} draftKey="inbox" notify={pushToast}>
              <div className="inbox-stack inbox-scroll">
                {filteredInbox.length === 0 ? (
                  <div className="inbox-clear">
                    <RodeoIcon name="checkCircle" size={15} />
                    <span>
                      {uiText('No pending actions. Approvals and run alerts will appear here.')}</span>
                  </div>
                ) : (
                  filteredInbox.map((item) => {
                    const proj = projectMap.get(item.projectId);
                    const tile =
                      item.kind === 'ci_fix_ready'
                        ? { cls: 'tile-ci', ico: 'ci' as IconName }
                        : item.kind === 'plan_approval'
                          ? { cls: 'tile-approval', ico: 'pauseGate' as IconName }
                          : item.kind === 'goal_scorecard'
                            ? { cls: 'tile-goal', ico: 'goal' as IconName }
                            : { cls: 'tile-check', ico: 'check' as IconName };
                    return (
                      <div className="inbox-item" tabIndex={-1} id={'inbox-' + item.id} key={item.id}>
                        <div className="inbox-left">
                          <div className={`inbox-icon-tile ${tile.cls}`}>
                            <RodeoIcon name={tile.ico} size={18} />
                          </div>
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div className="meta-inline" style={{ marginBottom: 3 }}>
                              <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
                                {item.categoryLabel}
                              </span>
                              {proj && (
                                <>
                                  <span className="meta-dot">·</span>
                                  <ProjectEmblemIcon emblem={proj.emblem} icon={proj.icon} size={13} />
                                  <span>{proj.name}</span>
                                </>
                              )}
                              <span className="meta-dot">·</span>
                              <span style={{ color: 'var(--text-muted)' }}>
                                {formatRelativeAndDate(item.createdAt)}
                              </span>
                            </div>
                            <div className="card-title">{item.title}</div>
                            <div className="card-desc">{item.summary}</div>
                          </div>
                        </div>

                        <div className="inbox-actions">
                          <Button
                            size="sm" variant={item.primaryAction === 'ship_commit_push' ? 'ship' : 'success'}
                            onClick={() => void handleInboxPrimary(item).catch(err => pushToast(err.message))}
                          >
                            <RodeoIcon
                              name={
                                item.primaryAction === 'ship_commit_push' ? 'ship' : 'checkCircle'
                              }
                              size={13.5}
                            />
                            <span>{item.primaryLabel}</span>
                          </Button>
                          {(item.runId || item.sessionId) && (
                            <Button
                              variant="outline" size="sm"
                              onClick={() =>
                                openRunInStudio((item.runId || item.sessionId)!, 'transcript')
                              }
                            >
                              {uiText('Inspect')}</Button>
                          )}
                          {item.kind === 'routine_failed' && item.routineId && (
                            <Button
                              variant="outline" size="sm"
                              onClick={() => { location.hash = referenceHref({ kind: 'routine', id: item.routineId })!; }}
                            >
                              {uiText('Inspect')}</Button>
                          )}
                          {item.goalId && item.primaryAction !== 'open_goal' && !item.runId && !item.sessionId && (
                            <Button
                              variant="outline" size="sm"
                              onClick={() => openGoal(item.goalId)}
                            >
                              {uiText('Open Goal')}</Button>
                          )}
                          <Button
                            variant="ghost" size="sm"
                            title={item.categoryLabel === 'ACP permission' ? uiText('Deny') : uiText('Dismiss')}
                            onClick={async () => {
                              await api.resolveInboxItem(item.id, 'dismiss');
                              await refreshSnapshot();
                            }}
                          >
                            {item.categoryLabel === 'ACP permission' ? uiText('Deny') : <RodeoIcon name="close" size={14} />}
                          </Button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {!!snapshot.projectSuggestions?.length && (
                <button type="button" className="inbox-suggestion-hint" onClick={() => setView('projects')}>
                  <RodeoIcon name="project" size={14} />
                  <span>
                    {snapshot.projectSuggestions.length} {uiText('repositories from your past sessions have no project yet')}</span>
                  <span className="inbox-suggestion-link">{uiText('Review')} <RodeoIcon name="arrowRight" size={12} /></span>
                </button>
              )}
              {workEntries.map(({ id, target, summary, failed }) => (
                <button type="button" key={id} className="inbox-suggestion-hint" onClick={() => setView(target)}>
                  <RodeoIcon name={workApps[id].icon} size={14} />
                  <span>{summary}{failed && (' ' + uiText('· last refresh failed'))}</span>
                  <span className="inbox-suggestion-link">{uiText('Open')} <RodeoIcon name="arrowRight" size={12} /></span>
                </button>
              ))}
              <div className="composer-shell">
                <UpgradeMentions
                  inputId="launch-task"
                  choices={qlMentions.choices}
                  selected={qlMentions.selected}
                  value={qlInput}
                  disabled={launching}
                  placeholder={
                    qlAttachments.attached
                      ? uiText('Describe what to do with the attachments…')
                      : qlMode === 'solo' || isAcp(qlProvider)
                        ? uiText('Direct run') + '…'
                        : uiText('Describe your task and drop files here. Rodeo will plan a Solo run or propose a Pipeline for approval…')
                  }
                  onChange={value => {
                    // Replacing the draft must not carry a GitHub write into an unrelated run.
                    qlDraft.edit({
                      text: value,
                      issue: qlIssue && value.split(/\s+/).includes(qlIssue.url) ? qlIssue : undefined,
                    });
                  }}
                  onPreview={() => void handleQuickLaunch()}
                  composer={{
                    message: qlMentions.message,
                    onPaste: qlAttachments.onPaste,
                    accessory: (recall.control || !isAcp(qlProvider)) && (<>
                      {recall.control}
                      {!isAcp(qlProvider) && (qlAgent === 'claude' || qlAgent === 'codex') && <AgentLibrary projects={projects} draft={{
                        projectId: qlProjectId || (activeProject !== 'all' ? activeProject : projects[0]?.id),
                        instruction: launchText, worktree: qlWorktree, agent: qlAgent, selected: recall.selectedCount, review: recall.review,
                      }} />}
                      {!isAcp(qlProvider) && <LaunchModelMenu
                        provider={qlAgent}
                        defaults={qlDefaults}
                        models={agentModels[qlAgent] ?? []}
                        value={qlOptions}
                        disabled={launching}
                        onChange={(next) => {
                          const agentOptions = { ...qlAgentOptions, [qlAgent]: next };
                          setQlAgentOptions(agentOptions);
                          saveLaunchPreferences({ agentOptions });
                        }}
                      />}
                    </>),
                  }}
                />
                {qlMentions.unresolved && !qlMentions.message && (
                  <p className="section-hint" role="alert">{uiText('Remove the incomplete reference and select it again with @.')}</p>
                )}
                {acpReason && <p className="section-hint" role="alert">{acpReason}</p>}
                {qlAttachments.previews}
                {qlIssue && (
                  <div className="launch-ticket">
                    {qlIssue.source === 'github' ? (
                      <>
                        {githubViewer ? <GithubAvatar user={githubViewer} size={20} /> : <RodeoIcon name="github" size={14} />}
                        <span>
                          {uiText('When work starts, assign')} <TicketAnchor ticket={qlIssue} /> {uiText('to')} {githubViewer ? '@' + githubViewer.login : uiText('me')} {uiText('and mark it in progress on GitHub.')}</span>
                      </>
                    ) : (
                      <>{uiText('Linked ticket')} <TicketAnchor ticket={qlIssue} /></>
                    )}
                    <Button variant="ghost" size="sm" disabled={launching} onClick={() => qlDraft.edit({ issue: undefined })}>
                      {uiText('Unlink')}</Button>
                  </div>
                )}
                <div className="composer-footer">
                  <div className="composer-controls">
                    {!isAcp(qlProvider) && (
                      <Picker<'auto' | 'solo'>
                        className="compact-select"
                        label={uiText('Planning options')}
                        value={qlMode}
                        disabled={launching}
                        onChange={(next) => {
                          setQlMode(next);
                          saveLaunchPreferences({ mode: next, pipeline: next === 'auto' });
                        }}
                        options={[
                          { value: 'auto', label: uiText('Auto'), detail: 'Solo / Pipeline' },
                          { value: 'solo', label: 'Solo', detail: uiText('Direct run') },
                        ]}
                      />
                    )}
                    <Picker
                      className="compact-select"
                      value={qlProjectId}
                      onChange={(next) => {
                        setQlProjectId(next);
                        saveLaunchPreferences({ projectId: next });
                      }}
                      label={uiText('Project')}
                      options={projectOptions(projects)}
                    />

                    <Picker
                      className="compact-select"
                      label={uiText('Quick Launch agent')}
                      value={qlProvider ?? ''}
                      onChange={(next) => {
                        const prov = (next as RunProvider) || undefined;
                        setQlProvider(prov);
                        saveLaunchPreferences({ pipeline: false, provider: prov ?? '' });
                      }}
                      options={[
                        {
                          value: '',
                          label: 'Default · ' + agentNames[defaultAgent],
                          icon: agentOptions.find((agent) => agent.value === defaultAgent)?.icon,
                          detail: uiText('Follows your choice in System → Overview. Rodeo still auto-plans a Pipeline when needed.'),
                        },
                        ...agentOptions.filter((agent) => agent.value !== defaultAgent),
                        ...acpOptions(snapshot.acpAgents, qlAttachments.imageAttached),
                      ]}
                    />

                    <Picker
                      className="compact-select"
                      value={qlGate}
                      onChange={(next) => {
                        setQlGate(next as RoutineGateMode);
                        saveLaunchPreferences({ gateMode: next as RoutineGateMode });
                      }}
                      label={uiText('Inbox review')}
                      options={gateOptions}
                    />

                    <Picker
                      className="compact-select"
                      label={uiText('Workspace')}
                      options={workspaceOptions}
                      value={qlWorktree ? 'worktree' : 'in-place'}
                      onChange={(v) => {
                        setQlWorktree(v === 'worktree');
                        saveLaunchPreferences({ worktree: v === 'worktree' });
                      }}
                    />
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginLeft: 'auto' }}>
                    <Dictation inputId="launch-task" value={qlInput} disabled={launching}
                      busy={setDictating} notify={pushToast}
                      edit={text => qlDraft.edit({ text, issue: qlIssue && text.split(/\s+/).includes(qlIssue.url) ? qlIssue : undefined })} />
                    {launching && <LaunchElapsed />}
                    <Button
                      variant="default"
                      size="sm"
                      className="studio-send"
                      aria-label={uiText('Run')}
                      busyLabel={launching && uiText('Starting…')}
                      disabled={dictating || !(qlMentions.hasRequest || qlAttachments.textAttached) || qlMentions.unresolved || !!acpReason}
                      title={isAcp(qlProvider) ? uiText('Start a Solo run with this ACP agent') :
                        qlMode === 'solo' ? uiText('Direct run') :
                        uiText('Press ⌘P or Ctrl+P anywhere to open Quick Launch. Rodeo decides Solo vs Pipeline (Pipelines always go through the Approve Gate first).')}
                      onClick={() => void handleQuickLaunch()}
                    >
                      <RunWord />
                    </Button>
                  </div>
                </div>
              </div>
            </FileDropZone>

            {/* RECENT RUNS & LINKED CLI SESSIONS */}
            <div className="section-bar" style={{ marginTop: 34 }}>
              <div className="section-title">
                <RodeoIcon name="run" size={16} style={{ color: 'var(--text-secondary)' }} />
                <span>{uiText('Recent Runs & Linked CLI Sessions')}</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Segments
                  label={uiText('Run origin')}
                  value={runOriginFilter}
                  onChange={setRunOriginFilter}
                  options={[
                    { value: 'all', label: uiText('All') },
                    { value: 'rodeo', label: uiText('Rodeo runs') },
                    { value: 'discovered', label: uiText('CLI discovered') },
                  ]}
                />
                <Button variant="ghost" size="sm" onClick={() => setView('runs')}>
                  {uiText('Open Studio')} <RodeoIcon name="arrowRight" size={13} />
                </Button>
              </div>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))',
                gap: 12,
              }}
            >
              {runs.filter((r) => runOriginFilter === 'all' || (runOriginFilter === 'discovered') === (r.origin === 'discovered_cli')).slice(0, 18).map((r) => {
                const proj = projectMap.get(r.projectId);
                const goal = r.goalId ? goalMap.get(r.goalId) : undefined;
                const phase = phaseFor(r);
                return (
                  <div
                    key={r.id}
                    className="card card-interactive"
                    onClick={() => openRunInStudio(r.id)}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8,
                        marginBottom: 8,
                      }}
                    >
                      <div className="meta-inline">
                        <ProviderTag provider={r.provider} />
                        {proj && (
                          <>
                            <ProjectEmblemIcon emblem={proj.emblem} icon={proj.icon} size={13} />
                            <span>{proj.name}</span>
                          </>
                        )}
                        <span className="meta-dot">·</span>
                        <span title={r.originLabel} style={{ color: 'var(--text-muted)', fontSize: 11 }}>
                          {runOriginTag(r)}
                        </span>
                      </div>
                      <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                        {phase ? (
                          <RunActivity label={phase} />
                        ) : (
                          formatRelativeAndDate(r.updatedAt)
                        )}
                      </span>
                    </div>
                    <div className="card-title">{r.title}</div>
                    <div className="card-desc" style={{ marginBottom: 11 }}>
                      {r.outcomeSummary || r.instruction.slice(0, 140)}
                    </div>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        fontSize: 11.5,
                        color: 'var(--text-muted)',
                        flexWrap: 'wrap',
                        gap: 6,
                      }}
                    >
                      <span className="meta-inline mono" style={{ fontSize: 11 }}>
                        <RodeoIcon name="branch" size={12.5} />
                        <span>{r.branchName || 'main'}</span>
                        {r.diffStat && (
                          <>
                            <span className="meta-dot">·</span>
                            <span>{r.diffStat}</span>
                          </>
                        )}
                      </span>
                      {r.ticket && <TicketAnchor ticket={r.ticket} />}
                      {goal ? (
                        <span className="tag-soft tag-goal">
                          <RodeoIcon name="goal" size={12} /> {goal.title}
                        </span>
                      ) : !r.ticket && (
                        <span>{uiText('One-off')}</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
            </>}
          </div>
        )}

        {isIntegrationId(view) && (
          <WorkItemsPage
            source={view}
            queue={snapshot.workQueue}
            projects={projects}
            activeProject={activeProject}
            onProjectChange={changeProject}
            mrReview={snapshot.mrReview}
            systemVersion={snapshot.systemVersion}
            ask={askAboutWorkItem}
            notify={pushToast}
            openSettings={() => setView('integrations')}
            openRun={(runId, tab = 'transcript') => openRunInStudio(runId, tab)}
            openUpgrade={isReviewSource(view) ? () => openUpgrades({ kind: 'mr_review', id: 'defaults' }) : undefined}
            refreshSnapshot={refreshSnapshot}
          />
        )}

        {/* ==================== VIEW 3: ROUTINES ==================== */}
        {view === 'routines' && (
          <Routines
            routines={routines} projects={projects} goals={goals} runs={runs} inbox={inbox}
            project={activeProject} projectFilter={projectFilter}
            filter={routineFilter} setFilter={setRoutineFilter}
            clearFilters={() => {
              setRoutineFilter('all');
              changeProject('all');
            }}
            open={openRoutine?.id} setOpen={setExpandedRoutineId} linked={card?.view === 'routines' ? card.id : undefined}
            create={() => setEditor({ kind: 'routine' })}
            edit={id => setEditor({ kind: 'routine', id })}
            remove={removeRoutine}
            openRun={openRunInStudio} refresh={refreshSnapshot} notify={pushToast}
          />
        )}

        {/* ==================== VIEW: DEDICATED MULTI-AGENT PIPELINES ==================== */}
        {view === 'pipelines' && (
          <PipelinesPage
            acpAgents={snapshot.acpAgents}
            agentDefaults={snapshot.agentDefaults}
            agentModels={agentModels}
            pipelines={pipelines}
            workItems={snapshot.workQueue?.items}
            projects={projects}
            activeProject={activeProject}
            projectFilter={projectFilter}
            selectedId={activePipelineId}
            onSelect={setActivePipelineId}
            onOlderPipeline={rememberPipeline}
            onDelete={id => setOlderItems(items => items.filter(item => item.view !== 'pipelines' || item.id !== id))}
            liveProgressMap={liveProgressMap}
            defaultProvider={defaultAgent}
            refreshSnapshot={refreshSnapshot}
            onSwitchedToSolo={(nextId) => openRunInStudio(nextId, 'transcript')}
            onShipPromoted={(proj, cmd, wtPath) => void openShipModal(proj, cmd, undefined, wtPath)}
            notify={pushToast}
          />
        )}

        {/* ==================== VIEW 4: UNIFIED RUNS STUDIO ==================== */}
        {view === 'runs' && (
          <div className="view-flush">
            <div
              className={
                'studio-layout' +
                (showRunDetails && activeRunRecord ? ' with-details' : '') +
                (runsListCollapsed ? ' list-collapsed' : '')
              }
              onKeyDown={(e) => {
                if (e.key === 'Escape' && !e.defaultPrevented) setShowRunDetails(false);
              }}
            >
              <div className="studio-list" id="runs-list-rail" hidden={runsListCollapsed}>
                <div className="run-search">
                  <div className="run-list-head">
                    <h2>{uiText('Runs')} <span>{runsCountLabel}</span></h2>
                    {projectFilter}
                    {shipMenu}
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="runs-rail-toggle"
                      aria-controls="runs-list-rail"
                      aria-expanded={!runsListCollapsed}
                      aria-label={uiText('Collapse runs list')}
                      title={uiText('Collapse runs list')}
                      onClick={toggleRunsList}
                    >
                      <PanelLeftClose size={14} />
                    </Button>
                  </div>
                  <label>
                    <RodeoIcon name="search" size={14} />
                    <Input
                      type="search"
                      value={studioSearch}
                      onChange={(e) => setStudioSearch(e.target.value)}
                      aria-label={uiText('Filter runs and CLI sessions')}
                      placeholder={uiText('Filter runs and sessions')}
                    />
                  </label>
                </div>
                {!filteredRuns.length && <p className="transcript-empty">{uiText('No matching runs')}</p>}
                {sidebarRows.map(({ run: r, phase }) => (
                  <RunListItem
                    key={r.id}
                    run={r}
                    project={projectMap.get(r.projectId)}
                    selected={activeRunRecord?.id === r.id || activeRunRecord?.sessionId === r.id}
                    phase={phase}
                    onSelect={() => openRunInStudio(r.id, studioTab)}
                  />
                ))}
              </div>

              {/* CENTER PANE: TRANSCRIPT / DIFF / LIVE TUI */}
              <FileDropZone className="studio-center" drafts={drafts} notify={pushToast}
                draftKey={showSoloComposer ? `solo:${soloComposerId}` : undefined}>
                {activeRunRecord ? (
                  <>
                    <div className="studio-header">
                      {runsListCollapsed && (
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          className="runs-rail-toggle"
                          aria-controls="runs-list-rail"
                          aria-expanded={false}
                          aria-label={uiText('Show runs list')}
                          title={uiText('Show runs list')}
                          onClick={toggleRunsList}
                        >
                          <PanelLeftOpen size={15} />
                        </Button>
                      )}
                      <div className="studio-identity">
                        <div className="session-meta">
                          <ProviderTag provider={activeRunRecord.provider} />
                          {activePhase ? <RunActivity label={activePhase} /> : (
                            <span className="studio-state" data-status={activeRunRecord.status}>
                              {activeRunRecord.status.replaceAll('_', ' ')}
                            </span>
                          )}
                          {activeDetail?.kind === 'solo' && activeDetail.solo.provider === 'agy' &&
                            activeDetail.solo.autonomyMode === 'supervised' && (
                              <span title={uiText('Commands that need approval must be retried in Live TUI.')}>{uiText('Supervised')}</span>
                            )}
                          {projectMap.get(activeRunRecord.projectId)?.name}
                          <RunWorkspace branch={workspaceBranch} path={workspacePath} notify={pushToast} />
                          {activeRunRecord.sessionKind === 'solo' && activeRunRecord.sessionId && (
                            <SessionTicket key={activeRunRecord.id} compact ticket={activeRunRecord.ticket} items={snapshot.workQueue?.items}
                              save={async url => {
                                await api.setRunTicket(activeRunRecord.id, url);
                                await refreshSnapshot();
                                if (!runs.includes(activeRunRecord)) await loadRunDetail(activeRunId, transcriptHighlight);
                              }} />
                          )}
                          {activeRunRecord.goalId && goalMap.get(activeRunRecord.goalId) && (
                            <span className="run-goal">
                              <RodeoIcon name="goal" size={12} />{' '}
                              {goalMap.get(activeRunRecord.goalId)!.title}
                            </span>
                          )}
                        </div>
                        <h2 title={activeRunRecord.title}>{activeRunRecord.title}</h2>
                      </div>
                      <div className="studio-actions">
                        <Segments
                          label={uiText('Run details')}
                          value={studioTab}
                          onChange={setStudioTab}
                          options={[
                            {
                              value: 'transcript',
                              label: uiText('Transcript'),
                              icon: <RodeoIcon name="run" size={13} />,
                            },
                            {
                              value: 'diff',
                              label: uiText('Diff'),
                              icon: <RodeoIcon name="diff" size={13} />,
                            },
                            {
                              value: 'tui',
                              label: isAcp(activeRunRecord.provider) ? 'Shell' : uiText('Live TUI'),
                              icon: <RodeoIcon name="terminal" size={13} />,
                            },
                          ]}
                        />

                        <Button
                          variant="ghost" size="sm"
                          aria-expanded={showRunDetails}
                          aria-controls={showRunDetails ? 'run-details' : undefined}
                          onMouseDown={(event) => {
                            // Keep the transcript selection available for Save to Memory.
                            if (!showRunDetails && window.getSelection()?.isCollapsed === false) event.preventDefault();
                          }}
                          onClick={() => setShowRunDetails(!showRunDetails)}
                        >
                          <PanelRight size={14} /> {uiText('Details')}</Button>
                      </div>
                    </div>

                    {setupBlocked && (
                      <div className="worktree-state" role="status" data-status={setup.status}>
                        <span>{setup.message}</span>
                        {setup.status === 'failed' && activeDetail?.kind === 'solo' &&
                          <ActionButton size="sm" busyLabel="Retrying…" onFailure={pushToast} action={async () => {
                            await api.retryWorktreeSetup(activeDetail.solo.id);
                            await loadRunDetail(activeRunId, transcriptHighlight);
                          }}>{uiText('Retry setup')}</ActionButton>}
                      </div>
                    )}
                    <div className="studio-body" ref={studioBodyRef} onScroll={event => {
                      if (studioTab !== 'transcript') return;
                      const body = event.currentTarget;
                      followLatest.current = body.scrollHeight - body.scrollTop - body.clientHeight < 56;
                      setShowLatest(!followLatest.current);
                    }}>
                      {studioTab === 'diff' && (
                        workspacePath && setup?.status !== 'removed' && (activeDetail || detailError) ? (
                          <Suspense fallback={<p className="transcript-empty" role="status"><LoadingScene>{uiText('Loading workspace…')}</LoadingScene></p>}>
                            <WorkspaceDiff
                              key={JSON.stringify([activeRunId, workspacePath])}
                              path={workspacePath}
                              base="main"
                              updatedAt={activeRunRecord.updatedAt}
                            />
                          </Suspense>
                        ) : (
                          <p className="transcript-empty" role="status">
                            {activeDetail || detailError ? uiText('No workspace for this run.') : <LoadingScene>{uiText('Loading workspace…')}</LoadingScene>}
                          </p>
                        )
                      )}

                      {studioTab === 'tui' && activeDetail && !setupBlocked && (
                        <div className="terminal-window">
                          <div className="terminal-topbar">
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <RodeoIcon name="terminal" size={14} />
                              <span className="mono" title={ptyMode === 'agent' ? undefined : shellPath}>
                                {ptyMode === 'agent'
                                  ? `${activeRunRecord.provider} --resume ${
                                      activeDetail.solo.nativeId || activeDetail.solo.id
                                    }`
                                  : `zsh (${shellPath.split('/').filter(Boolean).at(-1) ?? shellPath})`}
                              </span>
                            </div>
                            <div style={{ display: 'flex', gap: 6 }}>
                              {!isAcp(activeRunRecord.provider) && <Button
                                size="sm" variant={ptyMode === 'agent' ? 'default' : 'outline'}
                                onClick={() => setPtyMode('agent')}
                              >
                                {uiText('Agent TUI')}</Button>}
                              <Button
                                size="sm" variant={ptyMode === 'zsh' ? 'default' : 'outline'}
                                onClick={() => setPtyMode('zsh')}
                              >
                                {uiText('Workspace Shell (zsh)')}</Button>
                              <Button
                                variant="ghost" size="sm"
                                onClick={() => setPtyEpoch((e) => e + 1)}
                              >
                                {uiText('Reconnect')}</Button>
                            </div>
                          </div>
                          <Suspense fallback={<LoadingScene>{uiText('Loading terminal…')}</LoadingScene>}>
                            <PtyTerminal
                              minHeight={0}
                              key={`${activeSessionTargetId}-${ptyMode}-${ptyEpoch}`}
                              ptyKey={`${activeSessionTargetId}:${ptyMode}`}
                              provider={
                                ptyMode === 'zsh' || activeRunRecord.provider === 'shell' || isAcp(activeRunRecord.provider)
                                  ? 'zsh'
                                  : activeRunRecord.provider
                              }
                              cwd={activeDetail.solo.worktreePath || activeDetail.solo.cwd}
                              nativeSessionId={ptyMode === 'agent' ? activeDetail.solo.nativeId : undefined}
                              autonomyMode={activeDetail.solo.autonomyMode}
                            />
                          </Suspense>
                        </div>
                      )}

                      {studioTab === 'transcript' && (
                        <div className="reading-column">
                          <div className="transcript-toolbar">
                            <span title={activeRunRecord.repoPath}>
                              {activeRunRecord.originLabel}
                              {activeRunRecord.repoPath && ' · ' + activeRunRecord.repoPath.split('/').filter(Boolean).at(-1)}
                            </span>
                            {totalTurns && totalTurns > (transcriptRows?.length ?? 0) ? (
                              <Button size="sm" variant="outline" onClick={() => setFullHistory(activeRunId)}>
                                {uiText('Load all')} {totalTurns} {uiText('entries')}</Button>
                            ) : null}
                            <Picker
                              className="compact-select"
                              value={stepExpandMode}
                              onChange={setStepExpandMode}
                              label={uiText('Step display')}
                              options={[
                                { value: 'compact', label: uiText('Grouped activity') },
                                { value: 'messages', label: uiText('Messages only') },
                                { value: 'recent', label: uiText('Recent steps') },
                                { value: 'all', label: uiText('All steps') },
                              ]}
                            />
                          </div>
                          {activeDetail?.kind === 'solo' && activeDetail.solo.provider === 'agy' &&
                            activeDetail.solo.transcriptPath?.endsWith('/transcript.jsonl') && (
                            <p className="transcript-empty" role="status">
                              {uiText('Only Antigravity’s short log is available. Some messages may be incomplete.')}</p>
                          )}
                          {activeDetail ? (
                            <Transcript
                              key={activeRunId}
                              messages={activeDetail.solo.messages || []}
                              session={activeDetail.solo}
                              highlight={transcriptHighlight}
                              mode={stepExpandMode}
                              live={liveProgress}
                            />
                          ) : (
                            <p className="transcript-empty" role="status">
                              {detailError ? uiText('Transcript unavailable for this run.') : <LoadingScene>{uiText('Loading transcript…')}</LoadingScene>}
                            </p>
                          )}
                        </div>
                      )}
                    </div>

                    {studioTab === 'transcript' && showLatest && (
                      <div className="studio-latest">
                        <Button variant="outline" size="sm" onClick={jumpToLatest}>
                          <ChevronDown size={14} /> {uiText('Jump to latest')}</Button>
                      </div>
                    )}
                    {/* STUDIO FOLLOW-UP COMPOSER: Diff and Live TUI keep the full height. The draft outlives the tab. */}
                    {showSoloComposer && studioTab === 'transcript' && (
                        <RunComposer
                          key={soloComposerId}
                          drafts={drafts}
                          targetId={soloComposerId}
                          solo={activeDetail?.solo}
                          live={liveProgress}
                          models={soloProvider && !isAcp(soloProvider)
                            ? [...(agentModels[soloProvider] ?? []), snapshot?.agentDefaults?.[soloProvider].model ?? '']
                            : []}
                          onSettingsSaved={settings => setActiveDetail(current =>
                            current?.kind === 'solo' && current.solo.id === soloComposerId
                              ? { ...current, solo: { ...current.solo, settings } } : current)}
                          changingAutonomy={changingAutonomy}
                          projectId={activeRunRecord.projectId}
                          onCancel={activeDetail?.kind === 'solo' && activeDetail.solo.status === 'running'
                            ? async () => {
                                await api.stopSolo(activeDetail.solo.id);
                                await refreshSnapshot();
                              }
                            : undefined}
                          notify={pushToast}
                        />
                      )}
                  </>
                ) : (
                  <div style={{ padding: 32, color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 10 }}>
                    {runsListCollapsed && (
                      <Button
                        variant="outline"
                        size="sm"
                        aria-controls="runs-list-rail"
                        aria-expanded={false}
                        onClick={toggleRunsList}
                      >
                        <PanelLeftOpen size={14} /> {uiText('Show runs')}
                      </Button>
                    )}
                    {uiText('Select a Run on the left to inspect its transcript, diff, or live TUI.')}</div>
                )}
              </FileDropZone>

              {/* RIGHT PANE: RUN METADATA, GOAL LINK & ZERO-AI SHIP */}
              {activeRunRecord && showRunDetails && (
                <div className="studio-right" id="run-details">
                  <Button variant="ghost" size="sm" className="details-close" onClick={() => setShowRunDetails(false)}>
                    <RodeoIcon name="close" size={14}/> {uiText('Close details')}</Button>
                  {showSoloComposer && (!setupBlocked ||
                    (setup.status === 'running' && activeDetail?.kind === 'solo' && activeDetail.solo.status === 'running')) && (
                    <SoloCommands key={soloComposerId} id={soloComposerId} drafts={drafts}
                      onInsert={() => {
                        if (!wideStudio) setShowRunDetails(false);
                        // The composer only exists on the Transcript tab.
                        setStudioTab('transcript');
                        requestAnimationFrame(() => document.getElementById('run-follow-up')?.focus());
                      }} />
                  )}
                  <div className={showSoloComposer ? "solo-facts" : "card"}>
                    <div
                      style={{
                        fontSize: 11.5,
                        fontWeight: 600,
                        color: 'var(--text-secondary)',
                        marginBottom: 10,
                      }}
                    >
                      {uiText('Run Record')}</div>
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 7,
                        fontSize: 12,
                      }}
                    >
                      {!showSoloComposer && (
                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                          <span style={{ color: 'var(--text-muted)' }}>{uiText('Origin')}</span>
                          <span>{activeRunRecord.originLabel}</span>
                        </div>
                      )}
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span style={{ color: 'var(--text-muted)' }}>{uiText('Status')}</span>
                        <strong>{activePhase || activeRunRecord.status}</strong>
                      </div>
                      {activeRunRecord.sessionKind === 'solo' && activeDetail?.kind === 'solo' && (
                        <SessionCost key={activeDetail.solo.id} session={activeDetail.solo} liveUsd={liveProgress?.costUsd} />
                      )}
                      {activeDetail?.kind === 'solo' && activeDetail.solo.canChangeAutonomy && (
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span style={{ color: 'var(--text-muted)' }}>{uiText('Permissions')}</span>
                          <Picker<AutonomyMode>
                            className="compact-select"
                            label={uiText('Session permissions')}
                            value={activeDetail.solo.autonomyMode ?? 'autonomous'}
                            disabled={changingAutonomy}
                            options={[
                              { value: 'supervised', label: uiText('Supervised'), detail: activeDetail.solo.provider === 'agy'
                                ? uiText('Use Live TUI for commands that need approval.') : uiText('Use the agent’s supervised mode.') },
                              { value: 'autonomous', label: uiText('Autonomous'), detail: uiText('Run commands and tools without approval.') },
                            ]}
                            onChange={async mode => {
                              const id = activeDetail.solo.id;
                              setChangingAutonomy(true);
                              try {
                                await api.setSoloAutonomy(id, mode);
                                setActiveDetail(current => current?.kind === 'solo' && current.solo.id === id
                                  ? { ...current, solo: { ...current.solo, autonomyMode: mode } } : current);
                                pushToast('Session is now ' + mode + '.');
                              } catch (error) {
                                pushToast((error as Error).message);
                              } finally {
                                setChangingAutonomy(false);
                              }
                            }}
                          />
                        </div>
                      )}
                      {(!showSoloComposer || activeRunRecord.measuredValue) && (
                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                          <span style={{ color: 'var(--text-muted)' }}>{uiText('Metric')}</span>
                          <span className="mono" style={{ color: 'var(--accent-bright)' }}>
                            {activeRunRecord.measuredValue || '—'}
                          </span>
                        </div>
                      )}
                      {!showSoloComposer && activeRunRecord.ticket && (
                        <div className="ticket-record">
                          <span>{uiText('Ticket')}</span>
                          <TicketAnchor ticket={activeRunRecord.ticket} />
                        </div>
                      )}
                      {activeRunRecord.prUrl && (
                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                          <span style={{ color: 'var(--text-muted)' }}>{uiText('Code review')}</span>
                          <a
                            href={/^https?:\/\//i.test(activeRunRecord.prUrl) ? activeRunRecord.prUrl : undefined}
                            target="_blank"
                            rel="noreferrer"
                            className="md-link mono"
                            style={{ fontSize: 11 }}
                          >
                            {mergeRequestNumber ? 'Open MR !' + mergeRequestNumber : pullRequestNumber ? 'Open PR #' + pullRequestNumber : uiText('Open PR')}
                          </a>
                        </div>
                      )}
                    </div>

                  </div>

                  <RunActions key={`actions:${activeRunRecord.id}`} solo={activeRunRecord.sessionKind === 'solo'}>
                    {reviewSource && isReviewSource(reviewSource) && (
                      <ActionButton
                        variant="outline" size="sm"
                        disabled={['running', 'collaborating'].includes(activeRunRecord.status)}
                        title={['running', 'collaborating'].includes(activeRunRecord.status)
                          ? uiText('Wait for the current pass to finish')
                          : uiText('Review again in this session with the current instructions')}
                        busyLabel="Starting…"
                        onFailure={pushToast}
                        action={async () => {
                          await api.reviewRequest(reviewSource, { runId: activeRunRecord.id });
                          pushToast('Reviewing again in this session');
                        }}
                      >
                        <RodeoIcon name="refresh" size={13} /> {uiText('Review again')}</ActionButton>
                    )}
                    {activeRunRecord.sessionKind === 'solo' && (
                      <ActionButton
                        variant="outline"
                        size="sm"
                        title={uiText('Ask Rodeo to re-plan this request as a multi-agent Pipeline (stops at Approve Gate first)')}
                        busyLabel="Planning…"
                        onFailure={pushToast}
                        action={async () => {
                          const drafted = await api.createPipelineDraft({
                            sourceRunId: activeRunRecord.id,
                            projectId: activeRunRecord.projectId,
                            goalId: activeRunRecord.goalId,
                            title: activeRunRecord.title,
                            objective: activeRunRecord.instruction,
                            repoPath: activeRunRecord.repoPath,
                          });
                          await refreshSnapshot();
                          openRunInStudio(drafted.run.id, 'transcript');
                          pushToast('Drafted Pipeline plan — approve the gate to launch');
                        }}
                      >
                        <RodeoIcon name="routine" size={13} /> {uiText('Re-plan as Pipeline')}</ActionButton>
                    )}
                    {activeRunRecord.sessionKind === 'solo' && (
                      <Button
                        variant="outline" size="sm"
                        title={uiText('Save this request as a reusable Routine')}
                        onClick={() => setEditor({
                          kind: 'routine',
                          seed: {
                            title: activeRunRecord.title,
                            prompt: activeRunRecord.instruction || activeRunRecord.title,
                            repoPath: activeRunRecord.repoPath,
                          },
                        })}
                      >
                        <RodeoIcon name="routine" size={13} /> {uiText('Save as Routine')}</Button>
                    )}
                    {studioTab === 'transcript' && projectMap.has(activeRunRecord.projectId) && (
                      <SaveFromRun
                        key={activeRunRecord.id}
                        project={projectMap.get(activeRunRecord.projectId)!}
                        runId={activeRunRecord.id}
                        body={studioBodyRef}
                        notify={pushToast}
                      />
                    )}
                    {activeRunRecord.sessionKind !== 'solo' && goalViews && (
                      <goalViews.Metrics key={activeRunRecord.id + '-' + activeRunRecord.goalId}
                        runId={activeRunRecord.id} goal={goalMap.get(activeRunRecord.goalId || '')}
                        refresh={refreshSnapshot} toast={pushToast} />
                    )}
                    {activeRunRecord.sessionKind !== 'solo' && goalViews && (
                      <goalViews.Link run={activeRunRecord} goals={goals} refresh={refreshSnapshot} toast={pushToast} />
                    )}

                    {activeRunRecord.sessionKind !== 'solo' && !!projectMap.get(activeRunRecord.projectId)?.shipCommands.length && (
                      <div className="card">
                        <div
                          style={{
                            fontSize: 11.5,
                            fontWeight: 600,
                            color: 'var(--text-secondary)',
                            marginBottom: 8,
                          }}
                        >
                          {uiText('Zero-AI Ship ·')} {projectMap.get(activeRunRecord.projectId)!.name}
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                          {projectMap.get(activeRunRecord.projectId)!.shipCommands.map((sc) => (
                            <Button
                              key={sc.id}
                              variant="ship"
                              style={{ justifyContent: 'space-between' }}
                              onClick={() =>
                                void openShipModal(
                                  projectMap.get(activeRunRecord.projectId)!,
                                  sc,
                                  undefined,
                                  activeRunRecord.worktreePath || activeRunRecord.repoPath
                                )
                              }
                            >
                              <span
                                style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}
                              >
                                <RodeoIcon name={sc.icon as IconName} size={13.5} />
                                <span>{sc.label}</span>
                              </span>
                              <span className="mono" style={{ fontSize: 10.5, opacity: 0.8 }}>
                                {uiText('0 tokens')}</span>
                            </Button>
                          ))}
                        </div>
                      </div>
                    )}

                    {activeSessionTargetId && (
                      <Button
                        variant="outline" size="sm"
                        onClick={async () => {
                          pushToast('Distilling reusable rule from session…');
                          const res = await api.distillRule(activeSessionTargetId);
                          await refreshSnapshot();
                          pushToast(`Proposed rule: "${res.rule.title}"`);
                        }}
                      >
                        <RodeoIcon name="rules" size={13.5} /> {uiText('Distill Lesson to Shared Rules')}</Button>
                    )}
                  </RunActions>
                </div>
              )}
            </div>
          </div>
        )}

        {/* ==================== VIEW 7: PROJECTS & LEARNED RULES ==================== */}
        {view === 'projects' && (
          <div className="view-container">
            <div className="page-head">
              <div>
                <h2 className="page-title">
                  <RodeoIcon name="project" size={19} style={{ color: 'var(--accent-bright)' }} />
                  <span>{uiText('Projects & Shipping Pipelines')}</span>
                </h2>
                <p className="page-sub">
                  {uiText('See Git remotes and branches for each repository, manage shipping commands, and share rules across agents.')}</p>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <Button variant="outline" onClick={() => setEditor({ kind: 'rule' })}>
                  <RodeoIcon name="rules" size={14} /> {uiText('New Shared Rule')}</Button>
                <Button variant="default" onClick={() => setEditor({ kind: 'project' })}>
                  <RodeoIcon name="plus" size={14} /> {uiText('Add Project')}</Button>
              </div>
            </div>

            <ProjectSuggestions
              suggestions={snapshot.projectSuggestions ?? []}
              refresh={refreshSnapshot}
              notify={pushToast}
            />

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(min(430px, 100%), 1fr))',
                gap: 14,
              }}
            >
              {projects.map((p) => (
                <div className="card" tabIndex={-1} id={'projects-' + p.id} key={p.id}>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      marginBottom: 10,
                      flexWrap: 'wrap',
                      gap: 8,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                      <ProjectEmblemIcon emblem={p.emblem} icon={p.icon} size={18} />
                      <span className="card-title" style={{ fontSize: 15 }}>
                        {p.name}
                      </span>
                      <Button variant="outline" size="sm" onClick={() => openUpgrades({ kind: 'project', id: p.id })}>
                        {uiText('Edit')}</Button>
                      <ActionButton
                        variant="ghost"
                        size="sm"
                        title={
                          p.icon?.source === 'repo'
                            ? `Discovered from ${p.icon.relPath ?? 'repository'} · Click to rescan`
                            : uiText('Discover repo icon or generate a new custom icon')
                        }
                        busyLabel="Designing…"
                        onFailure={pushToast}
                        action={async () => {
                          const { icon } = await api.regenerateProjectIcon(p.id);
                          await refreshSnapshot();
                          pushToast(
                            icon.source === 'repo'
                              ? `Loaded icon from ${icon.relPath ?? 'repository'}`
                              : `Generated custom icon for ${p.name}`
                          );
                        }}
                      >
                        <RodeoIcon name="spark" size={13} /> {uiText('Icon')}</ActionButton>
                    </div>
                    <div className="project-links">
                      <ProjectWorktreeButton project={p} />
                      {snapshot.systemVersion !== undefined && (
                        <DeleteItem
                          compact
                          kind="project"
                          title={p.name}
                          text={uiText('Delete project')}
                          description={uiText('This removes the project, its routines, MCP settings and worktree settings from Rodeo. Repository files, worktrees and run history stay intact.')}
                          remove={async () => {
                            await api.deleteProject(p.id, snapshot.systemVersion!);
                            await refreshSnapshot();
                            pushToast(`Deleted project · ${p.name}`);
                          }}
                        />
                      )}
                      {githubIssues?.has(p) && (
                        <Button
                          variant="outline"
                          size="sm"
                          aria-label={`Open GitHub issues for ${p.name}`}
                          onClick={() => { changeProject(p.id); setView('github'); }}
                        >
                          <RodeoIcon name="github" size={13} />
                          {githubIssues.get(p)?.length} {githubIssues.get(p)?.length === 1 ? uiText('issue') : uiText('issues')}
                        </Button>
                      )}
                      <span className="tag-soft mono">
                        {p.githubRemote ? `CI · ${p.githubRemote} · ${p.ciStatus}` : p.ciStatus}
                      </span>
                    </div>
                  </div>

                  <ProjectRepositories repos={p.repos} vcs={vcs} />

                  <div
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      color: 'var(--text-muted)',
                      marginBottom: 5,
                    }}
                  >
                    {uiText('Telemetry & Discovery')}</div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
                    {p.dataSources.map((d) => (
                      <span key={d} className="tag-soft">
                        <RodeoIcon name="check" size={12} /> {d}
                      </span>
                    ))}
                    <span className="tag-soft">
                      <RodeoIcon name="terminal" size={12} /> {p.sessionCount || 0} {uiText('runs linked')}</span>
                  </div>

                  <div
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      color: 'var(--text-muted)',
                      marginBottom: 6,
                    }}
                  >
                    {uiText('Zero-AI Shipping Commands')}</div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {p.shipCommands.map((sc) => (
                      <Button
                        key={sc.id}
                        variant="ship" size="sm"
                        onClick={() => void openShipModal(p, sc)}
                      >
                        <RodeoIcon name={sc.icon as IconName} size={13} />
                        <span>{sc.label}</span>
                      </Button>
                    ))}
                  </div>
                </div>
              ))}
            </div>

            {/* LEARNED RULES SECTION */}
            <div className="section-bar" style={{ marginTop: 28 }}>
              <div className="section-title">
                <RodeoIcon name="rules" size={16} style={{ color: 'var(--accent-bright)' }} />
                <span>{uiText('Shared Agent Rules (CLAUDE.md · AGENTS.md · .gemini)')}</span>
              </div>
              <span className="section-hint">
                {uiText('Sync conventions across Claude Code, Codex, and Antigravity')}</span>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {rules.map((r) => (
                <div className="card" tabIndex={-1} id={'rules-' + r.id} key={r.id}>
                  <div className="card-top">
                    <div>
                      <div className="card-title">{r.title}</div>
                      <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 2 }}>
                        {r.source} {uiText('· Repo:')} <span className="mono">{r.targetRepo}</span>
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <Button variant="outline" size="sm" onClick={() => openUpgrades({ kind: 'rule', id: r.id })}>
                        {uiText('Edit')}</Button>
                      <Button
                        variant="success" size="sm"
                        onClick={async () => {
                          const res = await api.syncRule(r.id);
                          await refreshSnapshot();
                          pushToast(`Synced rule to ${res.writtenFiles.length} instruction files`);
                        }}
                      >
                        {r.status === 'synced' ? uiText('Re-sync Files') : uiText('Sync to Repo Files')}
                      </Button>
                      <Button
                        variant="ghost" size="sm"
                        onClick={async () => {
                          await api.dismissRule(r.id);
                          await refreshSnapshot();
                        }}
                      >
                        {uiText('Dismiss')}</Button>
                    </div>
                  </div>
                  <div className="rule-snippet">{r.ruleContent}</div>
                </div>
              ))}
            </div>
          </div>
        )}
        </Suspense>
        </ErrorBoundary>}
      </main>

      {/* ==================== MODAL 1: ZERO-AI SMART SHIP ==================== */}
      {shipModalOpen && shipProject && shipCommand && (
        <dialog
          ref={shipDialogRef}
          className="modal"
          aria-labelledby="ship-modal-title"
          onCancel={(e) => {
            e.preventDefault();
            if (!shippingBusy) setShipModalOpen(false);
          }}
          onClick={(e) => {
            if (e.target === e.currentTarget && !shippingBusy) setShipModalOpen(false);
          }}
        >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: 14,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                <ProviderTag provider="shell" label="Zero-AI Ship" />
                <h3 id="ship-modal-title" style={{ fontSize: 15, fontWeight: 600 }}>
                  {shipProject.name} · {shipCommand.label}
                </h3>
              </div>
              <Button variant="ghost" size="sm" disabled={shippingBusy} onClick={() => setShipModalOpen(false)}>
                {uiText('Close')}</Button>
            </div>

            {shipCommand.kind === 'git_commit_push' ? (
              <div>
                <div
                  style={{
                    fontSize: 12.5,
                    color: 'var(--text-secondary)',
                    marginBottom: 12,
                  }}
                >
                  {uiText('Executes deterministically via local')} <code className="mono">git</code> {uiText('with')}{' '}
                  <strong>{uiText('0 agent tokens')}</strong>{uiText('. Untracked credential files are automatically blocked.')}</div>

                {!shipPreview ? (
                  <div className="card" style={{ marginBottom: 12 }}>
                    <Orbit /> {uiText('Inspecting repository status…')}</div>
                ) : shipPreview.files.length === 0 ? (
                  <div className="card" style={{ marginBottom: 12, color: 'var(--text-secondary)' }}>
                    {uiText('Working tree at')} <code className="mono">{shipPreview.repoPath}</code> (
                    <code className="mono">{shipPreview.branch}</code>{uiText(') has no uncommitted files.')}</div>
                ) : (
                  <>
                    <div
                      style={{
                        background: 'var(--bg-input)',
                        border: '1px solid var(--border)',
                        borderRadius: 10,
                        padding: 12,
                        marginBottom: 12,
                        maxHeight: 240,
                        overflowY: 'auto',
                      }}
                    >
                      <div
                        style={{
                          fontSize: 11,
                          fontWeight: 600,
                          color: 'var(--text-muted)',
                          marginBottom: 8,
                        }}
                      >
                        {uiText('Files on branch')} {shipPreview.branch} ({shipPreview.repoPath})
                      </div>
                      {shipPreview.files.map((f) => (
                        <label
                          key={f.path}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 9,
                            marginBottom: 7,
                            fontSize: 12,
                            color: f.blockedReason ? 'var(--warn)' : 'var(--text-primary)',
                          }}
                        >
                          <TickBox
                            label={'Include ' + f.path}
                            disabled={!!f.blockedReason}
                            checked={!!shipSelectedFiles[f.path] && !f.blockedReason}
                            onChange={(checked) =>
                              setShipSelectedFiles((prev) => ({ ...prev, [f.path]: checked }))
                            }
                          />
                          <span className="mono">
                            {f.status} {f.path}
                          </span>
                          {f.blockedReason ? (
                            <span
                              className="tag-soft"
                              style={{
                                marginLeft: 'auto',
                                color: 'var(--warn)',
                                borderColor: 'color-mix(in srgb, var(--warn) 35%, transparent)',
                              }}
                            >
                              {uiText('Blocked ·')} {f.blockedReason}
                            </span>
                          ) : (
                            <span
                              className="mono"
                              style={{ color: 'var(--success)', marginLeft: 'auto', fontSize: 11 }}
                            >
                              +{f.additions} -{f.deletions}
                            </span>
                          )}
                        </label>
                      ))}
                    </div>

                    <div style={{ marginBottom: 14 }}>
                      <label
                        style={{
                          fontSize: 11,
                          color: 'var(--text-secondary)',
                          display: 'block',
                          marginBottom: 5,
                        }}
                      >
                        {uiText('Commit Message')}</label>
                      <Input
                        className="mono"
                        style={{ width: '100%' }}
                        value={shipCommitMsg}
                        onChange={(e) => setShipCommitMsg(e.target.value)}
                      />
                    </div>
                  </>
                )}

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                  <Button variant="ghost" onClick={() => setShipModalOpen(false)}>
                    {uiText('Cancel')}</Button>
                  <Button
                    variant="ship"
                    busyLabel={shippingBusy && 'Pushing…'}
                    disabled={
                      !shipPreview ||
                      Object.values(shipSelectedFiles).filter(Boolean).length === 0
                    }
                    onClick={() => void handleConfirmShip()}
                  >
                    <RodeoIcon name="ship" size={13.5} />
                    <span>{uiText('Confirm Commit & Push')}</span>
                  </Button>
                </div>
              </div>
            ) : (
              <div>
                <div
                  style={{
                    fontSize: 12.5,
                    color: 'var(--text-secondary)',
                    marginBottom: 12,
                  }}
                >
                  {uiText('Confirm deterministic project command (0 AI tokens, full output logged to Runs):')}</div>
                <div className="diff-box" style={{ marginBottom: 14 }}>
                  {`$ cd ${shipCommand.cwd || shipProject.primaryRepo}\n$ ${shipCommand.command}`}
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                  <Button variant="ghost" onClick={() => setShipModalOpen(false)}>
                    {uiText('Cancel')}</Button>
                  <Button
                    variant="ship"
                    busyLabel={shippingBusy && 'Executing…'}
                    onClick={() => void handleConfirmShip()}
                  >
                    <RodeoIcon name="deploy" size={13.5} />
                    <span>{uiText('Execute Now (0 tokens)')}</span>
                  </Button>
                </div>
              </div>
            )}
        </dialog>
      )}

      {editor?.kind === 'routine' && (
        <RoutineEditor
          routine={routines.find(r => r.id === editor.id)}
          seed={editor.seed}
          projects={projects}
          goals={goals}
          defaultProject={selectedProject}
          defaultAgent={defaultAgent}
          close={() => setEditor(null)}
          saved={(routine, created) => void routineSaved(routine, created)}
        />
      )}
      {editor && editor.kind !== 'routine' && (
        <DefinitionEditor
          target={editor}
          projects={projects}
          goals={goals}
          defaultProject={selectedProject}
          defaultAgent={defaultAgent}
          onClose={() => setEditor(null)}
          onSaved={(projectId, newGoalId) => {
            setEditor(null);
            if (projectId && !matchesActiveProject(projectId)) setActiveProject(projectId);
            if (editor.kind === 'goal') openGoal(newGoalId);
            void refreshSnapshot();
            pushToast('Created successfully');
          }}
        />
      )}

      {/* TOASTS */}
      <div className="toast-container" aria-live="polite" aria-relevant="additions">
        {toasts.map((t) => (
          <div key={t.id} className="toast">
            <span>{t.text}</span>
            <button aria-label={uiText('Dismiss notification')} onClick={() => setToasts(prev => prev.filter(item => item.id !== t.id))}>
              <RodeoIcon name="close" size={14} />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
