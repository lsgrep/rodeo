import { ChevronDown, Clock, GitCommitHorizontal } from 'lucide-react';
import { getDesktopBridge } from '../desktop';
import { repo, sitePaths } from '../siteLinks';
import { useHomeText } from '../homeLocales/context';
import { PerchedCat } from './PerchedCat';

declare const __WEB_BUILD__: { version: string; revision?: string; builtAt: string };

export function SidebarBuild({ rail = false }: { rail?: boolean }) {
  if (typeof __WEB_BUILD__ === 'undefined') return null;
  const { version, revision, builtAt } = __WEB_BUILD__;
  const date = new Date(builtAt).toLocaleDateString(undefined, {
    month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  });
  if (rail) {
    return (
      <div className="sidebar-build" title={`Rodeo v${version}, ${date}`}>
        <span className="version-chip">v{version}</span>
      </div>
    );
  }
  return (
    <>
      <PerchedCat className="sidebar-cat" />
      <details className="sidebar-build">
        <summary>
          <span className="version-chip">v{version}</span>
          <time dateTime={builtAt.slice(0, 10)}>{date}</time>
          <ChevronDown size={14} aria-hidden="true" />
        </summary>
        <div className="sidebar-build-info">
          {revision && <span><GitCommitHorizontal size={14} aria-label="Commit" />{revision}</span>}
          <time dateTime={builtAt}><Clock size={14} aria-label="Build time" />{builtAt.slice(11, 19)} UTC</time>
          <a href={`${repo}/tree/${getDesktopBridge()?.sourceRef ?? 'v' + version}`} target="_blank" rel="noreferrer">
            Source code · AGPL-3.0
          </a>
        </div>
      </details>
    </>
  );
}

function BuildDetails() {
  if (typeof __WEB_BUILD__ === 'undefined') return null;
  const { version, revision, builtAt } = __WEB_BUILD__;
  return (
    <div className="web-build">
      <span>Rodeo Web v{version}{revision && ` (${revision})`}</span>{' '}
      <time dateTime={builtAt}>{builtAt.slice(0, 19).replace('T', ' ')} UTC</time>
    </div>
  );
}

export function DashboardFooter() {
  const t = useHomeText();
  return (
    <footer className="dashboard-footer">
      <div className="dashboard-footer-inner">
        <BuildDetails />
        <nav aria-label={t.resources}>
          <a href={sitePaths.docs}>{t.docs}</a>
          <a href={sitePaths.changelog}>{t.changelog}</a>
          <a href={sitePaths.privacy}>{t.privacy}</a>
          <a href={sitePaths.terms}>{t.terms}</a>
        </nav>
      </div>
    </footer>
  );
}
