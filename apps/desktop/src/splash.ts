function escapeHtml(input: string): string {
  return input.replace(/[&<>"']/g, (ch) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!,
  );
}

const RODEO_MARK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32" fill="currentColor" aria-hidden="true">
  <path d="M1 18C3.5 9 12 2 21 2C27 2 30 5 30 10C30 15 26 19 19 20
           C21 23 25 27 30 30C22 30 14 25 9 16C19 16 24 13 24 10
           C24 8 22.5 7 20 7C14 7 7 12 1 18Z
           M1 30L7.6 18.6Q9 21 11.3 23.7Q7 29 1 30Z"/>
</svg>`;

export function renderSplashHtml(opts: {
  title?: string;
  message: string;
  isError?: boolean;
  logTail?: string;
  backgroundColor?: string;
}): string {
  const title = escapeHtml(opts.title || 'Rodeo');
  const message = escapeHtml(opts.message);
  const bg = opts.backgroundColor || '#141413';
  const isError = Boolean(opts.isError);
  const logBlock =
    isError && opts.logTail?.trim()
      ? `<pre class="log-tail">${escapeHtml(opts.logTail.trim())}</pre>`
      : '';

  const actionsBlock = isError
    ? `<div class="actions">
        <button class="btn primary" id="retry-btn">Retry</button>
        <button class="btn" id="logs-btn">Open Logs</button>
        <button class="btn" id="folder-btn">Open Data Folder</button>
      </div>
      <script>
        document.getElementById('retry-btn')?.addEventListener('click', () => {
          window.rodeoDesktop?.retryStartup?.();
        });
        document.getElementById('logs-btn')?.addEventListener('click', () => {
          window.rodeoDesktop?.openLogs?.();
        });
        document.getElementById('folder-btn')?.addEventListener('click', () => {
          window.rodeoDesktop?.openDataFolder?.();
        });
      </script>`
    : `<div class="pulse" aria-hidden="true"><span></span><span></span><span></span></div>`;

  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    height: 100vh;
    background: ${bg};
    color: #e6e8eb;
    font: 13.5px/1.5 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", sans-serif;
    user-select: none;
    overflow: hidden;
  }
  .dragbar {
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    height: 42px;
    -webkit-app-region: drag;
  }
  main {
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 32px;
  }
  .card {
    width: 100%;
    max-width: ${isError ? '560px' : '380px'};
    text-align: center;
    padding: 28px 26px;
    border-radius: 14px;
    background: rgba(255, 255, 255, 0.03);
    border: 1px solid rgba(255, 255, 255, 0.08);
  }
  .mark {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 48px;
    height: 48px;
    border-radius: 12px;
    background: rgba(255, 183, 131, 0.12);
    color: ${isError ? '#f87171' : '#ffb783'};
    margin-bottom: 14px;
  }
  .title {
    font-weight: 650;
    font-size: 17px;
    letter-spacing: -0.025em;
    margin-bottom: 6px;
  }
  .msg {
    color: ${isError ? '#fca5a5' : '#9ca3af'};
    word-break: break-word;
    margin-bottom: 18px;
  }
  .pulse {
    display: inline-flex;
    gap: 6px;
    align-items: center;
    justify-content: center;
    height: 12px;
  }
  .pulse span {
    width: 6px;
    height: 6px;
    border-radius: 999px;
    background: #ffb783;
    opacity: 0.35;
    animation: pulse 1.2s ease-in-out infinite;
  }
  .pulse span:nth-child(2) { animation-delay: 0.2s; }
  .pulse span:nth-child(3) { animation-delay: 0.4s; }
  @keyframes pulse {
    0%, 100% { opacity: 0.25; transform: scale(0.85); }
    50% { opacity: 1; transform: scale(1.1); }
  }
  @media (prefers-reduced-motion: reduce) { .pulse span { animation: none; opacity: 1; } }
  .log-tail {
    text-align: left;
    max-height: 180px;
    overflow: auto;
    margin: 0 0 18px;
    padding: 10px 12px;
    border-radius: 8px;
    background: rgba(0, 0, 0, 0.35);
    border: 1px solid rgba(255, 255, 255, 0.08);
    color: #cbd5e1;
    font: 11.5px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace;
    white-space: pre-wrap;
    word-break: break-all;
    user-select: text;
  }
  .actions {
    display: flex;
    gap: 8px;
    justify-content: center;
    flex-wrap: wrap;
  }
  .btn {
    -webkit-app-region: no-drag;
    appearance: none;
    height: 32px;
    padding: 0 14px;
    border-radius: 8px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    background: rgba(255, 255, 255, 0.06);
    color: #e6e8eb;
    font: 500 13px/1 -apple-system, BlinkMacSystemFont, sans-serif;
    cursor: pointer;
  }
  .btn:hover { background: rgba(255, 255, 255, 0.11); }
  .btn.primary {
    background: #ffb783;
    border-color: #ffb783;
    color: #14110f;
    font-weight: 600;
  }
  .btn.primary:hover { filter: brightness(1.06); }
</style>
</head>
<body>
  <div class="dragbar"></div>
  <main>
    <div class="card">
      <div class="mark">${RODEO_MARK_SVG}</div>
      <div class="title">${title}</div>
      <div class="msg">${message}</div>
      ${logBlock}
      ${actionsBlock}
    </div>
  </main>
</body>
</html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}
