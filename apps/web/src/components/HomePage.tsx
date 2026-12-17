import React, { useEffect } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  Copy,
  Github,
  Globe,
  Laptop,
  Radio,
  Terminal,
} from 'lucide-react';
import { ComparisonMatrix } from './HomeComparison';
import { Features, GoalApproaches } from './HomeFeatures';
import { Tour } from './HomeTour';
import { ThemeSwitcher } from './ThemeSwitcher';

export const homeTitle = 'Rodeo — Run coding agents side by side';

const repo = 'https://github.com/lsgrep/rodeo';
const startCommand = 'npx rdo.run start';

function QuickStart() {
  const [label, setLabel] = React.useState('Copy');
  const [enabled, setEnabled] = React.useState(false);

  useEffect(() => setEnabled(Boolean(navigator.clipboard?.writeText)), []);
  useEffect(() => {
    if (label === 'Copy') return;
    const timer = setTimeout(() => setLabel('Copy'), 2400);
    return () => clearTimeout(timer);
  }, [label]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(startCommand);
      setLabel('Copied');
    } catch {
      window.getSelection()?.selectAllChildren(document.getElementById('commands')!);
      setLabel('Copy manually');
    }
  }

  return (
    <div className="quickstart-block">
      <div className="home-command">
        <span className="command-prompt" aria-hidden="true">
          <Terminal size={16} />
        </span>
        <code id="commands">{startCommand}</code>
        <button id="copy" hidden={!enabled} onClick={copy} type="button" aria-label="Copy start command">
          <Copy size={14} aria-hidden="true" />
          <span role="status">{label}</span>
        </button>
      </div>
      <p className="home-hint">
        Run in your project folder with Git and Node.js 24+ · No Rodeo account needed ·{' '}
        <a href={repo + '#quick-start'}>Setup guide</a>
      </p>
    </div>
  );
}

function Workflow() {
  const steps = [
    {
      question: 'What went wrong?',
      title: 'Reproduce the double charge',
      body: 'Ask Rodeo to test two simultaneous retries. A fresh reviewer checks the evidence that both requests passed the same receipt check before either saved a payment.',
    },
    {
      question: 'Which fix should ship?',
      title: 'Compare two fixes blind',
      body: 'Have Codex and Claude Code try different fixes in separate Git worktrees. Give a third agent the anonymous patches and the same tests for duplicate charges and latency.',
    },
    {
      question: 'Did it work?',
      title: 'Check the next release',
      body: 'After you deploy, compare dated payment counts with the baseline. Rodeo keeps the result open if the only evidence is an agent’s own report.',
    },
  ];

  return (
    <section id="philosophy" className="home-section" aria-labelledby="philosophy-title">
      <div className="section-header">
        <span className="section-kicker">Example workflow</span>
        <h2 id="philosophy-title">Why did one order trigger two charges?</h2>
        <p className="section-lead">
          Follow a checkout bug from the first failed test to the next release. Each goal has its own workspace
          where you can retrace the decisions behind a change.
        </p>
      </div>
      <div className="philosophy-grid">
        {steps.map(({ question, title, body }, index) => (
          <article key={title} className="philosophy-card">
            <div className="philosophy-meta">
              <span className="philosophy-num">0{index + 1}</span>
              <span className="philosophy-question">{question}</span>
            </div>
            <h3>{title}</h3>
            <p>{body}</p>
          </article>
        ))}
      </div>
    </section>
  );
}

function RemoteAccess() {
  return (
    <section id="horizon" className="home-section horizon-panel" aria-labelledby="horizon-title">
      <div className="horizon-top">
        <div className="section-header">
          <span className="section-kicker">
            <Radio size={14} aria-hidden="true" /> Optional remote access
          </span>
          <h2 id="horizon-title">Open your workspace in a browser.</h2>
          <p className="section-lead">
            Check a run, answer an agent’s question or use the terminal from another device. Your agents keep
            running on your macOS or Linux machine, so leave it awake and online.
          </p>
          <a className="closing-primary" href="https://rdo.run/dashboard">
            Open Devices <ArrowUpRight size={15} aria-hidden="true" />
          </a>
        </div>
        <ol className="remote-steps">
          <li>
            <Github size={17} aria-hidden="true" />
            <div>
              <code>rodeo login</code>
              <p>On the computer that runs your agents, sign in with GitHub to register it with Rodeo.</p>
            </div>
          </li>
          <li>
            <Laptop size={17} aria-hidden="true" />
            <div>
              <code>rodeo connect</code>
              <p>Connect this computer to your other devices. Check the connection with <code>rodeo status</code>.</p>
            </div>
          </li>
          <li>
            <Globe size={17} aria-hidden="true" />
            <div>
              <strong>Devices → Open</strong>
              <p>
                Sign in to rdo.run with the same account. Choose an online device and turn on browser access.
                Use Pop out to work in a full tab.
              </p>
            </div>
          </li>
        </ol>
      </div>
      <p className="remote-note">
        Browser access gives you control of agents and terminals. The rdo.run gateway can read sessions as they pass
        through. Turn off browser access in Devices to end browser sessions, or run <code>rodeo disconnect</code> to
        take this computer off the Rodeo network.
      </p>
    </section>
  );
}

export function HomePage({ appearance, account }: { appearance?: React.ReactNode; account?: React.ReactNode } = {}) {
  const [mounted, setMounted] = React.useState(false);

  useEffect(() => {
    setMounted(true);
    document.title = homeTitle;
  }, []);

  return (
    <div className="home-shell">
      <div className="home-backdrop" aria-hidden="true" />

      <header className="home-header">
        <a href="/" className="home-brand">
          <span aria-hidden="true" className="rodeo-mark" />
          <span className="home-brand-word">Rodeo</span>
        </a>

        <nav className="home-nav" aria-label="Sections">
          <a href="#philosophy">Workflow</a>
          <a href="#approaches">Goals</a>
          <a href="#orchestration">Features</a>
          <a href="#horizon">Remote access</a>
          <a href="#comparison">Compare</a>
        </nav>

        <div className="home-actions">
          <div id="appearance">{mounted && (appearance ?? <ThemeSwitcher />)}</div>
          <a className="home-github" href={repo} aria-label="GitHub">
            <Github size={15} aria-hidden="true" />
            <span>GitHub</span>
          </a>
          <div id="account">{mounted && account}</div>
        </div>
      </header>

      <main className="home-main">
        <section className="home-hero">
          <div className="hero-eyebrow">
            <span className="eyebrow-dot" aria-hidden="true" />
            <span>Local-first agent workspace</span>
          </div>

          <h1>
            Multiply yourself.
            <br />
            <span>Ship faster.</span>
          </h1>

          <p className="home-lead">
            Run Claude Code, Codex and Antigravity on macOS or Linux. Start a Solo run or build a pipeline
            to compare anonymous patches and track results after release.
          </p>

          <QuickStart />

          <a className="hero-remote" href="#horizon">
            <Laptop size={15} aria-hidden="true" /> Access your workspace from anywhere
            <ArrowRight size={14} aria-hidden="true" />
          </a>
        </section>

        <Tour />
        <Workflow />
        <GoalApproaches />
        <Features />
        <RemoteAccess />
        <ComparisonMatrix />

        <section className="home-closing" aria-label="Get started">
          <div className="closing-inner">
            <div>
              <span className="section-kicker">Quick start</span>
              <h2>Start with your own repository.</h2>
              <p>Use the CLIs you already have. Your provider’s usage limits apply.</p>
            </div>
            <div className="closing-actions">
              <a className="closing-primary" href="#commands">
                <Terminal size={15} aria-hidden="true" />
                <span>{startCommand}</span>
              </a>
              <a className="closing-secondary" href={repo}>
                <span>Explore on GitHub</span>
                <ArrowUpRight size={15} aria-hidden="true" />
              </a>
            </div>
          </div>
        </section>
      </main>

      <footer className="home-footer">
        <div className="footer-brand">
          <span aria-hidden="true" className="rodeo-mark" />
          <span>Rodeo · Local-first agent workspace</span>
        </div>
        <nav className="home-links" aria-label="Resources">
          <a href="#comparison">Comparison matrix</a>
          <a href={repo + '#quick-start'}>Quick start</a>
          <a href={repo + '/blob/main/docs/usage.md'}>User guide</a>
          <a href="https://www.npmjs.com/package/rdo.run">npm</a>
          <a href={repo + '/issues'}>Issues</a>
        </nav>
      </footer>
    </div>
  );
}
