import { getDesktopBridge } from './desktop';
import type { GoalViews } from './goalViews';
import { goalRoute, machineId, navigateSpa, shouldInterceptNavigation, workspacePage } from './routing';
import { version as appVersion } from '../package.json';
import { MachineStatus } from './components/MachineStatus';
import { ThemeSwitcher } from './components/ThemeSwitcher';
import { WorkspaceSearch, shortcutKey } from './components/WorkspaceSearch';
import { DeleteItem } from './components/DeleteItem';
import { ActionButton, Button } from './components/ui/button';
import { LoadingScene, Orbit, WorkMark, RunActivity, RunWave, runActivity } from './components/ActivityMotion';
import { UpgradeMentions } from './components/UpgradeMentions';
import { useLaunchMentions } from './components/useLaunchMentions';
import { usePastedAttachments } from './components/LaunchImages';
import { RunComposer } from './components/RunComposer';
import { ProjectSuggestions } from './components/ProjectSuggestions';
import { WorkItemsPage, workItemPrompt } from './components/WorkItemsPage';
import { Input } from './components/ui/input';
import { Picker, projectOptions, agentOptions, gateOptions, Segments, TickBox, workspaceOptions } from './components/Controls';
import { agentNames, initialAgents, leadingSignal, workSignals } from '@rodeo/protocol';
import { LaunchModelMenu, launchOptions } from './components/LaunchOptions';
import { RoutineTrigger, routineStatus } from './components/RoutineTrigger';
import { CheckReport } from './components/CheckReport';
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Menu } from '@base-ui/react/menu';
import { ChartColumn, Gauge, PanelRight, ChevronDown } from 'lucide-react';
import type {
  DashboardSnapshot,
  DefinitionRef,
  Goal,
  InboxItem,
  WorkItem,
  LiveRunProgress,
  Pipeline,
  PipelinePattern,
  Project,
  ProviderId,
  RoutineGateMode,
  LaunchPreferences,
  RoutineTriggerKind,
  RunRecord,
  ShipCommand,
  SmartShipPreview,
  SoloSession,
} from '@rodeo/protocol';
import { api, wsHub } from './api';
import {
  ProjectEmblemIcon,
  ProviderTag,
  RodeoIcon,
  RunWord,
  type IconName,
} from './components/Icons';
import { SystemLogs } from './components/SystemLogs';
import { TokenUsage } from './components/TokenUsage';
import { SystemOverview } from './components/SystemOverview';
import { SystemUpgrades } from './components/SystemUpgrades';
import { DefinitionEditor, type EditorTarget } from './components/DefinitionEditor';
import { PtyTerminal } from './components/PtyTerminal';
import { PipelineWorkspace } from './components/PipelineWorkspace';
import { PipelinesPage } from './components/PipelinesPage';
import { WorkspaceDiff } from './components/WorkspaceDiff';
import { Transcript, type StepExpandMode } from './components/Transcript';
import { formatMessageTimestamp, formatRelativeAndDate, formatRelativeOnly } from './utils/time';

type ViewId = 'results' | 'problems' | 'inbox' | 'gitlab' | 'jira' | 'goals' | 'pipelines' | 'routines' | 'runs' | 'checks' | 'projects' | 'system' | 'usage' | 'upgrades' | 'logs';
type StudioTab = 'transcript' | 'diff' | 'tui';
const HASH_VIEWS: ViewId[] = ['gitlab', 'jira', 'pipelines', 'routines', 'runs', 'checks', 'projects', 'system', 'usage', 'upgrades', 'logs'];
function viewFromHash(hash: string, hasGoals: boolean): ViewId {
  if (!hasGoals && /^#(goals|problems|actions|results)/.test(hash)) return 'inbox';
  if (hash.startsWith('#results/')) return 'results';
  if (/^#(problems|actions)\//.test(hash)) return 'problems';
  if (/^#(goals|problems|actions|results)/.test(hash)) return 'goals';
  const name = hash.slice(1).split('/')[0] as ViewId;
  if (hash === '#token-usage') return 'usage';
  return HASH_VIEWS.includes(name) ? name : 'inbox';
}
function runIdFromHash(hash: string) {
  const id = hash.match(/^#runs\/(.+)$/)?.[1];
  return id ? decodeURIComponent(id) : '';
}
function pipelineIdFromHash(hash: string) {
  const id = hash.match(/^#pipelines\/(.+)$/)?.[1];
  return id ? decodeURIComponent(id) : '';
}

export function App({ goalViews }: { goalViews?: GoalViews }) {
  const hasGoals = !!goalViews;
  const device = machineId(location.hostname);
  const desktop = getDesktopBridge();
  const sourceRef = desktop?.sourceRef ?? `v${appVersion}`;
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  useEffect(() => {
    document.title = hasGoals ? 'Rodeo — Projects, Goals, Routines & Runs' : 'Rodeo — Projects, Routines & Runs';
  }, [hasGoals]);
  const [view, setView] = useState<ViewId>(() => viewFromHash(location.hash, hasGoals));
  const [activeRunId, setActiveRunId] = useState<string>(() => runIdFromHash(location.hash));
  const [activePipelineId, setActivePipelineId] = useState<string>(() => pipelineIdFromHash(location.hash));
  const inSystem = view === 'system' || view === 'usage' || view === 'upgrades' || view === 'logs';
  const mainRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (inSystem && mainRef.current) mainRef.current.scrollTop = 0;
  }, [view, inSystem]);
  const [goalPath, setGoalPath] = useState<string | undefined>(() => location.hash.split('#goals/')[1]);
  const { goalId, section: goalSection, runId: engineRun, runView } = goalRoute(goalPath);
  const [problemId, setProblemId] = useState<string | undefined>(() => location.hash.split(/^#(?:problems|actions|results)\//)[1]);
  useEffect(() => {
    if ((view === 'results' || view === 'goals') && mainRef.current) mainRef.current.scrollTop = 0;
  }, [view, problemId, goalId]);
  const activeAction = snapshot?.goalActions?.find(a=>a.id === problemId?.split('/')[0]);
  const actionRoute = !!activeAction || (!snapshot && location.hash.startsWith('#actions/'));
  useEffect(() => {
    const navigate = () => {
      const next = viewFromHash(location.hash, hasGoals);
      const runId = next === 'runs' && runIdFromHash(location.hash);
      if (runId) return openRunRef.current(runId);
      const pipeId = next === 'pipelines' && pipelineIdFromHash(location.hash);
      if (pipeId) setActivePipelineId(pipeId);
      if (hasGoals && /^#(goals|problems|actions|results)/.test(location.hash)) {
        setGoalPath(location.hash.split('#goals/')[1]);
        setProblemId(location.hash.split(/^#(?:problems|actions|results)\//)[1]);
        if (location.hash !== '#goals') setActiveProject('all');
      }
      setView(next);
    };
    window.addEventListener('hashchange', navigate);
    const unsubscribe = desktop?.onNavigate((view) => {
      location.hash = view;
    });
    return () => {
      window.removeEventListener('hashchange', navigate);
      unsubscribe?.();
    };
  }, [hasGoals, desktop]);
  useEffect(() => {
    const hash = view === 'results' ? '#results/'+problemId
      : view === 'problems' ? (actionRoute ? '#actions' : '#problems') + (problemId ? '/' + problemId : '')
      : view === 'goals' ? '#goals'+(goalPath?'/'+goalPath:'')
      : view === 'pipelines' ? '#pipelines' + (activePipelineId ? '/' + encodeURIComponent(activePipelineId) : '')
      : view === 'runs' ? '#runs' + (activeRunId ? '/' + encodeURIComponent(activeRunId) : '')
      : view === 'inbox' ? '' : '#' + view;
    if (location.hash === hash) return;
    const url = location.pathname + location.search + hash;
    // A new view or a new run is a new history entry, so Back returns to it.
    if (workspacePage(location.hash) !== workspacePage(hash)) window.history.pushState(null, '', url);
    else window.history.replaceState(null, '', url);
  }, [view, problemId, goalPath, actionRoute, activeRunId, activePipelineId]);
  const [activeProject, setActiveProject] = useState<string>('all');
  const [snapshotFailed, setSnapshotFailed] = useState(false);

  // Studio / Active Run state
  const [activeDetail, setActiveDetail] = useState<
    | { kind: 'pipeline'; pipeline: Pipeline; run?: RunRecord }
    | { kind: 'solo'; solo: SoloSession; run?: RunRecord }
    | null
  >(null);
  const [studioTab, setStudioTab] = useState<StudioTab>('transcript');
  const [ptyMode, setPtyMode] = useState<'agent' | 'zsh'>('agent');
  const [ptyEpoch, setPtyEpoch] = useState<number>(0);
  const [stepExpandMode, setStepExpandMode] = useState<StepExpandMode>('compact');
  const [showRunDetails, setShowRunDetails] = useState(false);
  const showTools = stepExpandMode !== 'messages';
  const detailRequest = useRef(0);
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

  // Inbox & Deck Quick Launch Composer
  const [qlInput, setQlInput] = useState<string>('');
  const [qlProjectId, setQlProjectId] = useState<string>('');
  const qlMentions = useLaunchMentions(qlInput, qlProjectId);
  const [qlProvider, setQlProvider] = useState<ProviderId>();
  const defaultAgent = snapshot?.agentDefaults?.provider ?? 'claude';
  const [qlAgentOptions, setQlAgentOptions] = useState<LaunchPreferences['agentOptions']>({});
  const [agentModels, setAgentModels] = useState<Partial<Record<ProviderId, string[]>>>({});
  const qlAgent = qlProvider ?? defaultAgent;
  const qlDefaults = (snapshot?.agentDefaults ?? initialAgents)[qlAgent];
  const qlOptions = launchOptions(qlAgent, qlDefaults, qlAgentOptions[qlAgent]);
  const [qlPipeline, setQlPipeline] = useState<boolean>(false);
  const [qlPipelinePattern, setQlPipelinePattern] = useState<PipelinePattern>('compare');
  const [qlWorktree, setQlWorktree] = useState<boolean>(false);
  const [qlGate, setQlGate] = useState<RoutineGateMode>('auto');
  const [launching, setLaunching] = useState<boolean>(false);
  const [runOriginFilter, setRunOriginFilter] = useState<'all' | 'rodeo' | 'discovered'>('all');

  // Routines Filter & Expanded Blueprint Editor
  const [routineFilter, setRoutineFilter] = useState<'all' | RoutineTriggerKind>('all');
  const [expandedRoutineId, setExpandedRoutineId] = useState<string | null>(null);

  // Smart Ship Modal
  const [shipModalOpen, setShipModalOpen] = useState<boolean>(false);
  const [shipProject, setShipProject] = useState<Project | null>(null);
  const [shipCommand, setShipCommand] = useState<ShipCommand | null>(null);
  const [shipInboxId, setShipInboxId] = useState<string | undefined>(undefined);
  const [shipPreview, setShipPreview] = useState<SmartShipPreview | null>(null);
  const [shipSelectedFiles, setShipSelectedFiles] = useState<Record<string, boolean>>({});
  const [shipCommitMsg, setShipCommitMsg] = useState<string>('');
  const [shippingBusy, setShippingBusy] = useState<boolean>(false);

  const [upgradeScope, setUpgradeScope] = useState<DefinitionRef>();
  const [upgradePrompt,setUpgradePrompt] = useState('');
  const [runningCheck,setRunningCheck] = useState('');
  async function runChecks(checkId?:string){
    if(runningCheck)return;
    setRunningCheck(checkId||'all');
    try {
      const result=await api.runChecksNow(activeProject==='all'?undefined:activeProject,checkId);
      await refreshSnapshot();
      pushToast(`Saved ${result.executed} check snapshot${result.executed===1?'':'s'}`);
    }catch(err){ pushToast(err instanceof Error?err.message:'Could not run checks.'); }
    finally{setRunningCheck('')}
  }
  function openUpgrades(scope?: DefinitionRef, initialPrompt='') {
    setUpgradePrompt(initialPrompt);
    setUpgradeScope(scope);
    setView('upgrades');
  }

  const [editor, setEditor] = useState<EditorTarget | null>(null);

  // Toasts
  const [toasts, setToasts] = useState<{ id: number; text: string }[]>([]);
  const pushToast = useCallback((text: string) => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev, { id, text }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3600);
  }, []);

  const snapshotSequence = useRef(0);
  const refreshSnapshot = useCallback(async () => {
    const sequence = ++snapshotSequence.current;
    setSnapshotFailed(false);
    try {
      const snap = await api.getSnapshot();
      if (sequence !== snapshotSequence.current) return;
      // A newly built UI can be served while an older daemon finishes live investigations.
      snap.workSignals ??= workSignals(snap.problems ?? [], snap.solos);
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
      if (sequence !== snapshotSequence.current) return;
      setSnapshotFailed(true);
      pushToast(`Snapshot error: ${err.message}`);
    }
  }, [pushToast]);

  const loadRunDetail = useCallback(
    async (id: string, highlightQ?: string, touch = false) => {
      if (!id) return;
      const request = ++detailRequest.current;
      try {
        const detail = await api.getSessionDetail(id, highlightQ, touch, fullHistory === id ? Number.MAX_SAFE_INTEGER : undefined, showTools);
        if (request !== detailRequest.current) return;
        setDetailError(false);
        setActiveDetail(detail);
      } catch {
        if (request === detailRequest.current) setDetailError(true);
      }
    },
    [showTools, fullHistory]
  );

  useEffect(() => {
    void refreshSnapshot();
  }, [refreshSnapshot]);

  useEffect(() => {
    if (activeProject !== 'all') setQlProjectId(activeProject);
  }, [activeProject]);

  useEffect(() => {
    if (activeRunId && view === 'runs') {
      void loadRunDetail(activeRunId, transcriptHighlight, touchNextRun.current);
      touchNextRun.current = false;
    }
  }, [activeRunId, view, loadRunDetail, transcriptHighlight]);

  // Live WebSocket Multiplexer
  useEffect(() => {
    return wsHub.subscribe((msg) => {
      if (msg.type === 'state.updated') {
        void refreshSnapshot();
        if (activeRunId && view === 'runs') void loadRunDetail(activeRunId, transcriptHighlight);
      } else if (msg.type === 'toast') {
        pushToast(msg.message);
      } else if (msg.type === 'message.created') {
        setActiveDetail((prev) => {
          if (!prev || prev.kind === 'pipeline') return prev;
          if (msg.targetId !== prev.solo.id) return prev;
          const cur = prev.solo.messages || [];
          if (cur.some((m) => m.id === msg.message.id)) return prev;
          return {
            ...prev,
            solo: { ...prev.solo, messages: [...cur, msg.message] },
          };
        });
      } else if (msg.type === 'message.delta') {
        setActiveDetail((prev) => {
          if (!prev || prev.kind === 'pipeline') return prev;
          if (msg.targetId !== prev.solo.id) return prev;
          return {
            ...prev,
            solo: {
              ...prev.solo,
              messages: (prev.solo.messages || []).map((m) =>
                m.id === msg.messageId
                  ? { ...m, text: (m.text === '…' ? '' : m.text) + msg.delta }
                  : m
              ),
            },
          };
        });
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
        const curTarget =
          activeDetail?.kind === 'pipeline'
            ? activeDetail.pipeline.id
            : activeDetail?.solo.id;
        const steps = lastDiskSyncStepRef.current;
        if (p.phase === 'done') delete steps[p.targetId];
        // Native replies replace the streaming placeholder. Fetch each new Codex
        // message immediately even if its delta no longer has a matching row.
        const newReply = p.provider === 'codex' && p.phase === 'responding' && steps[p.targetId] !== p.stepCount;
        if (view === 'runs' && p.targetId === curTarget &&
            (p.phase === 'done' || newReply || p.stepCount - (steps[p.targetId] ?? -3) >= 4)) {
          if (p.phase !== 'done') steps[p.targetId] = p.stepCount;
          void loadRunDetail(activeRunId, transcriptHighlight);
        }
      }
    });
  }, [activeRunId, activeDetail, view, refreshSnapshot, loadRunDetail, pushToast, transcriptHighlight]);

  const projects = snapshot?.projects || [];
  const goals = snapshot?.goals || [];

  // Restore the saved Quick Launch choices once, when the first snapshot arrives.
  const launchPreferencesLoaded = useRef(false);
  useEffect(() => {
    const saved = snapshot?.launchPreferences;
    if (!saved || launchPreferencesLoaded.current) return;
    launchPreferencesLoaded.current = true;
    setQlProjectId(snapshot.projects.some((p) => p.id === saved.projectId) ? saved.projectId : '');
    setQlProvider(saved.provider === defaultAgent ? undefined : saved.provider || undefined);
    setQlPipeline(Boolean(saved.pipeline));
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
    const next: LaunchPreferences = {
      projectId: qlProjectId,
      provider: qlProvider ?? '',
      pipeline: qlPipeline,
      gateMode: qlGate,
      worktree: qlWorktree,
      agentOptions: qlAgentOptions,
      ...change,
    };
    api.saveLaunchPreferences(next).catch((err: Error) => pushToast(`Could not save launch preferences: ${err.message}`));
  };
  const inGoalDetail = view==='problems'||view==='results';
  const parentGoal = activeAction?.goalId ?? (view==='results'?snapshot?.goalResults?.find(r=>r.actionId===problemId?.split('/')[0])?.goalId:undefined) ?? snapshot?.problems?.find(p=>p.id===problemId?.split('/')[0])?.goalId
    ?? snapshot?.goalActions?.find(a=>a.plans.some(p=>p.id===problemId))?.goalId;
  function openGoal(id?:string){
    setGoalPath(id);
    setView('goals');
    if(mainRef.current)mainRef.current.scrollTop=0;
  }
  function openProblem(id?:string){
    if(!id)return openGoal(parentGoal);
    setProblemId(id);setView('problems');
  }
  function changeProject(id:string){
    setActiveProject(id);
    if(inGoalDetail||view==='goals')openGoal();
  }
  const routines = snapshot?.routines || [];
  const pipelines = snapshot?.pipelines || [];
  const runs = useMemo(
    () => (snapshot?.runs || []).filter((r) => r.sessionKind !== 'pipeline'),
    [snapshot?.runs]
  );
  const inbox = snapshot?.inbox || [];
  const seenInbox = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!desktop || !snapshot?.inbox) return;
    const items = snapshot.inbox;
    void desktop.setBadgeCount(items.length);
    const previous = seenInbox.current;
    seenInbox.current = new Set(items.map(item => item.id));
    if (!previous || (document.hasFocus() && !document.hidden)) return;
    const added = items.filter(item => !previous.has(item.id));
    if (added.length) {
      const body = added.length === 1 ? added[0].title : `${added.length} new items in Inbox`;
      void desktop.notify('Rodeo', body, 'inbox');
    }
  }, [desktop, snapshot?.inbox]);
  const savedChecks = snapshot?.savedChecks || [];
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

  const selectedShipProject = useMemo(() => {
    if (activeProject !== 'all' && projectMap.get(activeProject)) {
      return projectMap.get(activeProject)!;
    }
    return projects[0] || null;
  }, [activeProject, projectMap, projects]);

  // Project filter for pages that list work per project. The selection is shared across those pages.
  const projectFilter = (
    <Picker
      className="compact-select project-filter"
      label="Project"
      value={activeProject}
      onChange={(next) => changeProject(next)}
      options={[
        { value: 'all', label: 'All projects', icon: <ProjectEmblemIcon emblem="all" size={14} /> },
        ...projectOptions(projects),
      ]}
    />
  );
  const shipProjectForFilter = activeProject !== 'all' ? projectMap.get(activeProject) : undefined;
  const shipMenu = shipProjectForFilter && shipProjectForFilter.shipCommands.length > 0 && (
    <Menu.Root>
      <Menu.Trigger className="btn btn-sm ship-menu-trigger">
        <RodeoIcon name="ship" size={14} /> Ship {shipProjectForFilter.name}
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

  const filteredRoutines = useMemo(
    () =>
      routines.filter(
        (r) =>
          matchesActiveProject(r.projectId) &&
          (routineFilter === 'all' || r.triggerKind === routineFilter)
      ),
    [routines, matchesActiveProject, routineFilter]
  );

  const filteredRuns = useMemo(() => {
    return runs.filter((r) => {
      if (!matchesActiveProject(r.projectId)) return false;
      if (runOriginFilter === 'rodeo' && r.origin === 'discovered_cli') return false;
      if (runOriginFilter === 'discovered' && r.origin !== 'discovered_cli') return false;
      if (studioSearch.trim()) {
        const q = studioSearch.toLowerCase();
        const hay = `${r.title} ${r.originLabel} ${r.branchName || ''} ${r.outcomeSummary}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [runs, matchesActiveProject, runOriginFilter, studioSearch]);

  // The snapshot only carries the most recent runs; say so when the unfiltered list is truncated.
  const runsTotal = snapshot?.runsTotal ?? runs.length;
  const runsUnfiltered = activeProject === 'all' && runOriginFilter === 'all' && !studioSearch.trim();
  const runsCountLabel =
    runsUnfiltered && runsTotal > filteredRuns.length
      ? `${filteredRuns.length} of ${runsTotal}`
      : String(filteredRuns.length);

  const activeRunRecord = useMemo(() => {
    const matched =
      runs.find((r) => r.id === activeRunId || r.sessionId === activeRunId) ||
      activeDetail?.run;
    if (matched) return matched;
    if (activeDetail?.kind === 'solo' && activeDetail.solo.id === activeRunId) {
      const s = activeDetail.solo;
      return {
        id: s.id,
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
        detailRequest.current++;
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
    [activeRunId, view, transcriptHighlight, showTools, loadRunDetail, openPipeline, snapshot?.runs]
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

  // Fill the inbox composer with a task for a GitLab or Jira item, in the matching project when one exists.
  const askAboutWorkItem = (item: WorkItem) => {
    const project = projects.find((p) => p.name === item.project || p.repos.some((repo) => repo.split('/').pop() === item.project));
    if (project) setQlProjectId(project.id);
    setQlInput(workItemPrompt(item));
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
  const qlImages = usePastedAttachments(launching, pushToast);

  const handleQuickLaunch = async () => {
    const text = qlMentions.hasRequest ? qlInput.trim() : `${qlInput.trim()} Use the pasted text below.`.trim();
    if (!(qlMentions.hasRequest || qlImages.textAttached) || qlMentions.unresolved || launching) return;
    setLaunching(true);
    try {
      const targetProjId = qlProjectId || (activeProject !== 'all' ? activeProject : projects[0]?.id);
      const res = await api.launchRun({
        projectId: targetProjId,
        provider: qlProvider,
        mode: 'auto',
        instruction: text,
        mentions: qlMentions.selected.length
          ? qlMentions.selected.map(({kind, id, token}) => ({kind, id, token}))
          : undefined,
        images: await qlImages.encode(),
        texts: qlImages.texts(),
        useWorktree: qlWorktree,
        gateMode: qlGate,
        settings: qlOptions.model || qlOptions.effort ? qlOptions : undefined,
      });
      setQlInput('');
      qlImages.clear();
      await refreshSnapshot();
      if (res.targetKind === 'pipeline') {
        openPipeline(res.pipeline?.id || res.targetId);
      } else {
        openRunInStudio(res.run?.id || res.targetId, 'transcript');
      }
      pushToast(
        res.targetKind === 'pipeline'
          ? 'Rodeo proposed a Pipeline — review stages & approve the gate to launch'
          : 'Rodeo launched Solo Run'
      );
    } catch (err: any) {
      pushToast(`Launch failed: ${err.message}`);
    } finally {
      setLaunching(false);
    }
  };

  // ---- INBOX RESOLUTION ----
  const handleInboxPrimary = async (item: InboxItem) => {
    const proj = projectMap.get(item.projectId) || projects[0];
    if (item.primaryAction === 'ship_commit_push' && proj) {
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

  const workspacePath =
    (activeDetail?.kind === 'pipeline'
      ? activeDetail.pipeline.promotedWorktreePath || activeDetail.pipeline.repoPath
      : activeDetail?.solo.worktreePath ||
          activeDetail?.solo.telemetry?.projectRootCwd ||
          activeDetail?.solo.cwd) ||
    activeRunRecord?.worktreePath ||
    activeRunRecord?.repoPath;
  const workspaceBranch =
    activeRunRecord?.branchName ||
    (activeDetail?.kind === 'pipeline'
      ? activeDetail.pipeline.promotedBranchName || activeDetail.pipeline.baseBranch
      : activeDetail?.solo.branchName);

  const activeSessionTargetId =
    activeDetail?.kind === 'pipeline'
      ? activeDetail.pipeline.id
      : activeDetail?.solo.id || '';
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
  const activePhase = activeRunRecord ? phaseFor(activeRunRecord, liveProgress) : '';

  // Reconcile on return from a sleeping tab and during quiet, long-running commands.
  useEffect(() => {
    if (view !== 'runs' || !activeRunId) return;
    function sync() {
      if (document.hidden) return;
      void refreshSnapshot();
      void loadRunDetail(activeRunId, transcriptHighlight);
    }
    const timer = window.setInterval(() => {
      if (activePhase || !wsHub.connected) sync();
    }, 12000);
    window.addEventListener('focus', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [view, activeRunId, !!activePhase, refreshSnapshot, loadRunDetail, transcriptHighlight]);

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

  return (
    <div className="app-v2">
      {/* FULL-HEIGHT LEFT SIDEBAR */}
      <aside className="sidebar-v2">
        <div className="brand-v2">
          {desktop ? (
            <div className="brand-left" aria-label="Rodeo">
              <RodeoIcon name="rodeoMark" size={24} />
            </div>
          ) : (
            <a
              href={device ? 'https://rdo.run/dashboard' : '/'}
              target={device ? '_top' : undefined}
              className="brand-left brand-home-link"
              title={device ? 'Back to Devices' : 'Back to Rodeo Home'}
              onClick={(e) => {
                if (device || !shouldInterceptNavigation(e)) return;
                e.preventDefault();
                navigateSpa('/');
              }}
            >
              <RodeoIcon name="rodeoMark" size={30} />
              <span>Rodeo</span>
            </a>
          )}
          <ThemeSwitcher />
        </div>

        <div className="sidebar-scroll">
          <div className="nav-group-label">Workspace</div>
          {(
            [
              ['inbox', 'inbox', 'Inbox', inbox.length, inbox.length > 0],
              ...(hasGoals ? [['goals', 'goal', 'Goals', goals.length, false] as const] : []),
              ['pipelines', 'branch', 'Pipelines', pipelines.length, pipelinesAtGateCount > 0],
              ['routines', 'routine', 'Routines', routines.length, false],
              ['runs', 'run', 'Runs', runsTotal, false],
            ] as const
          ).map(([id, ico, label, count, urgent]) => (
            <Fragment key={id}>
            <button
              className={`nav-item ${view === id || (id==='goals' && inGoalDetail) ? 'active' : ''}`}
              aria-current={view === id ? 'page' : undefined}
              aria-keyshortcuts={id === 'inbox' ? 'Meta+P Control+P' : undefined}
              title={id === 'inbox' ? `Inbox (${shortcutKey('P')})` : undefined}
              onClick={() => id==='goals'?openGoal():setView(id)}
            >
              <span className="nav-left">
                <RodeoIcon name={ico} size={16} className="nav-icon" />
                <span>{label}</span>
                {id === 'goals' && goalsSignal && view !== 'goals' && !inGoalDetail && <WorkMark signal={goalsSignal} />}
                {id === 'pipelines' && view !== 'pipelines' && hasActivePipeline && (
                  <span className="run-activity" role="img" aria-label="Pipeline in progress"><RunWave /></span>
                )}
                {id === 'runs' && view !== 'runs' && hasActiveRun && (
                  <span className="run-activity" role="img" aria-label="Run in progress"><RunWave /></span>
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
            {id==='goals' && goalViews && snapshot && (view==='goals'||inGoalDetail) &&
              <goalViews.Tree snapshot={snapshot} project={activeProject} goalId={inGoalDetail?parentGoal:goalId} resultAction={view==='results'?problemId?.split('/')[0]:undefined}
                selected={view==='problems'?problemId?.split('/')[0]:undefined} openProblem={openProblem} openGoal={openGoal}/>}
            </Fragment>
          ))}

          {snapshot?.workQueue?.enabled.map((source) => {
            const count = snapshot.workQueue!.items.filter((item) => item.source === source && !item.dismissed).length;
            return (
              <button
                key={source}
                className={`nav-item ${view === source ? 'active' : ''}`}
                aria-current={view === source ? 'page' : undefined}
                onClick={() => setView(source)}
              >
                <span className="nav-left">
                  <RodeoIcon name={source === 'gitlab' ? 'branch' : 'check'} size={16} className="nav-icon" />
                  <span>{source === 'gitlab' ? 'Merge Requests' : 'Jira'}</span>
                </span>
                {count > 0 && (
                  <span className={`nav-count ${snapshot.workQueue!.errors[source] ? 'urgent' : ''}`}>{count}</span>
                )}
              </button>
            );
          })}

          <div className="nav-group-label">Telemetry & Setup</div>
          {(
            [
              ['checks', 'check', 'Saved Checks', savedChecks.length],
              ['projects', 'project', 'Projects & Rules', projects.length],
            ] as const
          ).map(([id, ico, label, count]) => (
            <button
              key={id}
              className={`nav-item ${view === id ? 'active' : ''}`}
              aria-current={view === id ? 'page' : undefined}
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
              System
            </div>
            <div id="system-pages">
              {([
                ['system', 'Overview', <Gauge size={15} className="nav-icon" />],
                ['usage', 'Usage', <ChartColumn size={15} className="nav-icon" />],
                ['upgrades', 'Upgrades', <RodeoIcon name="spark" size={15} className="nav-icon" />],
                ['logs', 'Logs', <RodeoIcon name="terminal" size={15} className="nav-icon" />],
              ] as const).map(([id, label, icon]) => (
                <button
                  key={id}
                  className={`nav-item ${view === id ? 'active' : ''}`}
                  aria-current={view === id ? 'page' : undefined}
                  onClick={() => {
                    if (!inSystem) {
                      setUpgradePrompt('');
                      setUpgradeScope(undefined);
                    }
                    setView(id);
                  }}
                >
                  <span className="nav-left">{icon}{label}</span>
                  {id === 'upgrades' && snapshot?.systemVersion && (
                    <span className="nav-count">v{snapshot.systemVersion}</span>
                  )}
                </button>
              ))}
            </div>
          </nav>

          <div className="sidebar-footer">
            <div className="daemon-row">
              <span className="live-dot" />
              <span>{device ? 'Remote daemon' : 'Local daemon active'}</span>
              <span className="version-chip" title={`Rodeo v${appVersion} · Built ${import.meta.env.VITE_BUILD_UTC}`}>v{appVersion}</span>
            </div>
            <a href={`https://github.com/lsgrep/rodeo/tree/${sourceRef}`} target="_blank" rel="noreferrer">
              Source code · AGPL-3.0
            </a>
          </div>
        </div>
      </aside>

      {/* ROW 1: TOPBAR */}
      <header className="topbar-v2">
        {snapshot && (
          <WorkspaceSearch
            snapshot={snapshot}
            jump={({ view: page, id, project, highlight }) => {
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
              if (page === 'problems' || page === 'results') setProblemId(id);
              if (page === 'goals') setGoalPath(id);
              if (page === 'routines') setRoutineFilter('all');
              if (!inSystem && !id) {
                setUpgradePrompt('');
                setUpgradeScope(undefined);
              }
              setView(page);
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
        <MachineStatus device={device} />
      </header>

      {/* ROW 3: MAIN CONTENT */}
      <main tabIndex={-1} className={inSystem ? 'main-v2 system-main' : 'main-v2'} key={inSystem ? 'system' : view} ref={mainRef}>
        {!snapshot ? (
          <div className="workspace-loading" role="status">
            {snapshotFailed ? (
              <>
                Could not load your workspace.
                <Button variant="outline" onClick={() => void refreshSnapshot()}>Retry</Button>
              </>
            ) : <LoadingScene>Loading workspace…</LoadingScene>}
          </div>
        ) : <>
        {view === 'usage' && <TokenUsage />}
        {view === 'logs' && <SystemLogs projects={snapshot.projects}/>}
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
        {goalViews && (view === 'goals' || view === 'problems' || view === 'results') && (
          <goalViews.Page
            view={view} snapshot={snapshot} project={activeProject} goalId={goalId} problemId={problemId}
            engineRun={engineRun} runView={runView} goalSection={goalSection}
            onGoalSection={section => setGoalPath(section ? goalId + '/' + section : goalId)}
            openProblem={openProblem} openGoal={openGoal} refresh={refreshSnapshot}
            projectFilter={projectFilter} createGoal={() => setEditor({ kind: 'goal' })}
            editGoal={id => openUpgrades({ kind: 'goal', id })} openRun={openRunInStudio} progress={liveProgressMap}
          />
        )}
        {/* ==================== VIEW 1: INBOX & COMMAND COMPOSER ==================== */}
        {view === 'inbox' && (
          <div className="view-container inbox-home">
            <div className="inbox-hero">
              {/* INBOX */}
              <div className="section-bar inbox-head">
                <div className="section-title">
                  <RodeoIcon name="inbox" size={16} style={{ color: 'var(--accent-bright)' }} />
                  <span>Waiting on You ({filteredInbox.length})</span>
                </div>
                <span className="section-hint">
                  Verified CI patches, plan gates, Goal scorecards & check anomalies
                </span>
              </div>

              <div className="inbox-stack inbox-scroll">
                {filteredInbox.length === 0 ? (
                  <div className="inbox-clear">
                    <RodeoIcon name="checkCircle" size={15} />
                    <span>
                      Your inbox is clear. CI alerts, scheduled runs and approval requests will appear here.
                    </span>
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
                      <div className="inbox-item" key={item.id}>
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
                            onClick={() => void handleInboxPrimary(item)}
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
                              Inspect
                            </Button>
                          )}
                          <Button
                            variant="ghost" size="sm"
                            title="Dismiss"
                            onClick={async () => {
                              await api.resolveInboxItem(item.id, 'dismiss');
                              await refreshSnapshot();
                            }}
                          >
                            <RodeoIcon name="close" size={14} />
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
                    {snapshot.projectSuggestions.length} repositories from your past sessions have no project yet
                  </span>
                  <span className="inbox-suggestion-link">Review <RodeoIcon name="arrowRight" size={12} /></span>
                </button>
              )}
              {snapshot.workQueue?.enabled.map((source) => {
                const items = snapshot.workQueue!.items.filter((item) => item.source === source && !item.dismissed);
                const review = items.filter((item) => item.kind === 'review').length;
                return (
                  <button type="button" key={source} className="inbox-suggestion-hint" onClick={() => setView(source)}>
                    <RodeoIcon name={source === 'gitlab' ? 'branch' : 'check'} size={14} />
                    <span>
                      {source === 'gitlab'
                        ? `${review} merge ${review === 1 ? 'request waits' : 'requests wait'} for your review · ${items.length - review} assigned to you`
                        : `${items.length} open Jira ${items.length === 1 ? 'issue' : 'issues'}`}
                      {snapshot.workQueue!.errors[source] && ' · last refresh failed'}
                    </span>
                    <span className="inbox-suggestion-link">Open <RodeoIcon name="arrowRight" size={12} /></span>
                  </button>
                );
              })}
              <div className="composer-shell">
                <UpgradeMentions
                  inputId="launch-task"
                  choices={qlMentions.choices}
                  selected={qlMentions.selected}
                  value={qlInput}
                  disabled={launching}
                  placeholder={
                    qlImages.attached
                      ? 'Describe what to do with the attachments…'
                      : 'Describe everything you want done — Rodeo will plan a Solo run or a multi-agent Pipeline (with an Approve Gate before launching)…'
                  }
                  onChange={setQlInput}
                  onPreview={() => void handleQuickLaunch()}
                  composer={{
                    message: qlMentions.message,
                    onPaste: qlImages.onPaste,
                    accessory: (
                      <LaunchModelMenu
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
                      />
                    ),
                  }}
                />
                {qlMentions.unresolved && !qlMentions.message && (
                  <p className="section-hint" role="alert">Remove the incomplete reference and select it again with @.</p>
                )}
                {qlImages.previews}
                <div className="composer-footer">
                  <div className="composer-controls">
                    <Picker
                      className="compact-select"
                      value={qlProjectId}
                      onChange={(next) => {
                        setQlProjectId(next);
                        saveLaunchPreferences({ projectId: next });
                      }}
                      label="Project"
                      options={projectOptions(projects)}
                    />

                    <Picker
                      className="compact-select"
                      label="Quick Launch agent"
                      value={qlProvider ?? ''}
                      onChange={(next) => {
                        const prov = (next as ProviderId) || undefined;
                        setQlProvider(prov);
                        saveLaunchPreferences({ pipeline: false, provider: (prov ?? '') as ProviderId | '' });
                      }}
                      options={[
                        {
                          value: '',
                          label: 'Default · ' + agentNames[defaultAgent],
                          icon: agentOptions.find((agent) => agent.value === defaultAgent)?.icon,
                          detail: 'Follows your choice in System → Overview. Rodeo still auto-plans a Pipeline when needed.',
                        },
                        ...agentOptions.filter((agent) => agent.value !== defaultAgent),
                      ]}
                    />

                    <Picker
                      className="compact-select"
                      value={qlGate}
                      onChange={(next) => {
                        setQlGate(next as RoutineGateMode);
                        saveLaunchPreferences({ gateMode: next as RoutineGateMode });
                      }}
                      label="Inbox review"
                      options={gateOptions}
                    />

                    <Picker
                      className="compact-select"
                      label="Workspace"
                      options={workspaceOptions}
                      value={qlWorktree ? 'worktree' : 'in-place'}
                      onChange={(v) => {
                        setQlWorktree(v === 'worktree');
                        saveLaunchPreferences({ worktree: v === 'worktree' });
                      }}
                    />
                  </div>

                  <Button
                    variant="default"
                    size="sm"
                    className="studio-send"
                    aria-label="Run"
                    busyLabel={launching && 'Analyzing…'}
                    disabled={!(qlMentions.hasRequest || qlImages.textAttached) || qlMentions.unresolved}
                    title="Press ⌘P or Ctrl+P anywhere to open Quick Launch. Rodeo decides Solo vs Pipeline (Pipelines always go through the Approve Gate first)."
                    onClick={() => void handleQuickLaunch()}
                  >
                    <RunWord />
                  </Button>
                </div>
              </div>
            </div>

            {/* RECENT RUNS & LINKED CLI SESSIONS */}
            <div className="section-bar" style={{ marginTop: 34 }}>
              <div className="section-title">
                <RodeoIcon name="run" size={16} style={{ color: 'var(--text-secondary)' }} />
                <span>Recent Runs & Linked CLI Sessions</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Segments
                  label="Run origin"
                  value={runOriginFilter}
                  onChange={setRunOriginFilter}
                  options={[
                    { value: 'all', label: 'All' },
                    { value: 'rodeo', label: 'Rodeo runs' },
                    { value: 'discovered', label: 'CLI discovered' },
                  ]}
                />
                <Button variant="ghost" size="sm" onClick={() => setView('runs')}>
                  Open Studio <RodeoIcon name="arrowRight" size={13} />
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
                        <span style={{ color: 'var(--text-muted)', fontSize: 11 }}>
                          {r.originLabel}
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
                      {goal ? (
                        <span className="tag-soft tag-goal">
                          <RodeoIcon name="goal" size={12} /> {goal.title}
                        </span>
                      ) : (
                        <span>One-off</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {(view === 'gitlab' || view === 'jira') && (
          <WorkItemsPage
            key={view}
            source={view}
            queue={snapshot.workQueue}
            mrReview={snapshot.mrReview}
            systemVersion={snapshot.systemVersion}
            ask={askAboutWorkItem}
            notify={pushToast}
            openSettings={() => setView('system')}
            openRun={(runId, tab = 'transcript') => openRunInStudio(runId, tab)}
            openUpgrade={view === 'gitlab' ? () => openUpgrades({ kind: 'mr_review', id: 'defaults' }) : undefined}
            refreshSnapshot={refreshSnapshot}
          />
        )}

        {/* ==================== VIEW 3: ROUTINES ==================== */}
        {view === 'routines' && (
          <div className="view-container">
            <div className="page-head">
              <div>
                <h2 className="page-title">
                  <RodeoIcon name="routine" size={19} style={{ color: 'var(--accent-bright)' }} />
                  <span>Routines</span>
                </h2>
                <p className="page-sub">
                  Run tasks manually, on a schedule, or when a CI or health check fails.
                </p>
              </div>
              <div className="page-actions">
                {projectFilter}
                <Button variant="default" onClick={() => setEditor({ kind: 'routine' })}>
                  <RodeoIcon name="plus" size={14} /> New Routine
                </Button>
              </div>
            </div>

            <div style={{ marginBottom: 14 }}>
              <Segments
                label="Routine trigger"
                value={routineFilter}
                onChange={setRoutineFilter}
                options={[
                  { value: 'all', label: 'All' },
                  { value: 'event', label: 'GitHub CI', icon: <RodeoIcon name="ci" size={13} /> },
                  {
                    value: 'schedule',
                    label: 'Cron schedule',
                    icon: <RodeoIcon name="cron" size={13} />,
                  },
                  {
                    value: 'check',
                    label: 'Health check',
                    icon: <RodeoIcon name="check" size={13} />,
                  },
                  { value: 'manual', label: 'Manual', icon: <RodeoIcon name="manual" size={13} /> },
                ]}
              />
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {filteredRoutines.map((rt) => {
                const proj = projectMap.get(rt.projectId);
                const goal = rt.goalId ? goalMap.get(rt.goalId) : undefined;
                const isExpanded = expandedRoutineId === rt.id;
                const status = routineStatus(rt);

                return (
                  <div className="card" tabIndex={-1} id={'routines-' + rt.id} key={rt.id}>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 18,
                      }}
                    >
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div
                          className="meta-inline"
                          style={{ marginBottom: 6, flexWrap: 'wrap' }}
                        >
                          <ProviderTag
                            provider={rt.shape === 'saved_check' ? 'shell' : rt.provider}
                          />
                          {proj ? (
                            <>
                              <ProjectEmblemIcon emblem={proj.emblem} icon={proj.icon} size={13} />
                              <span>{proj.name}</span>
                            </>
                          ) : (
                            <span>All Projects</span>
                          )}
                          <span className="meta-dot">·</span>
                          <RoutineTrigger
                            routine={rt}
                            toggle={async () => {
                              try {
                                await api.toggleRoutine(rt.id);
                                await refreshSnapshot();
                              } catch (error) {
                                pushToast(error instanceof Error ? error.message : 'Could not change schedule.');
                              }
                            }}
                          />
                          <span className="tag-soft">{rt.shape}</span>
                          {goal && (
                            <span className="tag-soft tag-goal">
                              <RodeoIcon name="goal" size={12} /> {goal.title}
                            </span>
                          )}
                        </div>
                        <div className="card-title">{rt.title}</div>
                        <div className="card-desc">{rt.description}</div>
                        <div
                          style={{
                            fontSize: 11.5,
                            color: 'var(--text-muted)',
                            marginTop: 7,
                            display: 'flex',
                            gap: 12,
                          }}
                        >
                          <span>{rt.runCount === 0 ? 'No runs yet' : `${rt.runCount} ${rt.runCount === 1 ? 'run' : 'runs'}`}</span>
                          {status && <span style={{ color: 'var(--text-secondary)' }}>{status}</span>}
                        </div>
                      </div>

                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                          flexShrink: 0,
                        }}
                      >
                        <Button variant="outline" size="sm" onClick={() => openUpgrades({ kind: 'routine', id: rt.id })}>
                          Edit
                        </Button>
                        <Button
                          variant="ghost" size="sm"
                          onClick={() =>
                            setExpandedRoutineId(isExpanded ? null : rt.id)
                          }
                        >
                          {isExpanded ? 'Hide Spec' : 'Inspect Spec'}
                        </Button>

                        <ActionButton
                          variant="default" size="sm"
                          busyLabel="Starting…"
                          onFailure={pushToast}
                          action={async () => {
                            const res = await api.invokeRoutine(rt.id);
                            await refreshSnapshot();
                            pushToast(`Invoked "${rt.title}"`);
                            const nextId = res.run?.id || res.solo?.id;
                            if (nextId) openRunInStudio(nextId);
                          }}
                        >
                          <RodeoIcon name="run" size={13} /> Run Now
                        </ActionButton>
                      </div>
                    </div>

                    {isExpanded && (
                      <div
                        style={{
                          marginTop: 12,
                          paddingTop: 12,
                          borderTop: '1px solid var(--border-subtle)',
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            marginBottom: 8,
                          }}
                        >
                          <span
                            className="mono"
                            style={{ fontSize: 11.5, color: 'var(--text-muted)' }}
                          >
                            Repo: {rt.targetRepo || proj?.primaryRepo} · Workspace:{' '}
                            {rt.workspaceMode} · Gate: {rt.gateMode}
                            {rt.triggerKind === 'event' && rt.dedupeCursor && ` · Last CI run #${rt.dedupeCursor}`}
                          </span>
                          <DeleteItem
                            kind="routine"
                            description="This routine will no longer be available for new runs."
                            title={rt.title}
                            remove={async () => {
                              await api.deleteRoutine(rt.id);
                              await refreshSnapshot();
                              pushToast(`Deleted "${rt.title}"`);
                            }}
                          />
                        </div>
                        <pre className="diff-box" style={{ maxHeight: 280, overflowY: 'auto' }}>
                          {rt.shape === 'saved_check' ? rt.checkCommand : rt.promptTemplate}
                        </pre>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* ==================== VIEW: DEDICATED MULTI-AGENT PIPELINES ==================== */}
        {view === 'pipelines' && (
          <PipelinesPage
            pipelines={pipelines}
            projects={projects}
            activeProject={activeProject}
            projectFilter={projectFilter}
            selectedId={activePipelineId}
            onSelect={setActivePipelineId}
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
              className={showRunDetails && activeRunRecord ? 'studio-layout with-details' : 'studio-layout'}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && !e.defaultPrevented) setShowRunDetails(false);
              }}
            >
              <div className="studio-list">
                <div className="run-search">
                  <div className="run-list-head">
                    <h2>Runs <span>{runsCountLabel}</span></h2>
                    {shipMenu}
                  </div>
                  {projectFilter}
                  <label>
                    <RodeoIcon name="search" size={14} />
                    <Input
                      type="search"
                      value={studioSearch}
                      onChange={(e) => setStudioSearch(e.target.value)}
                      aria-label="Filter runs and CLI sessions"
                      placeholder="Filter runs and sessions"
                    />
                  </label>
                </div>
                {!filteredRuns.length && <p className="transcript-empty">No matching runs</p>}
                {filteredRuns.map((r) => {
                  const proj = projectMap.get(r.projectId);
                  const isSel = activeRunRecord?.id === r.id || activeRunRecord?.sessionId === r.id;
                  const phase = phaseFor(r);
                  return (
                    <button
                      key={r.id}
                      className="run-item"
                      aria-current={isSel}
                      onClick={() => openRunInStudio(r.id, studioTab)}
                    >
                      <span className="run-source">
                        <ProviderTag provider={r.provider} />
                        {proj && <span title={proj.name}>{proj.name}</span>}
                        <time dateTime={r.updatedAt} title={formatMessageTimestamp(r.updatedAt)}>
                          {formatRelativeOnly(r.updatedAt) || '—'}
                        </time>
                      </span>
                      <strong title={r.title}>{r.title}</strong>
                      <span className="run-caption">
                        <span>{r.originLabel}</span>
                        {phase ? <RunActivity label={phase} /> : <span data-status={r.status}>{r.status}</span>}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* CENTER PANE: TRANSCRIPT / DIFF / LIVE TUI */}
              <div className="studio-center">
                {activeRunRecord ? (
                  <>
                    <div className="studio-header">
                      <div className="studio-identity">
                        <div>
                          <ProviderTag provider={activeRunRecord.provider} />
                          {activePhase ? <RunActivity label={activePhase} /> : (
                            <span className="studio-state" data-status={activeRunRecord.status}>
                              {activeRunRecord.status.replaceAll('_', ' ')}
                            </span>
                          )}
                          {projectMap.get(activeRunRecord.projectId)?.name}
                          <span className="run-branch" title={workspaceBranch}>
                            <RodeoIcon name="branch" size={12} />{' '}
                            {workspaceBranch || 'Local'}
                          </span>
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
                          label="Run details"
                          value={studioTab}
                          onChange={setStudioTab}
                          options={[
                            {
                              value: 'transcript',
                              label:
                                activeRunRecord.sessionKind === 'pipeline' ||
                                activeDetail?.kind === 'pipeline'
                                  ? 'Pipeline'
                                  : 'Transcript',
                              icon: (
                                <RodeoIcon
                                  name={
                                    activeRunRecord.sessionKind === 'pipeline' ||
                                    activeDetail?.kind === 'pipeline'
                                      ? 'routine'
                                      : 'run'
                                  }
                                  size={13}
                                />
                              ),
                            },
                            {
                              value: 'diff',
                              label: 'Diff',
                              icon: <RodeoIcon name="diff" size={13} />,
                            },
                            {
                              value: 'tui',
                              label: 'Live TUI',
                              icon: <RodeoIcon name="terminal" size={13} />,
                            },
                          ]}
                        />

                        <Button
                          variant="ghost" size="sm"
                          aria-expanded={showRunDetails}
                          aria-controls={showRunDetails ? 'run-details' : undefined}
                          onClick={() => setShowRunDetails((shown) => !shown)}
                        >
                          <PanelRight size={14} /> Details
                        </Button>
                      </div>
                    </div>

                    <div className="studio-body" ref={studioBodyRef} onScroll={event => {
                      if (studioTab !== 'transcript') return;
                      const body = event.currentTarget;
                      followLatest.current = body.scrollHeight - body.scrollTop - body.clientHeight < 56;
                      setShowLatest(!followLatest.current);
                    }}>
                      {studioTab === 'diff' && (
                        workspacePath && (activeDetail || detailError) ? (
                          <WorkspaceDiff
                            key={JSON.stringify([activeRunId, workspacePath])}
                            path={workspacePath}
                            base={
                              activeDetail?.kind === 'pipeline'
                                ? activeDetail.pipeline.baseCommit || activeDetail.pipeline.baseBranch
                                : 'main'
                            }
                            updatedAt={activeRunRecord.updatedAt}
                          />
                        ) : (
                          <p className="transcript-empty" role="status">
                            {activeDetail || detailError ? 'No workspace for this run.' : <LoadingScene>Loading workspace…</LoadingScene>}
                          </p>
                        )
                      )}

                      {studioTab === 'tui' && activeDetail && (
                        <div className="terminal-window">
                          <div className="terminal-topbar">
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <RodeoIcon name="terminal" size={14} />
                              <span className="mono">
                                {ptyMode === 'agent'
                                  ? `${activeRunRecord.provider} --resume ${
                                      activeDetail.kind === 'solo'
                                        ? activeDetail.solo.nativeId || activeDetail.solo.id
                                        : activeDetail.pipeline.id
                                    }`
                                  : `zsh (${activeRunRecord.worktreePath || activeRunRecord.repoPath})`}
                              </span>
                            </div>
                            <div style={{ display: 'flex', gap: 6 }}>
                              <Button
                                size="sm" variant={ptyMode === 'agent' ? 'default' : 'outline'}
                                onClick={() => setPtyMode('agent')}
                              >
                                Agent TUI
                              </Button>
                              <Button
                                size="sm" variant={ptyMode === 'zsh' ? 'default' : 'outline'}
                                onClick={() => setPtyMode('zsh')}
                              >
                                Workspace Shell (zsh)
                              </Button>
                              <Button
                                variant="ghost" size="sm"
                                onClick={() => setPtyEpoch((e) => e + 1)}
                              >
                                Reconnect
                              </Button>
                            </div>
                          </div>
                          <PtyTerminal
                            minHeight={0}
                            key={`${activeSessionTargetId}-${ptyMode}-${ptyEpoch}`}
                            ptyKey={`${activeSessionTargetId}:${ptyMode}`}
                            provider={
                              ptyMode === 'zsh' || activeRunRecord.provider === 'shell'
                                ? 'zsh'
                                : activeRunRecord.provider
                            }
                            cwd={
                              activeDetail.kind === 'solo'
                                ? activeDetail.solo.worktreePath || activeDetail.solo.cwd
                                : activeDetail.pipeline.promotedWorktreePath || activeDetail.pipeline.repoPath
                            }
                            nativeSessionId={
                              ptyMode === 'agent' && activeDetail.kind === 'solo'
                                ? activeDetail.solo.nativeId
                                : undefined
                            }
                            autonomyMode="autonomous"
                          />
                        </div>
                      )}

                      {studioTab === 'transcript' &&
                        (activeDetail?.kind === 'pipeline' ? (
                          <PipelineWorkspace
                            pipeline={activeDetail.pipeline}
                            liveProgressMap={liveProgressMap}
                            defaultProvider={defaultAgent}
                            onUpdated={async () => {
                              await refreshSnapshot();
                              await loadRunDetail(activeRunId, transcriptHighlight);
                            }}
                            onSwitchedToSolo={(nextId) => {
                              openRunInStudio(nextId, 'transcript');
                            }}
                            notify={pushToast}
                          />
                        ) : (
                        <div className="reading-column">
                          <div className="transcript-toolbar">
                            <span title={activeRunRecord.repoPath}>
                              {activeRunRecord.originLabel}
                              {activeRunRecord.repoPath && ' · ' + activeRunRecord.repoPath.split('/').filter(Boolean).at(-1)}
                            </span>
                            {totalTurns && totalTurns > (transcriptRows?.length ?? 0) ? (
                              <Button size="sm" variant="outline" onClick={() => setFullHistory(activeRunId)}>
                                Load all {totalTurns} entries
                              </Button>
                            ) : null}
                            <Picker
                              className="compact-select"
                              value={stepExpandMode}
                              onChange={setStepExpandMode}
                              label="Step display"
                              options={[
                                { value: 'compact', label: 'Grouped activity' },
                                { value: 'messages', label: 'Messages only' },
                                { value: 'recent', label: 'Recent steps' },
                                { value: 'all', label: 'All steps' },
                              ]}
                            />
                          </div>
                          {activeDetail?.kind === 'solo' && activeDetail.solo.provider === 'agy' &&
                            activeDetail.solo.transcriptPath?.endsWith('/transcript.jsonl') && (
                            <p className="transcript-empty" role="status">
                              Only Antigravity’s short log is available. Some messages may be incomplete.
                            </p>
                          )}
                          {activeDetail ? (
                            <Transcript
                              key={JSON.stringify([activeRunId, stepExpandMode, transcriptHighlight])}
                              messages={activeDetail.solo.messages || []}
                              highlight={transcriptHighlight}
                              mode={stepExpandMode}
                              live={liveProgress}
                            />
                          ) : (
                            <p className="transcript-empty" role="status">
                              {detailError ? 'Transcript unavailable for this run.' : <LoadingScene>Loading transcript…</LoadingScene>}
                            </p>
                          )}
                        </div>
                      ))}
                    </div>

                    {studioTab === 'transcript' && showLatest && (
                      <div className="studio-latest">
                        <Button variant="outline" size="sm" onClick={jumpToLatest}>
                          <ChevronDown size={14} /> Jump to latest
                        </Button>
                      </div>
                    )}
                    {/* STUDIO FOLLOW-UP COMPOSER */}
                    {activeRunRecord.sessionKind !== 'ship' &&
                      activeRunRecord.sessionKind !== 'check' &&
                      activeRunRecord.sessionKind !== 'pipeline' &&
                      activeDetail?.kind !== 'pipeline' && (
                        <RunComposer
                          key={activeRunId}
                          targetId={activeSessionTargetId}
                          solo={activeDetail?.solo}
                          live={liveProgress}
                          models={soloProvider ? [...(agentModels[soloProvider] ?? []), snapshot?.agentDefaults?.[soloProvider].model ?? ''] : []}
                          onSettingsSaved={settings => setActiveDetail(current =>
                            current?.kind === 'solo' && current.solo.id === activeSessionTargetId
                              ? { ...current, solo: { ...current.solo, settings } } : current)}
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
                  <div style={{ padding: 32, color: 'var(--text-muted)' }}>
                    Select a Run on the left to inspect its transcript, diff, or live TUI.
                  </div>
                )}
              </div>

              {/* RIGHT PANE: RUN METADATA, GOAL LINK & ZERO-AI SHIP */}
              {activeRunRecord && showRunDetails && (
                <div className="studio-right" id="run-details">
                  <Button variant="ghost" size="sm" className="details-close" onClick={() => setShowRunDetails(false)}>
                    <RodeoIcon name="close" size={14}/> Close details
                  </Button>
                  {snapshot.workQueue?.items.some((item) => item.reviewRuns?.some((run) => run.runId === activeRunRecord.id)) && (
                    <ActionButton
                      variant="outline" size="sm"
                      disabled={['running', 'collaborating'].includes(activeRunRecord.status)}
                      title={['running', 'collaborating'].includes(activeRunRecord.status)
                        ? 'Wait for the current pass to finish'
                        : 'Review the merge request again in this session, with the current instructions'}
                      busyLabel="Starting…"
                      onFailure={pushToast}
                      action={async () => {
                        await api.reviewMergeRequest({ runId: activeRunRecord.id });
                        pushToast('Reviewing the merge request again in this session');
                      }}
                    >
                      <RodeoIcon name="refresh" size={13} /> Review again
                    </ActionButton>
                  )}
                  {activeRunRecord.sessionKind === 'solo' && (
                    <ActionButton
                      variant="outline"
                      size="sm"
                      title="Ask Rodeo to re-plan this request as a multi-agent Pipeline (stops at Approve Gate first)"
                      busyLabel="Planning…"
                      onFailure={pushToast}
                      action={async () => {
                        const drafted = await api.createPipelineDraft({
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
                      <RodeoIcon name="routine" size={13} /> Re-plan as Pipeline
                    </ActionButton>
                  )}
                  {activeRunRecord.sessionKind === 'solo' && (
                    <Button
                      variant="outline" size="sm"
                      title="Save this request as a reusable Routine"
                      onClick={() => setEditor({
                        kind: 'routine',
                        seed: {
                          title: activeRunRecord.title,
                          prompt: activeRunRecord.instruction || activeRunRecord.title,
                          repoPath: activeRunRecord.repoPath,
                        },
                      })}
                    >
                      <RodeoIcon name="routine" size={13} /> Save as Routine
                    </Button>
                  )}
                  <div className="card">
                    <div
                      style={{
                        fontSize: 11.5,
                        fontWeight: 600,
                        color: 'var(--text-secondary)',
                        marginBottom: 10,
                      }}
                    >
                      Run Record
                    </div>
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 7,
                        fontSize: 12,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span style={{ color: 'var(--text-muted)' }}>Origin</span>
                        <span>{activeRunRecord.originLabel}</span>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span style={{ color: 'var(--text-muted)' }}>Status</span>
                        <strong>{activePhase || activeRunRecord.status}</strong>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span style={{ color: 'var(--text-muted)' }}>Metric</span>
                        <span className="mono" style={{ color: 'var(--accent-bright)' }}>
                          {activeRunRecord.measuredValue || '—'}
                        </span>
                      </div>
                      {activeRunRecord.prUrl && (
                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                          <span style={{ color: 'var(--text-muted)' }}>Code review</span>
                          <a
                            href={/^https?:\/\//i.test(activeRunRecord.prUrl) ? activeRunRecord.prUrl : undefined}
                            target="_blank"
                            rel="noreferrer"
                            className="md-link mono"
                            style={{ fontSize: 11 }}
                          >
                            {mergeRequestNumber ? 'Open MR !' + mergeRequestNumber : 'Open PR'}
                          </a>
                        </div>
                      )}
                    </div>

                    {goalViews && (
                      <goalViews.Metrics key={activeRunRecord.id + '-' + activeRunRecord.goalId}
                        runId={activeRunRecord.id} goal={goalMap.get(activeRunRecord.goalId || '')}
                        refresh={refreshSnapshot} toast={pushToast} />
                    )}
                  </div>

                  {goalViews && (
                    <goalViews.Link run={activeRunRecord} goals={goals} refresh={refreshSnapshot} toast={pushToast} />
                  )}

                  {!!projectMap.get(activeRunRecord.projectId)?.shipCommands.length && (
                    <div className="card">
                      <div
                        style={{
                          fontSize: 11.5,
                          fontWeight: 600,
                          color: 'var(--text-secondary)',
                          marginBottom: 8,
                        }}
                      >
                        Zero-AI Ship · {projectMap.get(activeRunRecord.projectId)!.name}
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
                              0 tokens
                            </span>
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
                      <RodeoIcon name="rules" size={13.5} /> Distill Lesson to Shared Rules
                    </Button>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ==================== VIEW 5: SAVED CHECKS ==================== */}
        {view === 'checks' && (
          <div className="view-container">
            <div className="page-head">
              <div>
                <h2 className="page-title">
                  <RodeoIcon name="check" size={19} style={{ color: 'var(--agy)' }} />
                  <span>Saved Checks</span>
                </h2>
                <p className="page-sub">
                  Track repository health and product metrics over time. Run one check or the whole project.
                </p>
              </div>
              <div className="upgrade-buttons">
                {projectFilter}
                <Button variant="outline" busyLabel={runningCheck === 'all' && 'Running…'} disabled={!!runningCheck} onClick={()=>void runChecks()}>
                  <RodeoIcon name="routine" size={14} /> Run Project Checks
                </Button>
                <Button variant="default" onClick={()=>openUpgrades(activeProject==='all'?undefined:{kind:'project',id:activeProject},'Add a saved check ')}>
                  <RodeoIcon name="plus" size={14}/> New Check
                </Button>
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {savedChecks
                .filter((s) => matchesActiveProject(s.projectId))
                .sort((a,b) => Number(!!b.reportSources) - Number(!!a.reportSources))
                .map((series) => {
                  const proj = projectMap.get(series.projectId);
                  const linked = routines.find((r) => r.id === series.routineId && r.projectId === series.projectId && r.shape === 'saved_check');
                  return (
                    <div className="card" tabIndex={-1} id={'checks-' + series.id} key={series.id}>
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          marginBottom: 10,
                          gap: 12,
                          flexWrap: 'wrap',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 9, flexWrap: 'wrap' }}>
                          {proj && <ProjectEmblemIcon emblem={proj.emblem} icon={proj.icon} size={15} />}
                          <span className="card-title">{series.title}</span>
                          <Button variant="outline" size="sm" busyLabel={runningCheck === series.id && 'Running…'} disabled={!!runningCheck} onClick={()=>void runChecks(series.id)}>
                            Run check
                          </Button>
                          <Button
                            variant="outline" size="sm"
                            onClick={() => openUpgrades(linked
                              ? { kind: 'routine', id: linked.id }
                              : { kind: 'check', id: series.id })}
                          >
                            {linked ? 'Edit Routine' : 'Edit Check'}
                          </Button>
                          <DeleteItem
                            kind="check"
                            compact
                            title={series.title}
                            description={linked
                              ? `Its routine “${linked.title}” will also be deleted. You can restore both from Version history in System Upgrades.`
                              : 'You can restore it from Version history in System Upgrades.'}
                            remove={async () => {
                              await api.deleteCheck(series.id);
                              await refreshSnapshot();
                              pushToast(`Deleted "${series.title}"`);
                            }}
                          />
                        </div>
                        {!series.reportSources && <span className="mono" style={{ fontSize: 11.5, color: series.entries[0]?.status==='warn'?'var(--warn)':'var(--text-secondary)' }}>
                          {series.trendSummary||'Not run yet'}
                        </span>}
                      </div>

                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        {series.reportSources && <CheckReport key={series.reportView || 'default'} series={series}/>}
                        {!!series.setupNeeded?.length && <details className="report-setup">
                          <summary>Set up {series.setupNeeded.join(', ')} for {series.projectId}</summary>
                          <p>Add these project settings to <code>reporting.json</code> in your data directory (<code>~/.rodeo-core</code> for the packaged CLI, <code>~/.rodeo</code> for source builds, or <code>RODEO_DATA_DIR</code> if set). Replace the example values and keep other projects in the same file.</p>
                          <pre>{JSON.stringify({[series.projectId]:{
                            pgService:series.reportSources?.includes('supabase')?'read-only-service-name':undefined,
                            chatEvent:series.reportSources?.includes('chatSessions')?'chat_message_sent':undefined,
                            ga4Property:series.reportSources?.some(s=>s==='ga4'||s==='chatSessions')?'123456789':undefined,
                            searchSite:series.reportSources?.includes('searchConsole')?'sc-domain:example.com':undefined
                          }},null,2)}</pre>
                          <p>Rodeo uses local Google MCP servers when available. You can also use psql services and gcloud. Keep passwords and tokens out of this file.</p>
                        </details>}
                        {!series.reportSources && series.entries.map((e) => (
                          <div
                            key={e.id}
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              padding: '8px 11px',
                              borderRadius: 8,
                              background: 'var(--bg-input)',
                              border: '1px solid var(--border-subtle)',
                              fontSize: 12,
                              gap: 12,
                            }}
                          >
                            <span>
                              <strong
                                className="mono"
                                style={{
                                  color: 'var(--text-secondary)',
                                  marginRight: 10,
                                  fontWeight: 500,
                                }}
                              >
                                {formatRelativeAndDate(e.createdAt)}
                              </strong>
                              {e.summary}
                            </span>
                            <span
                              className="tag-soft"
                              style={{
                                color: e.status === 'warn' ? 'var(--warn)' : 'var(--success)',
                              }}
                            >
                              {e.status === 'warn' ? 'Anomaly' : 'Healthy'}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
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
                  <span>Projects & Shipping Pipelines</span>
                </h2>
                <p className="page-sub">
                  Multi-repository mapping, GitHub Actions CI remotes, data sources, zero-token
                  shipping commands, and shared agent rules.
                </p>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <Button variant="outline" onClick={() => setEditor({ kind: 'rule' })}>
                  <RodeoIcon name="rules" size={14} /> New Shared Rule
                </Button>
                <Button variant="default" onClick={() => setEditor({ kind: 'project' })}>
                  <RodeoIcon name="plus" size={14} /> Add Project
                </Button>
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
                gridTemplateColumns: 'repeat(auto-fill, minmax(430px, 1fr))',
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
                        Edit
                      </Button>
                      <ActionButton
                        variant="ghost"
                        size="sm"
                        title={
                          p.icon?.source === 'repo'
                            ? `Discovered from ${p.icon.relPath ?? 'repository'} · Click to rescan`
                            : 'Discover repo icon or generate a new custom icon'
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
                        <RodeoIcon name="spark" size={13} /> Icon
                      </ActionButton>
                    </div>
                    <span className="tag-soft mono">
                      {p.githubRemote ? `${p.githubRemote} · ${p.ciStatus}` : p.ciStatus}
                    </span>
                  </div>

                  <div
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      color: 'var(--text-muted)',
                      marginBottom: 5,
                    }}
                  >
                    Repositories ({p.repos.length})
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                      marginBottom: 12,
                    }}
                  >
                    {p.repos.map((r) => (
                      <code
                        key={r}
                        className="mono"
                        style={{
                          fontSize: 11.5,
                          padding: '5px 9px',
                          background: 'var(--bg-input)',
                          border: '1px solid var(--border-subtle)',
                          borderRadius: 7,
                          color: 'var(--text-secondary)',
                        }}
                      >
                        {r}
                      </code>
                    ))}
                  </div>

                  <div
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      color: 'var(--text-muted)',
                      marginBottom: 5,
                    }}
                  >
                    Telemetry & Discovery
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
                    {p.dataSources.map((d) => (
                      <span key={d} className="tag-soft">
                        <RodeoIcon name="check" size={12} /> {d}
                      </span>
                    ))}
                    <span className="tag-soft">
                      <RodeoIcon name="terminal" size={12} /> {p.sessionCount || 0} runs linked
                    </span>
                  </div>

                  <div
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      color: 'var(--text-muted)',
                      marginBottom: 6,
                    }}
                  >
                    Zero-AI Shipping Commands
                  </div>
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
                <span>Shared Agent Rules (CLAUDE.md · AGENTS.md · .gemini)</span>
              </div>
              <span className="section-hint">
                Sync conventions across Claude Code, Codex, and Antigravity
              </span>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {rules.map((r) => (
                <div className="card" key={r.id}>
                  <div className="card-top">
                    <div>
                      <div className="card-title">{r.title}</div>
                      <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 2 }}>
                        {r.source} · Repo: <span className="mono">{r.targetRepo}</span>
                      </div>
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <Button variant="outline" size="sm" onClick={() => openUpgrades({ kind: 'rule', id: r.id })}>
                        Edit
                      </Button>
                      <Button
                        variant="success" size="sm"
                        onClick={async () => {
                          const res = await api.syncRule(r.id);
                          await refreshSnapshot();
                          pushToast(`Synced rule to ${res.writtenFiles.length} instruction files`);
                        }}
                      >
                        {r.status === 'synced' ? 'Re-sync Files' : 'Sync to Repo Files'}
                      </Button>
                      <Button
                        variant="ghost" size="sm"
                        onClick={async () => {
                          await api.dismissRule(r.id);
                          await refreshSnapshot();
                        }}
                      >
                        Dismiss
                      </Button>
                    </div>
                  </div>
                  <div className="rule-snippet">{r.ruleContent}</div>
                </div>
              ))}
            </div>
          </div>
        )}
        </>}
      </main>

      {/* ==================== MODAL 1: ZERO-AI SMART SHIP ==================== */}
      {shipModalOpen && shipProject && shipCommand && (
        <div
          className="modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShipModalOpen(false);
          }}
        >
          <div className="modal">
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
                <h3 style={{ fontSize: 15, fontWeight: 600 }}>
                  {shipProject.name} · {shipCommand.label}
                </h3>
              </div>
              <Button variant="ghost" size="sm" onClick={() => setShipModalOpen(false)}>
                Close
              </Button>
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
                  Executes deterministically via local <code className="mono">git</code> with{' '}
                  <strong>0 agent tokens</strong>. Untracked credential files are automatically
                  blocked.
                </div>

                {!shipPreview ? (
                  <div className="card" style={{ marginBottom: 12 }}>
                    <Orbit /> Inspecting repository status…
                  </div>
                ) : shipPreview.files.length === 0 ? (
                  <div className="card" style={{ marginBottom: 12, color: 'var(--text-secondary)' }}>
                    Working tree at <code className="mono">{shipPreview.repoPath}</code> (
                    <code className="mono">{shipPreview.branch}</code>) has no uncommitted files.
                  </div>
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
                        Files on branch {shipPreview.branch} ({shipPreview.repoPath})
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
                                borderColor: 'rgba(245, 166, 35, 0.35)',
                              }}
                            >
                              Blocked · {f.blockedReason}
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
                        Commit Message
                      </label>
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
                    Cancel
                  </Button>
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
                    <span>Confirm Commit & Push</span>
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
                  Confirm deterministic project command (0 AI tokens, full output logged to Runs):
                </div>
                <div className="diff-box" style={{ marginBottom: 14 }}>
                  {`$ cd ${shipCommand.cwd || shipProject.primaryRepo}\n$ ${shipCommand.command}`}
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                  <Button variant="ghost" onClick={() => setShipModalOpen(false)}>
                    Cancel
                  </Button>
                  <Button
                    variant="ship"
                    busyLabel={shippingBusy && 'Executing…'}
                    onClick={() => void handleConfirmShip()}
                  >
                    <RodeoIcon name="deploy" size={13.5} />
                    <span>Execute Now (0 tokens)</span>
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {editor && (
        <DefinitionEditor
          target={editor}
          projects={projects}
          goals={goals}
          defaultProject={selectedShipProject}
          defaultAgent={defaultAgent}
          onClose={() => setEditor(null)}
          onSaved={(projectId, newGoalId) => {
            setEditor(null);
            if (projectId && !matchesActiveProject(projectId)) setActiveProject(projectId);
            if (editor.kind === 'goal') openGoal(newGoalId);
            if (editor.kind === 'routine') {
              setRoutineFilter('all');
              setView('routines');
            }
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
            <button aria-label="Dismiss notification" onClick={() => setToasts(prev => prev.filter(item => item.id !== t.id))}>
              <RodeoIcon name="close" size={14} />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
