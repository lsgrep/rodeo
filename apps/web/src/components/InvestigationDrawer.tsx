import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

const widthKey = 'rodeo.investigation.drawerWidth';

function savedWidth() {
  try {
    const width = Number(localStorage.getItem(widthKey));
    return Number.isFinite(width) && width > 0 ? width : undefined;
  } catch {
    return undefined;
  }
}

// Keep resize updates local so dragging the divider doesn't rerender the investigation.
export function InvestigationDrawer({ label, children }: { label: string; children: ReactNode }) {
  const [width, setWidth] = useState(savedWidth);
  const origin = useRef(0);
  const divider = useRef<HTMLDivElement>(null);
  // The CSS bounds also respond to window size, independently of the saved width.
  useLayoutEffect(() => {
    const handle = divider.current!;
    const drawer = handle.parentElement!;
    const update = () => {
      handle.setAttribute('aria-valuenow', String(drawer.offsetWidth));
      handle.setAttribute('aria-valuemax', String(Math.round(parseFloat(getComputedStyle(drawer).maxWidth))));
    };
    const observer = new ResizeObserver(update);
    observer.observe(drawer);
    observer.observe(drawer.parentElement!);
    return () => observer.disconnect();
  }, []);
  function resize(handle: HTMLElement, pixels?: number, save = false) {
    const drawer = handle.parentElement!;
    const style = getComputedStyle(drawer);
    const min = parseFloat(style.minWidth);
    const max = parseFloat(style.maxWidth);
    const value = pixels === undefined ? undefined : Math.round(Math.max(min, Math.min(max, pixels)));
    setWidth(value);
    if (save) {
      try {
        if (value === undefined) localStorage.removeItem(widthKey);
        else localStorage.setItem(widthKey, String(value));
      } catch {
        // Resizing still works with browser storage disabled.
      }
    }
  }
  return (
    <aside className="iv-inspector" aria-label={label} style={{ width }}>
      <div
        className="iv-divider"
        role="separator"
        aria-label="Resize investigation panel"
        aria-orientation="vertical"
        aria-valuemin={400}
        ref={divider}
        tabIndex={0}
        title="Drag to resize · Double-click to reset"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          origin.current = e.clientX + e.currentTarget.parentElement!.offsetWidth;
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId))
            resize(e.currentTarget, origin.current - e.clientX);
        }}
        onPointerUp={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId))
            resize(e.currentTarget, origin.current - e.clientX, true);
        }}
        onDoubleClick={(e) => resize(e.currentTarget, undefined, true)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') resize(e.currentTarget, undefined, true);
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          e.preventDefault();
          const delta = e.key === 'ArrowLeft' ? 40 : -40;
          resize(e.currentTarget, e.currentTarget.parentElement!.offsetWidth + delta, true);
        }}
      />
      {children}
    </aside>
  );
}
