import React from 'react';
import { version as appVersion } from '../../package.json';
import { CORE_CAPABILITIES } from '../homeCatalog';
import { RodeoIcon } from './Icons';

interface HomeLayoutProps {
  headerActions: React.ReactNode;
  actions: React.ReactNode;
  panel: React.ReactNode;
  featureLink?: (item: typeof CORE_CAPABILITIES[number]) => React.ReactNode;
  overview: React.ReactNode;
  footerLinks: React.ReactNode;
}

// Shared presentation for the local dashboard and the static public website.
export function HomeLayout({ headerActions, actions, panel, featureLink, overview, footerLinks }: HomeLayoutProps) {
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
            {headerActions}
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
              <div className="home-cta-row">{actions}</div>
            </div>
            {panel}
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
                {featureLink?.(item)}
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
                {overview}.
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
            {footerLinks}
          </div>
        </div>
      </footer>
    </div>
  );
}
