import React from 'react';
import { Github, Menu } from 'lucide-react';
import { homeCopy, type Language } from '../homeLanguages';
import { repo, sitePaths } from '../siteLinks';

export interface SiteHeaderProps {
  language: Language;
  origin: string;
  brandHref: string;
  overviewHref: string;
  currentPath: string;
  sectionLinks?: React.ReactNode;
  appearance: React.ReactNode;
  account?: React.ReactNode;
}

function isDocsPath(path: string) {
  return path === sitePaths.docs || path.startsWith('/docs/');
}

function SiteNavLinks({
  language,
  origin,
  overviewHref,
  currentPath,
}: Pick<SiteHeaderProps, 'language' | 'origin' | 'overviewHref' | 'currentPath'>) {
  const t = homeCopy[language];
  const items = [
    { href: overviewHref, label: t.overview, active: currentPath === '/' },
    { href: origin + sitePaths.docs, label: t.docs, active: isDocsPath(currentPath) },
    { href: origin + sitePaths.downloads, label: t.downloadsNav, active: currentPath === sitePaths.downloads },
    { href: origin + sitePaths.changelog, label: t.changelog, active: currentPath === sitePaths.changelog },
    { href: origin + sitePaths.remote, label: t.remote, active: currentPath === sitePaths.remote },
    { href: origin + sitePaths.ios, label: 'iOS', active: currentPath === sitePaths.ios },
    { href: origin + sitePaths.about, label: t.about, active: currentPath === sitePaths.about },
  ];

  return (
    <>
      {items.map((item) => (
        <a key={item.href} href={item.href} aria-current={item.active ? 'page' : undefined}>
          {item.label}
        </a>
      ))}
    </>
  );
}

export function SiteHeader({
  language,
  origin,
  brandHref,
  overviewHref,
  currentPath,
  sectionLinks,
  appearance,
  account,
}: SiteHeaderProps) {
  const t = homeCopy[language];

  function closeAfterChoice(event: React.MouseEvent<HTMLDetailsElement>) {
    if (event.target instanceof Element && event.target.closest('a')) {
      event.currentTarget.open = false;
    }
  }

  return (
    <header className="home-header">
      <a href={brandHref} className="home-brand">
        <span aria-hidden="true" className="rodeo-mark" />
        <span className="home-brand-word">Rodeo</span>
      </a>

      <nav className="home-nav" aria-label={t.siteNav}>
        <SiteNavLinks
          language={language}
          origin={origin}
          overviewHref={overviewHref}
          currentPath={currentPath}
        />
      </nav>

      <div className="home-actions">
        <details className="home-language home-menu" onClick={closeAfterChoice}>
          <summary className="home-menu-trigger" aria-label={t.menu} title={t.menu}>
            <Menu size={18} aria-hidden="true" />
          </summary>
          <nav aria-label={t.siteNav}>
            <SiteNavLinks
              language={language}
              origin={origin}
              overviewHref={overviewHref}
              currentPath={currentPath}
            />
            {sectionLinks && (
              <>
                <div className="home-menu-divider" role="separator" />
                {sectionLinks}
              </>
            )}
          </nav>
        </details>
        {appearance}
        <a className="home-github" href={repo} aria-label="GitHub">
          <Github size={15} aria-hidden="true" />
          <span>GitHub</span>
        </a>
        {account}
      </div>
    </header>
  );
}
