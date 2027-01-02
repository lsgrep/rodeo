// React removes the placeholder when the app takes over. A slow request can
// still complete, so only retry when the browser reports a failed resource.
(() => {
  const key = 'rodeo:remote-start-retry';
  let failed = false;
  function onError(event) {
    if ((event.target instanceof HTMLScriptElement && event.target.type === 'module') ||
        (event.target instanceof HTMLLinkElement && event.target.rel === 'stylesheet')) failed = true;
  }
  window.addEventListener('error', onError, true);
  const timer = setInterval(() => {
    if (!document.body) return;
    const start = document.getElementById('remote-start');
    if (start && !failed) {
      if (performance.now() > 8000) {
        const scripts = [...document.querySelectorAll('script[type=module][src]')];
        const done = scripts.filter(script => performance.getEntriesByName(script.src).length).length;
        const status = start.querySelector('[role=status]');
        const message = done < scripts.length
          ? `Downloading workspace… ${done} of ${scripts.length} scripts loaded`
          : 'Starting workspace…';
        if (status.textContent !== message) status.textContent = message;
      }
      return;
    }
    clearInterval(timer);
    window.removeEventListener('error', onError, true);
    if (!start) {
      try { sessionStorage.removeItem(key); } catch {}
      return;
    }
    start.querySelector('[role=status]').textContent = 'Could not load the workspace.';
    try {
      if (sessionStorage.getItem(key)) return;
      sessionStorage.setItem(key, '1');
      location.reload();
    } catch {
      // With storage blocked, leave the manual reload link available.
    }
  }, 250);
})();
