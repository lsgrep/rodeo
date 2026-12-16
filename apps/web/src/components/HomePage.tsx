import React, { useEffect, useState } from 'react';
import type { DashboardSnapshot } from '@rodeo/protocol';
import { version as appVersion } from '../../package.json';
import { CORE_CAPABILITIES } from '../homeCatalog';
import { arenaHref, navigateSpa, shouldInterceptNavigation } from '../routing';
import { RodeoIcon } from './Icons';
import { ThemeSwitcher } from './ThemeSwitcher';

const workspaceLinks = [
  ['projects', 'Projects', '#projects'],
  ['runs', 'Runs', '#runs'],
  ['routines', 'Routines', '#routines'],
  ['savedChecks', 'Saved checks', '#checks'],
] as const;

type Counts = Record<typeof workspaceLinks[number][0], number>;

function ArenaLink({
  hash = '',
  className,
  children,
}: {
  hash?: string;
  className?: string;
  children: React.ReactNode;
}) {
  const href = arenaHref(hash);
  return (
    <a
      href={href}
      className={className}
      onClick={(e) => {
        if (!shouldInterceptNavigation(e)) return;
        e.preventDefault();
        navigateSpa(href);
      }}
    >
      {children}
    </a>
  );
}

export function HomePage() {
  const [counts, setCounts] = useState<Counts | 'unavailable' | null>(null);

  useEffect(() => {
    document.title = 'Rodeo — Local coding workspace';
    const controller = new AbortController();
    fetch('/api/snapshot', { signal: controller.signal })
      .then((res): Promise<DashboardSnapshot> => {
        if (!res.ok) throw new Error(res.statusText);
        return res.json();
      })
      .then((snap) => setCounts({
        projects: snap.projects.length,
        runs: snap.runsTotal ?? snap.runs.length,
        routines: snap.routines.length,
        savedChecks: snap.savedChecks.length,
      }))
      .catch(() => {
        if (!controller.signal.aborted) setCounts('unavailable');
      });
    return () => controller.abort();
  }, []);

  // Scroll to section anchor inside .home-shell when hash changes
  useEffect(() => {
    const scrollToHash = () => {
      const id = window.location.hash.replace(/^#/, '');
      if (!id) return;
      const el = document.getElementById(id);
      el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    scrollToHash();
    window.addEventListener('hashchange', scrollToHash);
    return () => window.removeEventListener('hashchange', scrollToHash);
  }, []);

  const shortVersion = appVersion.replace(/\.0$/, '');

  return (
    <div className="home-shell">
      <header className="home-header">
        <div className="home-container home-header-inner">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <a href="#top" className="home-brand">
              <RodeoIcon name="rodeoMark" size={28} />
              <span>Rodeo</span>
            </a>
            <span className="version-chip">v{shortVersion}</span>
          </div>

          <nav className="home-nav" aria-label="Home sections">
            <a href="#core">Workspace</a>
            <a href="#faq">FAQ</a>
          </nav>

          <div className="home-header-actions">
            <ThemeSwitcher />
            <ArenaLink className="home-btn home-btn-primary">
              <span>Enter Arena</span>
              <RodeoIcon name="arrowRight" size={14} />
            </ArenaLink>
          </div>
        </div>
      </header>

      <main id="top" className="home-container">
        <section className="home-hero">
          <div className="home-hero-grid">
            <div>
              <h1 className="home-title">
                Run coding agents from <span className="home-title-accent">one workspace.</span>
              </h1>
              <p className="home-lead">
                Start a task with Claude Code, Codex, or Antigravity. Compare changes in
                separate Git worktrees and review the diff before merging.
              </p>
              <div className="home-cta-row">
                <ArenaLink className="home-btn home-btn-primary home-btn-lg" hash="#inbox">
                  Open Inbox
                  <RodeoIcon name="arrowRight" size={15} />
                </ArenaLink>
                <ArenaLink className="home-btn home-btn-secondary home-btn-lg" hash="#system">
                  Agent settings
                </ArenaLink>
              </div>
            </div>
            <section className="home-workspace" aria-labelledby="workspace-title">
              <h2 id="workspace-title">Local workspace</h2>
              {(!counts || counts === 'unavailable') && (
                <p role="status">{counts ? 'Could not load workspace counts.' : 'Loading workspace…'}</p>
              )}
              {workspaceLinks.map(([key, label, hash]) => (
                <ArenaLink key={key} hash={hash} className="home-workspace-row">
                  <span>{label}</span>
                  {counts && counts !== 'unavailable' && <strong>{counts[key].toLocaleString()}</strong>}
                  <RodeoIcon name="arrowRight" size={14} />
                </ArenaLink>
              ))}
            </section>
          </div>
        </section>

        <section id="core" className="home-section">
          <div className="home-section-head">
            <h2 className="home-section-title">Explore the workspace</h2>
          </div>
          <div className="home-core-grid">
            {CORE_CAPABILITIES.map((item) => (
              <article key={item.id} className="home-core-card">
                <div className="home-card-top">
                  <span className="home-icon-box">
                    <RodeoIcon name={item.icon} size={17} />
                  </span>
                </div>
                <h3>{item.title}</h3>
                <p>{item.summary}</p>
                <ArenaLink hash={item.arenaHash} className="home-inline-link">
                  <span>{item.linkLabel}</span>
                  <RodeoIcon name="arrowRight" size={13} />
                </ArenaLink>
              </article>
            ))}
          </div>
        </section>

        <section id="faq" className="home-section">
          <div className="home-section-head">
            <h2 className="home-section-title">Common questions</h2>
          </div>

          <div className="home-faq-grid">
            <div className="home-faq-item">
              <h3>How do I connect an agent?</h3>
              <p>
                Sign in to <code>claude</code>, <code>codex</code>, or <code>agy</code> in your
                terminal. Start Rodeo as the same user and check the available agents in{' '}
                <ArenaLink hash="#system" className="home-inline-link">Overview</ArenaLink>.
              </p>
            </div>
            <div className="home-faq-item">
              <h3>What stays on my machine?</h3>
              <p>
                Rodeo stores workspace settings and run history locally. Your chosen CLI can
                send prompts and project context to its provider. Your provider’s usage limits
                and charges apply.
              </p>
            </div>
          </div>
        </section>
      </main>

      <footer className="home-footer">
        <div className="home-container home-footer-inner">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <RodeoIcon name="rodeoMark" size={20} />
            <span>Rodeo v{shortVersion}</span>
          </div>
          <div className="home-footer-links">
            <ArenaLink>Arena</ArenaLink>
            <ArenaLink hash="#routines">Routines</ArenaLink>
            <ArenaLink hash="#runs">Runs</ArenaLink>
            <ArenaLink hash="#search">History Search</ArenaLink>
            <ArenaLink hash="#system">System</ArenaLink>
          </div>
        </div>
      </footer>
    </div>
  );
}
