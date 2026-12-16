import React, { useEffect, useState } from 'react';
import type { DashboardSnapshot } from '@rodeo/protocol';
import { HomeLayout } from './HomeLayout';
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

  return (
    <HomeLayout
      headerActions={
        <>
          <ThemeSwitcher />
          <ArenaLink className="home-btn home-btn-primary">
            <span>Enter Arena</span>
            <RodeoIcon name="arrowRight" size={14} />
          </ArenaLink>
        </>
      }
      actions={
        <>
          <ArenaLink className="home-btn home-btn-primary home-btn-lg" hash="#inbox">
            Open Inbox
            <RodeoIcon name="arrowRight" size={15} />
          </ArenaLink>
          <ArenaLink className="home-btn home-btn-secondary home-btn-lg" hash="#system">
            Agent settings
          </ArenaLink>
        </>
      }
      panel={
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
      }
      featureLink={(item) => (
        <ArenaLink hash={item.arenaHash} className="home-inline-link">
          <span>{item.linkLabel}</span>
          <RodeoIcon name="arrowRight" size={13} />
        </ArenaLink>
      )}
      overview={<ArenaLink hash="#system" className="home-inline-link">Overview</ArenaLink>}
      footerLinks={
        <>
          <ArenaLink>Arena</ArenaLink>
          <ArenaLink hash="#routines">Routines</ArenaLink>
          <ArenaLink hash="#runs">Runs</ArenaLink>
          <ArenaLink hash="#search">History Search</ArenaLink>
          <ArenaLink hash="#system">System</ArenaLink>
        </>
      }
    />
  );
}
