export interface FileLink {
  path: string;
  line?: number;
  endLine?: number;
  heading?: string;
}

// Preserve the path as written (including "..") for the server's workspace checks.
// Only decode after separating the fragment so encoded # and ? can belong to a filename.
export function fileLink(href: string, currentFile?: string): FileLink | undefined {
  if (!href || href.startsWith('//') || href.startsWith('?')) return;
  const [location, fragment] = href.split('#', 2);
  let path = location.split('?', 1)[0];
  if (path === '/' || /^\/(arena|dashboard)(\/|$)/.test(path)) return;
  if (/^file:/i.test(path)) {
    path = path.replace(/^file:(?:\/\/(?:localhost)?)?/i, '');
    if (!path.startsWith('/') || path.startsWith('//')) return;
  } else if (/^[a-z][\w+.-]*:/i.test(path) && !/^[^:]+\.\w+:\d+(?::\d+)?$/.test(path)) {
    return;
  }
  try {
    path = decodeURIComponent(path);
    if (/[\x00-\x1f]/.test(path)) return;
    const suffix = /:(\d+)(?::\d+)?$/.exec(path);
    if (suffix) path = path.slice(0, suffix.index);
    if (!path) {
      if (!currentFile || !fragment) return;
      path = currentFile;
    } else if (currentFile && !path.startsWith('/') && !path.startsWith('~/')) {
      path = currentFile.slice(0, currentFile.lastIndexOf('/') + 1) + path;
    }
    const anchor = decodeURIComponent(fragment || '');
    const range = /^L(\d+)(?:C\d+)?(?:-L?(\d+)(?:C\d+)?)?$/i.exec(anchor);
    const line = Number(range?.[1] ?? suffix?.[1]);
    if (line > 0) {
      const end = Number(range?.[2]);
      return end > line ? { path, line, endLine: end } : { path, line };
    }
    return anchor ? { path, heading: anchor } : { path };
  } catch {
    return;
  }
}
