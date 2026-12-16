import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { copyFile, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { Copy, Download, Github, Terminal } from 'lucide-react';
import { HomeLayout } from '../src/components/HomeLayout';
import { RodeoIcon } from '../src/components/Icons';

const repo = 'https://github.com/lsgrep/rodeo';
const guide = repo + '/blob/main/docs/usage.md';
const command = 'npx rdo.run start';

function QuickStart() {
  return (
    <section className="home-workspace install" aria-labelledby="install-title">
      <div className="install-head">
        <h2 id="install-title"><Terminal size={18} /> Run locally</h2>
        <button id="copy" hidden type="button" aria-label="Copy start command">
          <Copy size={14} />
          <span role="status">Copy</span>
        </button>
      </div>
      <pre><code id="commands">{command}</code></pre>
      <p>Run this in your project folder with Node.js 24 or newer on macOS or Linux.
        Open <code>http://127.0.0.1:4310/arena</code> after startup.</p>
      <p>Use Git and a signed-in agent CLI. Interactive terminals also require Python 3.</p>
    </section>
  );
}

function Website() {
  return (
    <HomeLayout
      headerActions={
        <>
          <div id="appearance" />
          <a className="home-btn home-btn-secondary site-github" href={repo} aria-label="GitHub">
            <Github size={16} /><span>GitHub</span>
          </a>
        </>
      }
      actions={
        <>
          <a className="home-btn home-btn-primary home-btn-lg" href={repo + '#quick-start'}>
            Setup guide <RodeoIcon name="arrowRight" size={16} />
          </a>
          <a className="home-btn home-btn-secondary home-btn-lg" href={repo + '/archive/refs/heads/main.zip'}>
            <Download size={15} /> Source ZIP
          </a>
        </>
      }
      panel={<QuickStart />}
      overview={<a className="home-inline-link" href={guide + '#sign-in-and-agent-defaults'}>Overview</a>}
      footerLinks={
        <>
          <a href={repo}>GitHub</a>
          <a href="https://www.npmjs.com/package/rdo.run">npm</a>
          <a href={guide}>User guide</a>
          <a href={repo + '/blob/main/docs/architecture.md'}>Architecture</a>
          <a href={repo + '/issues'}>Issues</a>
        </>
      }
    />
  );
}

function Page({ missing = false }) {
  const title = missing ? 'Page not found · Rodeo' : 'Rodeo — A local workspace for coding agents';
  const description = 'Run Claude Code, Codex, and Antigravity from a local dashboard. Compare changes in Git worktrees, review diffs, and schedule recurring tasks.';
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{title}</title>
        <meta name="description" content={description} />
        <meta property="og:title" content={title} />
        <meta property="og:description" content={description} />
        {!missing && <link rel="canonical" href="https://rdo.run/" />}
        <link rel="icon" type="image/svg+xml" href="/rodeo.svg" />
        <script src="/init.js" />
        <link rel="stylesheet" href="/site.css" />
      </head>
      <body>
        {missing ? (
          <main className="home-container home-hero">
            <h1 className="home-title">Page not found</h1>
            <a className="home-btn home-btn-primary" href="/">Back to Rodeo</a>
          </main>
        ) : (
          <>
            <Website />
            <script defer src="/appearance.js" />
            <script defer src="/copy.js" />
          </>
        )}
      </body>
    </html>
  );
}

// Only the appearance controls need React in the browser. Keep the local app out of this build.
const root = import.meta.dirname;
const out = resolve(root, '../../../dist/site');
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await build({
  entryPoints: [join(root, 'init.ts'), join(root, 'appearance.tsx')],
  outdir: out,
  bundle: true,
  minify: true,
  platform: 'browser',
  jsx: 'automatic',
  target: 'es2022',
  define: { 'process.env.NODE_ENV': '"production"' },
});
await cp(join(root, '../public/fonts'), join(out, 'fonts'), { recursive: true });
const css = await Promise.all(['../src/themes.css', '../src/fonts.css', '../src/home.css', 'site.css'].map(
  file => readFile(join(root, file), 'utf8')
));
await writeFile(join(out, 'site.css'), css.join('\n'));
for (const [source, target] of [
  ['../public/rodeo.svg', 'rodeo.svg'],
  ['../src/ridgeline.svg', 'ridgeline.svg'],
  ['copy.js', 'copy.js'],
  ['_headers', '_headers'],
]) {
  await copyFile(join(root, source), join(out, target));
}
await writeFile(join(out, 'index.html'), '<!doctype html>' + renderToStaticMarkup(<Page />));
await writeFile(join(out, '404.html'), '<!doctype html>' + renderToStaticMarkup(<Page missing />));
