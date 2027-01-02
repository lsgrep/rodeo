import React, { useEffect } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  AudioLines,
  BookOpen,
  Brain,
  Check,
  ChevronDown,
  Cloud,
  Compass,
  Copy,
  ListPlus,
  Plug,
  LogIn,
  Github,
  Globe,
  Laptop,
  LockKeyhole,
  Radio,
  Smartphone,
  Download,
} from 'lucide-react';
import { installCommand, npmGuide, npmPackage, sourceGuide, startCommand } from '../cliInstall';
import { repo, siteOrigin, sitePaths } from '../siteLinks';
import { Button } from './ui/button';
import { ComparisonMatrix } from './HomeComparison';
import { Features, GoalApproaches } from './HomeFeatures';
import { Pains } from './HomePains';
import { SiteHeader } from './SiteHeader';
import { Demo, Tour } from './HomeTour';
import { FooterRange } from './RanchScenes';
import { Landscape } from './HomeLandscape';
import { PlatformGlyph, ProviderGlyph } from './Icons';
import { LanguageMenu } from './LanguagePicker';
import { AppearanceSwitcher } from './AppearanceSwitcher';
import { siteFont, siteTheme } from '../theme';

import { HomeText, useHomeText } from '../homeLocales/context';
import { homeCopy, homePath, type Language } from '../homeLanguages';
import { bindHomeMenus } from '../homeMenus';

export const latestVersion = '2.7.0';
export const releaseUrl = `${repo}/releases/latest`;
export const downloads = {
  mac: `${repo}/releases/download/v${latestVersion}/Rodeo-${latestVersion}-arm64.dmg`,
  linuxAppImage: `${repo}/releases/download/v${latestVersion}/Rodeo-${latestVersion}-x86_64.AppImage`,
  linuxDeb: `${repo}/releases/download/v${latestVersion}/Rodeo-${latestVersion}-amd64.deb`,
  windows: `${repo}/releases/download/v${latestVersion}/Rodeo.Setup.${latestVersion}.exe`,
  windowsZip: `${repo}/releases/download/v${latestVersion}/Rodeo-${latestVersion}-win.zip`,
};

const featuredAgents = [
  { provider: 'claude', name: 'Claude Code' },
  { provider: 'codex', name: 'Codex' },
  { provider: 'agy', name: 'Antigravity' },
] as const;

const desktopPackages = [
  { platform: 'apple', name: 'macOS', format: 'Apple Silicon · .dmg', href: downloads.mac },
  { platform: 'linux', name: 'Linux', format: 'x64 · .AppImage', href: downloads.linuxAppImage },
  { platform: 'linux', name: 'Linux', format: 'x64 · .deb', href: downloads.linuxDeb },
  { platform: 'windows', name: 'Windows', format: 'x64 · .exe', href: downloads.windows },
  { platform: 'windows', name: 'Windows', format: 'x64 · .zip', href: downloads.windowsZip },
] as const;

function closeAfterChoice(event: React.MouseEvent<HTMLDetailsElement>) {
  if (event.target instanceof Element && event.target.closest('a')) event.currentTarget.open = false;
}

function CliInstall({ origin }: { origin: string }) {
  const t = useHomeText();
  const command = React.useRef<HTMLElement>(null);
  const [status, setStatus] = React.useState<'copy' | 'copied' | 'manual'>('copy');
  const [ready, setReady] = React.useState(false);
  useEffect(() => setReady(true), []);
  useEffect(() => {
    if (status === 'copy') return;
    const timer = window.setTimeout(() => setStatus('copy'), 2200);
    return () => window.clearTimeout(timer);
  }, [status]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(installCommand);
      setStatus('copied');
    } catch {
      if (command.current) window.getSelection()?.selectAllChildren(command.current);
      setStatus('manual');
    }
  }

  const label = status === 'copy' ? t.copyCommand : t[status];
  return (
    <div className="cli-install">
      <div className="cli-command">
        <a href={origin + npmGuide} title={t.installNpm} aria-label={`CLI · ${t.installNpm}`}>
          <PlatformGlyph platform="cli" size={14} /> CLI
        </a>
        <code ref={command}>{installCommand}</code>
        {ready && (
          <Button variant="ghost" size="icon" className="cli-copy" onClick={copy}
            aria-label={label} title={label}>
            {status === 'copied' ? <Check size={14} /> : <Copy size={14} />}
            <span role="status">{status !== 'copy' && label}</span>
          </Button>
        )}
      </div>
      <a href={origin + sourceGuide}>{t.fromSource} <ArrowRight size={14} aria-hidden="true" /></a>
    </div>
  );
}

function QuickStart({ origin, showIosPreview = false }: { origin: string; showIosPreview?: boolean }) {
  const t = useHomeText();

  return (
    <div className="quickstart-block">
      <div className="quickstart-actions">
        <details className="package-picker" onClick={closeAfterChoice}>
          <summary className="closing-primary">
            <Download size={16} aria-hidden="true" /> {t.download}
            <ChevronDown size={14} aria-hidden="true" />
          </summary>
          <nav aria-label={t.download}>
            {desktopPackages.map(({ platform, name, format, href }) => (
              <a key={href} href={href}>
                <PlatformGlyph platform={platform} size={16} /> {name}
                <small>{format}</small>
              </a>
            ))}
            <a href={npmPackage}>
              <PlatformGlyph platform="cli" size={16} /> CLI <small>{t.installNpm}</small>
            </a>
            <a href={origin + sourceGuide}>
              <PlatformGlyph platform="cli" size={16} /> CLI <small>{t.fromSource}</small>
            </a>
            <a href={releaseUrl}>{t.releases} <ArrowUpRight size={14} aria-hidden="true" /></a>
          </nav>
        </details>
        <a className="closing-secondary" href={origin + sitePaths.docs}>
          <BookOpen size={16} aria-hidden="true" /> {t.readDocs}
        </a>
      </div>
      <div className="download-platforms">
        {desktopPackages.filter((item, index) => item.platform !== desktopPackages[index - 1]?.platform).map(item => (
          <a href={item.href} key={item.platform} title={item.name + ' · ' + item.format}>
            <PlatformGlyph platform={item.platform} size={14} /> {item.name}
          </a>
        ))}
        {showIosPreview && (
          <a className="ios-preview-link" href={origin + sitePaths.ios}>
            <Smartphone size={14} aria-hidden="true" /> {t.iosPreview}
            <ArrowRight size={13} aria-hidden="true" />
          </a>
        )}
      </div>
      <CliInstall origin={origin} />
    </div>
  );
}

type ProgressStatus = 'shipped' | 'preview' | 'next';

function ReleasePreview({ origin }: { origin: string }) {
  const t = useHomeText();
  const updates: Array<{
    key: string;
    icon: React.ReactNode;
    title: string;
    body: string;
    status: ProgressStatus;
    href?: string;
    linkLabel?: string;
  }> = [
    {
      key: 'desktop',
      icon: (
        <span className="progress-os-cluster" aria-hidden="true">
          <PlatformGlyph platform="apple" size={16} />
          <PlatformGlyph platform="linux" size={16} />
          <PlatformGlyph platform="windows" size={14} />
        </span>
      ),
      title: t.desktopTitle,
      body: t.desktopBody,
      status: 'shipped',
    },
    {
      key: 'memory',
      icon: <Brain size={18} aria-hidden="true" />,
      title: 'Rodeo Memory',
      body: t.memoryBody,
      status: 'shipped',
    },
    {
      key: 'deep-solve',
      icon: <Compass size={18} aria-hidden="true" />,
      title: t.deepSolveTitle,
      body: t.deepSolveBody,
      status: 'shipped',
    },
    {
      key: 'acp',
      icon: <Plug size={18} aria-hidden="true" />,
      title: t.acp,
      body: t.acpBody,
      status: 'shipped',
    },
    {
      key: 'queue',
      icon: <ListPlus size={18} aria-hidden="true" />,
      title: t.queue,
      body: t.queueBody,
      status: 'shipped',
    },
    {
      key: 'ios',
      icon: <PlatformGlyph platform="apple" size={18} />,
      title: t.mobile,
      body: t.mobileBody,
      status: 'preview',
      href: origin + sitePaths.ios,
    },
    {
      key: 'live',
      icon: <AudioLines size={18} aria-hidden="true" />,
      title: t.liveTitle,
      body: t.liveBody,
      status: 'preview',
      href: origin + sitePaths.ios + '#live',
      linkLabel: t.liveLink,
    },
    {
      key: 'browser-e2e',
      icon: <LockKeyhole size={18} aria-hidden="true" />,
      title: t.browserE2eTitle,
      body: t.browserE2eBody,
      status: 'preview',
      href: origin + sitePaths.remote + '#browser-e2e',
      linkLabel: t.browserE2eLink,
    },
    {
      key: 'android',
      icon: <PlatformGlyph platform="android" size={18} />,
      title: 'Android',
      body: t.androidBody,
      status: 'next',
    },
    {
      key: 'shared-tools',
      icon: <BookOpen size={18} aria-hidden="true" />,
      title: t.sharedTools,
      body: t.sharedToolsBody,
      status: 'next',
    },
    {
      key: 'cloud-sync',
      icon: <Cloud size={18} aria-hidden="true" />,
      title: t.cloudSync,
      body: t.cloudSyncBody,
      status: 'next',
    },
  ];

  const statusLabel: Record<ProgressStatus, string> = {
    shipped: t.shipped,
    preview: t.inPreview,
    next: t.comingSoon,
  };

  return (
    <section id="preview" className="home-section" aria-labelledby="preview-title">
      <div className="section-header">
        <span className="section-kicker">{t.release}</span>
        <h2 id="preview-title">{t.coming}</h2>
        <p className="section-lead">{t.progressLead}</p>
        <a className="workflow-guide" href={repo + '/releases'}>
          {t.releases} <ArrowUpRight size={15} aria-hidden="true" />
        </a>
      </div>
      <div className="preview-grid">
        {updates.map(({ key, icon, title, body, status, href, linkLabel }) => (
          <article key={key} className={`progress-card progress-card-${status}`}>
            <div className="progress-card-top">
              <span className="progress-card-icon">{icon}</span>
              <span className={`progress-status progress-status-${status}`}>{statusLabel[status]}</span>
            </div>
            <h3>{title}</h3>
            <p>{body}</p>
            {href && (
              <a className="workflow-guide" href={href}>
                {linkLabel ?? t.iosPreview} <ArrowRight size={15} aria-hidden="true" />
              </a>
            )}
          </article>
        ))}
      </div>
    </section>
  );
}

function Workflow({ origin }: { origin: string }) {
  const t = useHomeText();
  const examples = [
    [t.searchName, t.searchExample],
    [t.pipelineLabel, t.strategyExample],
    [t.handoffName, t.handoffExample],
    [t.routineName, t.routineExample],
    [t.upgradeName, t.upgradeExample],
  ];
  const steps = [
    {
      question: t.seen,
      title: t.original,
      href: sitePaths.firstRun,
      link: t.investigate,
      body: t.search,
    },
    {
      question: t.next,
      title: t.pass,
      href: sitePaths.handoff,
      link: t.handoff,
      body: t.attach,
    },
    {
      question: t.held,
      title: t.daily,
      href: sitePaths.schedule,
      link: t.schedule,
      body: t.regression,
    },
  ];

  return (
    <section id="philosophy" className="home-section" aria-labelledby="philosophy-title">
      <div className="section-header">
        <span className="section-kicker">{t.example}</span>
        <h2 id="philosophy-title">{t.double}</h2>
        <p className="section-lead">{t.follow}</p>
        <a className="workflow-guide" href={origin + sitePaths.parallel}>
          {t.parallel} <ArrowRight size={15} aria-hidden="true" />
        </a>
      </div>
      <div className="philosophy-grid">
        {steps.map(({ question, title, body, href, link }, index) => (
          <article key={title} className="philosophy-card">
            <div className="philosophy-meta">
              <span className="philosophy-num">0{index + 1}</span>
              <span className="philosophy-question">{question}</span>
            </div>
            <h3>{title}</h3>
            <p>{body}</p>
            <a className="workflow-guide" href={origin + href}>
              {link} <ArrowRight size={15} aria-hidden="true" />
            </a>
          </article>
        ))}
      </div>
      <dl className="workflow-examples">
        {examples.map(([name, example]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{example}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export function withCommands(message: string, ...commands: string[]) {
  return message.split('{cmd}').map((part, index) => (
    <React.Fragment key={index}>
      {index > 0 && <code>{commands[index - 1]}</code>}
      {part}
    </React.Fragment>
  ));
}

function FirstRun({ origin }: { origin: string }) {
  const t = useHomeText();
  const steps = [
    { title: t.unlockTitle, body: withCommands(t.unlockBody, startCommand, '~/.rodeo-core/auth.token') },
    { title: t.taskTitle, body: t.taskBody },
    { title: t.keepTitle, body: t.keepBody },
  ];
  const facts = [
    { title: t.trustLocal, body: t.trustLocalBody },
    { title: t.trustAgents, body: t.trustAgentsBody },
    { title: t.trustFree, body: t.trustFreeBody },
  ];

  return (
    <section id="first-run" className="home-section" aria-labelledby="first-run-title">
      <div className="section-header">
        <span className="section-kicker">{t.firstKicker}</span>
        <h2 id="first-run-title">{t.firstTitle}</h2>
        <a className="workflow-guide" href={origin + sitePaths.firstRun}>
          {t.readDocs} <ArrowRight size={15} aria-hidden="true" />
        </a>
      </div>
      <ol className="philosophy-grid first-run-steps">
        {steps.map(({ title, body }, index) => (
          <li key={title} className="philosophy-card">
            <span className="philosophy-num">0{index + 1}</span>
            <h3>{title}</h3>
            <p>{body}</p>
          </li>
        ))}
      </ol>
      <dl className="trust-facts">
        {facts.map(({ title, body }) => (
          <div key={title}>
            <dt>{title}</dt>
            <dd>{body}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function RemoteAccess({ origin }: { origin: string }) {
  const t = useHomeText();
  const routes = [
    {
      icon: Smartphone,
      title: t.mobile,
      body: t.remoteSecure,
      href: origin + sitePaths.remote,
      link: t.painLaptopLink,
    },
    {
      icon: LockKeyhole,
      title: t.browserE2eTitle,
      body: t.browserE2eShort,
      href: origin + sitePaths.remote + '#browser-e2e',
      link: t.browserE2eLink,
    },
  ];
  return (
    <section id="horizon" className="home-section horizon-panel" aria-labelledby="horizon-title">
      <div className="demo-chapter">
        <div className="section-header">
          <span className="section-kicker">
            <Radio size={14} aria-hidden="true" /> {t.remote}
          </span>
          <h2 id="horizon-title">{t.remoteTitle}</h2>
          <p className="section-lead">{t.remoteLead}</p>
          <div className="remote-routes">
            {routes.map(({ icon: Icon, title, body, href, link }) => (
              <a key={href} className="remote-route" href={href}>
                <Icon size={18} aria-hidden="true" />
                <span>
                  <span className="remote-route-head">
                    <strong>{title}</strong>
                    <span className="progress-status progress-status-preview">{t.inPreview}</span>
                  </span>
                  <span className="remote-route-body">{body}</span>
                  <span className="remote-route-link">{link} <ArrowRight size={14} aria-hidden="true" /></span>
                </span>
              </a>
            ))}
          </div>
          <div className="horizon-actions">
            <a className="closing-primary" href="https://rdo.run/dashboard">
              {t.devices} <ArrowUpRight size={15} aria-hidden="true" />
            </a>
            <a className="closing-secondary" href={origin + sitePaths.ios + '#live'}>
              <AudioLines size={15} aria-hidden="true" /> {t.liveLink}
            </a>
          </div>
        </div>
        <Demo id="review" label={t.reviewLabel} description={t.reviewCaption} />
      </div>
      <details className="remote-guide">
        <summary>{t.anywhere} <ChevronDown size={16} aria-hidden="true" /></summary>
        <ol className="remote-steps">
          <li>
            <LogIn size={17} aria-hidden="true" />
            <div>
              <code>rodeo login</code>
              <p>{withCommands(t.login, 'rodeo login --provider google')}</p>
            </div>
          </li>
          <li>
            <Laptop size={17} aria-hidden="true" />
            <div>
              <code>rodeo connect</code>
              <p>{withCommands(t.connect, 'rodeo status')}</p>
            </div>
          </li>
          <li>
            <Smartphone size={17} aria-hidden="true" />
            <div>
              <code>rodeo pair</code>
              <p>{t.pairStep}</p>
            </div>
          </li>
          <li>
            <Globe size={17} aria-hidden="true" />
            <div>
              <strong>{t.deviceStep}</strong>
              <p>{t.open}</p>
            </div>
          </li>
        </ol>
        <p className="remote-note">{withCommands(t.warning, 'rodeo disconnect')}</p>
      </details>
    </section>
  );
}

function SectionLinks() {
  const t = useHomeText();
  return (
    <>
      <a href="#orchestration">{t.features}</a>
      <a href="#horizon">{t.remote}</a>
      <a href="#philosophy">{t.workflow}</a>
      <a href="#comparison">{t.compare}</a>
    </>
  );
}

interface HomeProps {
  appearance?: React.ReactNode;
  account?: React.ReactNode;
  publicSite?: boolean;
  language?: Language;
}

export function HomePage(props: HomeProps = {}) {
  const language = props.language ?? 'en';
  return (
    <HomeText.Provider value={homeCopy[language]}>
      <HomeContent {...props} />
    </HomeText.Provider>
  );
}

function HomeContent({ appearance, account, publicSite = false, language = 'en' }: HomeProps) {
  // The local app serves the homepage, but the other public pages live on rdo.run.
  const t = homeCopy[language];
  const origin = (publicSite ? '' : siteOrigin) + homePath(language).slice(0, -1);
  const [mounted, setMounted] = React.useState(false);

  useEffect(() => {
    setMounted(true);
    document.title = t.title;
    if (!publicSite) return bindHomeMenus();
  }, [publicSite, t]);

  return (
    <div className="home-shell landing">

      <SiteHeader
        language={language}
        origin={origin}
        brandHref={publicSite ? homePath(language) : '/'}
        overviewHref={publicSite ? homePath(language) : '/'}
        currentPath="/"
        sectionLinks={<SectionLinks />}
        appearance={
          <div id="appearance">
            {publicSite && !mounted
              ? <LanguageMenu language={language} />
              : appearance ?? <AppearanceSwitcher language={language} loadTheme={siteTheme} loadFont={siteFont} />}
          </div>
        }
        account={<div id="account">{mounted && account}</div>}
      />

      <nav className="home-subnav" aria-label={t.sections}>
        <div className="home-subnav-inner">
          <SectionLinks />
        </div>
      </nav>

      <main className="home-main">
        <section className="home-hero">
          <Landscape />
          <div className="hero-badges">
            <div className="hero-eyebrow">
              <a className="hero-source" href={repo} title={t.source}>
                <Github size={14} aria-hidden="true" /> {t.openSource}
              </a>
              <a href={releaseUrl}>v{latestVersion} <ArrowUpRight size={12} aria-hidden="true" /></a>
            </div>
            <a className="hero-e2e-badge" href={origin + sitePaths.remote}>
              <LockKeyhole size={13} aria-hidden="true" />
              <span>{t.heroE2eBadge}</span>
              <ArrowRight size={12} aria-hidden="true" />
            </a>
          </div>
          <h1>
            {t.headline}
            <br />
            <span>{t.tagline}</span>
          </h1>
          <p className="home-lead">{t.agentLead}</p>
          <ul className="lead-agents">
            {featuredAgents.map(({ provider, name }) => (
              <li key={provider}>
                <ProviderGlyph provider={provider} size={16} tinted />
                {name}
              </li>
            ))}
          </ul>
          <div id="download"><QuickStart origin={origin} showIosPreview /></div>
        </section>
        <Tour />
        <Features />
        <RemoteAccess origin={origin} />

        <div className="home-guides" id="why">
          <details>
            <summary>{t.firstKicker} <ChevronDown size={18} /></summary>
            <FirstRun origin={origin} />
          </details>
          <details>
            <summary>{t.example} <ChevronDown size={18} /></summary>
            <Workflow origin={origin} />
          </details>
          <details>
            <summary>{t.goalGuide} <ChevronDown size={18} /></summary>
            <GoalApproaches guideHref={origin + sitePaths.goal} />
          </details>
          <details>
            <summary>{t.pillarKicker} <ChevronDown size={18} /></summary>
            <Pains origin={origin} />
            <a className="workflow-guide" href={origin + sitePaths.about}>
              {t.readThesis} <ArrowRight size={15} aria-hidden="true" />
            </a>
          </details>
          <details>
            <summary>{t.matrix} <ChevronDown size={18} /></summary>
            <ComparisonMatrix />
          </details>
          <details>
            <summary>{t.release} <ChevronDown size={18} /></summary>
            <ReleasePreview origin={origin} />
          </details>
        </div>

        <section className="home-closing" aria-label={t.start}>
          <span aria-hidden="true" className="rodeo-mark" />
          <h2>{t.repo}</h2>
          <p>{t.hint}</p>
          <QuickStart origin={origin} />
        </section>
      </main>

      <SiteFooter origin={origin} comparison="#comparison" />
    </div>
  );
}

export function SiteFooter({ origin = '', comparison = '/#comparison' }: { origin?: string; comparison?: string }) {
  const t = useHomeText();
  return (
    <>
      <FooterRange hasHero={comparison === '#comparison'} />
      <footer className="home-footer">
        <div className="footer-brand">
          <span aria-hidden="true" className="rodeo-mark" />
          <span>{t.footer}</span>
        </div>
        <nav className="home-links" aria-label={t.resources}>
          <a href={comparison}>{t.matrix}</a>
          {comparison === '#comparison' && <a href="#preview">{t.release}</a>}
          <a href={origin + sitePaths.downloads}>{t.downloadsNav}</a>
          <a href={origin + sitePaths.changelog}>{t.changelog}</a>
          <a href={origin + sitePaths.remote}>{t.remote}</a>
          <a href={origin + sitePaths.ios}>iOS</a>
          <a href={origin + sitePaths.docs}>{t.docs}</a>
          <a href={origin + sitePaths.cli}>{t.cli}</a>
          <a href={repo + '/releases'}>Releases</a>
          <a href={repo + '/issues'}>{t.issues}</a>
        </nav>
        <nav className="home-links" aria-label={t.information}>
          <a href={origin + sitePaths.about}>{t.about}</a>
          <a href={origin + sitePaths.terms}>{t.terms}</a>
          <a href={origin + sitePaths.privacy}>{t.privacy}</a>
        </nav>
      </footer>
    </>
  );
}
