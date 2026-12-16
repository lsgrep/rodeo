import React, { useEffect } from 'react';
import { Copy, Github, Terminal } from 'lucide-react';
import { version } from '../../package.json';
import { arenaHref, navigateSpa, shouldInterceptNavigation } from '../routing';
import { RodeoIcon } from './Icons';
import { ThemeSwitcher } from './ThemeSwitcher';

const repo = 'https://github.com/lsgrep/rodeo';
const shortcuts = ['Inbox', 'Runs', 'Pipelines', 'Routines'] as const;

function Workspace() {
  function open(event: React.MouseEvent<HTMLAnchorElement>) {
    if (!shouldInterceptNavigation(event)) return;
    event.preventDefault();
    navigateSpa(event.currentTarget.href);
  }

  return (
    <>
      <a className="home-enter" href={arenaHref()} onClick={open}>
        Enter Arena <RodeoIcon name="arrowRight" size={17} />
      </a>
      <nav className="home-links" aria-label="Workspace">
        {shortcuts.map(label => (
          <a key={label} href={arenaHref(label.toLowerCase())} onClick={open}>{label}</a>
        ))}
      </nav>
    </>
  );
}

function QuickStart() {
  return (
    <>
      <div className="home-command">
        <Terminal size={18} aria-hidden="true" />
        <code id="commands">npx rdo.run start</code>
        <button id="copy" hidden type="button" aria-label="Copy start command">
          <Copy size={15} aria-hidden="true" />
          <span role="status">Copy</span>
        </button>
      </div>
      <p className="home-hint">
        Run in your project folder with Node.js 24+.{' '}
        <a href={repo + '#quick-start'}>Setup guide</a>
      </p>
    </>
  );
}

export function HomePage({ mode = 'local', children }: { mode?: 'local' | 'public'; children?: React.ReactNode }) {
  const local = mode === 'local';
  useEffect(() => {
    document.title = 'Rodeo — A local workspace for coding agents';
  }, []);

  const intro = (
    <>
      <h1>Run coding agents<br />in <span>one workspace.</span></h1>
      <p className="home-lead">
        Use Claude Code, Codex, and Antigravity side by side.
        Compare diffs and resume sessions across Git worktrees.
      </p>
      {local ? <Workspace /> : <QuickStart />}
    </>
  );

  return (
    <div className="home-shell">
      <header className="home-header">
        <a href="/" className="home-brand">
          <RodeoIcon name="rodeoMark" size={28} /> Rodeo
        </a>
        <div className="home-actions">
          {local ? <ThemeSwitcher /> : <div id="appearance" />}
          <a className="home-github" href={repo} aria-label="GitHub">
            <Github size={16} aria-hidden="true" /><span>GitHub</span>
          </a>
        </div>
      </header>

      <main className={children ? 'home-showcase' : 'home-hero'}>
        {children ? <div className="home-hero">{intro}</div> : intro}
        {children}
      </main>

      <footer className="home-footer">
        <span>Rodeo v{version}</span>
        <nav className="home-links" aria-label="Resources">
          <a href={repo + '/blob/main/docs/usage.md'}>User guide</a>
          <a href="https://www.npmjs.com/package/rdo.run">npm</a>
          <a href={repo + '/issues'}>Issues</a>
        </nav>
      </footer>
    </div>
  );
}
