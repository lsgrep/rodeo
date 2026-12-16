import type { IconName } from './components/Icons';

export const CORE_CAPABILITIES: {
  id: string;
  title: string;
  icon: IconName;
  summary: string;
  arenaHash: string;
  linkLabel: string;
}[] = [
  {
    id: 'inbox',
    title: 'Start a task',
    icon: 'inbox',
    summary: 'Choose a project and agent. Attach a screenshot or reference a previous run for context.',
    arenaHash: '#inbox',
    linkLabel: 'Open Inbox',
  },
  {
    id: 'runs',
    title: 'Review a run',
    icon: 'terminal',
    summary: 'Follow the terminal, inspect the diff, or send a follow-up in the same session.',
    arenaHash: '#runs',
    linkLabel: 'View runs',
  },
  {
    id: 'pipelines',
    title: 'Compare approaches',
    icon: 'branch',
    summary: 'Review the plan, run independent attempts in separate worktrees, and compare the results.',
    arenaHash: '#pipelines',
    linkLabel: 'Open pipelines',
  },
  {
    id: 'routines',
    title: 'Automate recurring work',
    icon: 'routine',
    summary: 'Save a task to run on demand, on a schedule, or when a GitHub Actions check fails.',
    arenaHash: '#routines',
    linkLabel: 'View routines',
  },
  {
    id: 'checks',
    title: 'Track changes over time',
    icon: 'check',
    summary: 'Save a repository command or product report and compare its results across runs.',
    arenaHash: '#checks',
    linkLabel: 'View saved checks',
  },
  {
    id: 'history',
    title: 'Find past work',
    icon: 'search',
    summary: 'Search local agent transcripts and filter the results by project or provider.',
    arenaHash: '#search',
    linkLabel: 'Search history',
  },
];
