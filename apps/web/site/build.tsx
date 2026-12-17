import React from 'react';
import { renderToString } from 'react-dom/server';
import { copyFile, cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { build } from 'esbuild';
import { HomePage, homeTitle } from '../src/components/HomePage';
import { PRODUCT_STAGES } from '../src/components/HomeTour';

const defaultFont = 'geist';
const defaultTheme = 'obsidian';

const root = import.meta.dirname;
const out = resolve(root, '../../../dist/site');
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

// Give the CSS and scripts new URLs when they change so old styles can't hide the controls.
const { metafile } = await build({
  entryPoints: ['init.ts', 'appearance.tsx', 'site.css', 'callback.tsx', 'dashboard.tsx'].map((file) => join(root, file)),
  entryNames: '[name]-[hash]',
  outdir: out,
  metafile: true,
  bundle: true,
  minify: true,
  external: ['/fonts/*', '/rodeo.svg', '/ridgeline.svg'],
  platform: 'browser',
  jsx: 'automatic',
  target: 'es2022',
  define: { 'process.env.NODE_ENV': '"production"' },
});
const assets = Object.fromEntries(
  Object.entries(metafile.outputs)
    .filter(([, info]) => info.entryPoint)
    .map(([file, info]) => [basename(info.entryPoint!), '/' + basename(file)])
);

function Page({ missing = false }) {
  const title = missing ? 'Page not found · Rodeo' : homeTitle;
  const description =
    'Run Claude Code, Codex and Antigravity on macOS or Linux. Build pipelines, compare fixes blind, track goals and open your workspace in a browser.';
  return (
    <html lang="en" data-theme={defaultTheme} data-font={defaultFont}>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{title}</title>
        <meta name="description" content={description} />
        <meta property="og:title" content={title} />
        <meta property="og:description" content={description} />
        {!missing && <link rel="canonical" href="https://rdo.run/" />}
        <link rel="icon" type="image/svg+xml" href="/rodeo.svg" />
        <script src={assets['init.ts']} />
        <link rel="stylesheet" href={assets['site.css']} />
      </head>
      <body>
        {missing ? (
          <main className="home-shell">
            <div className="home-backdrop" aria-hidden="true" />
            <div className="home-main">
              <section className="home-hero">
                <h1>Page not found</h1>
                <p className="home-hint">
                  <a href="/">Back to Rodeo</a>
                </p>
              </section>
            </div>
          </main>
        ) : (
          <>
            <div id="homepage">
              <HomePage />
            </div>
            <script defer src={assets['appearance.tsx']} />
          </>
        )}
      </body>
    </html>
  );
}

// Sign-in pages render in the browser and load no analytics, so OAuth codes never reach a tag.
function AppPage({ title, script }: { title: string; script: string }) {
  return (
    <html lang="en" data-theme={defaultTheme} data-font={defaultFont}>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="robots" content="noindex" />
        <title>{title}</title>
        <link rel="icon" type="image/svg+xml" href="/rodeo.svg" />
        <script src={assets['init.ts']} />
        <link rel="stylesheet" href={assets['site.css']} />
      </head>
      <body>
        <div id="root"></div>
        <script defer src={assets[script]} />
      </body>
    </html>
  );
}

const demoImages = PRODUCT_STAGES.flatMap(({ id }) => [`${id}-dark.webp`, `${id}-light.webp`]);
await mkdir(join(out, 'demos'), { recursive: true });
for (const file of demoImages) {
  await copyFile(join(root, '../public/demos', file), join(out, 'demos', file));
}
await cp(join(root, '../public/fonts'), join(out, 'fonts'), { recursive: true });
await copyFile(join(root, '../public/rodeo.svg'), join(out, 'rodeo.svg'));
await copyFile(join(root, '../src/ridgeline.svg'), join(out, 'ridgeline.svg'));
await writeFile(join(out, 'index.html'), '<!doctype html>' + renderToString(<Page />));
await writeFile(join(out, '404.html'), '<!doctype html>' + renderToString(<Page missing />));
for (const [path, title, script] of [
  ['auth/callback', 'Signing in · Rodeo', 'callback.tsx'],
  ['dashboard', 'Dashboard · Rodeo', 'dashboard.tsx'],
]) {
  await mkdir(join(out, path), { recursive: true });
  await writeFile(join(out, path, 'index.html'), '<!doctype html>' + renderToString(<AppPage title={title} script={script} />));
}
