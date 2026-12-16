import { Features } from './Features';
import React from 'react';
import { Tour } from './Tour';
import { renderToStaticMarkup } from 'react-dom/server';
import { copyFile, cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { build } from 'esbuild';
import { HomePage } from '../src/components/HomePage';
import { defaultFont, defaultTheme } from '../src/theme';

const root = import.meta.dirname;
const out = resolve(root, '../../../dist/site');
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

// Give the CSS and scripts new URLs when they change so old styles can't hide the controls.
const { metafile } = await build({
  entryPoints: ['init.ts', 'appearance.tsx', 'site.css'].map(file => join(root, file)),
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
const assets = Object.fromEntries(Object.entries(metafile.outputs)
  .filter(([, info]) => info.entryPoint)
  .map(([file, info]) => [basename(info.entryPoint!), '/' + basename(file)]));

function Page({ missing = false }) {
  const title = missing ? 'Page not found · Rodeo' : 'Rodeo — A local workspace for coding agents';
  const description = 'Run Claude Code, Codex, and Antigravity from a local dashboard. Search sessions, share context between agents, generate pipelines, and schedule recurring tasks.';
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
        <script async src="https://www.googletagmanager.com/gtm.js?id=GTM-TXQ3KMBC" />
        <link rel="stylesheet" href={assets['site.css']} />
      </head>
      <body>
        {missing ? (
          <main className="home-shell">
            <div className="home-hero">
              <h1>Page not found</h1>
              <p className="home-hint"><a href="/">Back to Rodeo</a></p>
            </div>
          </main>
        ) : (
          <>
            <HomePage mode="public"><Tour /><Features /></HomePage>
            <script defer src={assets['appearance.tsx']} />
          </>
        )}
      </body>
    </html>
  );
}

await cp(join(root, 'demos'), join(out, 'demos'), { recursive: true });
await cp(join(root, '../public/fonts'), join(out, 'fonts'), { recursive: true });
await copyFile(join(root, '../public/rodeo.svg'), join(out, 'rodeo.svg'));
await copyFile(join(root, '../src/ridgeline.svg'), join(out, 'ridgeline.svg'));
await copyFile(join(root, '_headers'), join(out, '_headers'));
await writeFile(join(out, 'index.html'), '<!doctype html>' + renderToStaticMarkup(<Page />));
await writeFile(join(out, '404.html'), '<!doctype html>' + renderToStaticMarkup(<Page missing />));
