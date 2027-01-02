import { useEffect, useRef } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import '../terminal.css';
import type { AutonomyMode, ProviderId } from '@rodeo/protocol';
import { wsHub } from '../api';

const fontSize = 14;
const fallback = '"SF Mono", Menlo, Monaco, Consolas, monospace';
const terminalFonts = '"JetBrains Mono NL", "Rodeo Symbols", ' + fallback;

interface PtyTerminalProps {
  ptyKey: string;
  provider: ProviderId | 'zsh';
  cwd: string;
  nativeSessionId?: string;
  autonomyMode?: AutonomyMode;
  forceInteractive?: boolean;
  minHeight?: number;
  initialCommand?: string;
  onInitialCommandSent?: () => void;
}

export function PtyTerminal({
  ptyKey,
  provider,
  cwd,
  nativeSessionId,
  autonomyMode = 'autonomous',
  forceInteractive = false,
  minHeight = 420,
  initialCommand,
  onInitialCommandSent,
}: PtyTerminalProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const terminalTheme = () => {
      const style = getComputedStyle(el);
      const color = (token: string) => style.getPropertyValue(token).trim();
      return {
        background: color('--bg-input'),
        foreground: color('--text-primary'),
        cursor: color('--accent-bright'),
        selectionBackground: color('--accent') + '50',
      };
    };
    const term = new Terminal({
      cursorBlink: true,
      fontSize,
      fontFamily: document.fonts ? fallback : terminalFonts,
      lineHeight: 1.16,
      theme: terminalTheme(),
      minimumContrastRatio: 4.5,
      allowProposedApi: true,
    });

    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(el);

    // Repaint an attached terminal without reconnecting its PTY on every preview.
    const palette = new MutationObserver(() => {
      term.options.theme = terminalTheme();
    });
    palette.observe(document.documentElement, { attributeFilter: ['data-theme'] });

    const fit = () => {
      if (el.clientWidth && el.clientHeight) fitAddon.fit();
    };
    fit();

    const detach = wsHub.attachTerminal({
      type: 'pty.attach',
      ptyKey,
      provider,
      cwd,
      nativeSessionId,
      autonomyMode,
      forceInteractive,
      cols: term.cols || 110,
      rows: term.rows || 28,
    });

    const dataDisposable = term.onData((data) => {
      wsHub.send({ type: 'pty.input', ptyKey, data });
    });

    let disposed = false;
    let symbolsRequested = false;
    const ensureSymbolFont = (text: string) => {
      if (symbolsRequested || !document.fonts || !/[\uE000-\uF8FF]/.test(text)) return;
      symbolsRequested = true;
      void document.fonts.load(`${fontSize}px "Rodeo Symbols"`, '\uF07C').then(() => {
        if (disposed) return;
        term.options.fontFamily = terminalFonts;
        fit();
        term.refresh(0, term.rows - 1);
      }, () => {});
    };

    const unsub = wsHub.subscribe((msg) => {
      if (msg.type === 'pty.output' && msg.ptyKey === ptyKey) {
        ensureSymbolFont(msg.data);
        term.write(msg.data);
      } else if (msg.type === 'pty.exit' && msg.ptyKey === ptyKey) {
        term.writeln(`\r\n\x1b[33m[Rodeo PTY exited with code ${msg.exitCode}]\x1b[0m`);
      }
    });

    const resize = term.onResize(({ cols, rows }) => {
      wsHub.send({ type: 'pty.resize', ptyKey, cols, rows });
    });
    const ro = new ResizeObserver(fit);
    ro.observe(el);

    // Attach immediately. Load JetBrains Mono up front; defer 902 KB NerdSymbols until PUA glyphs appear.
    if (document.fonts) {
      void Promise.allSettled([
        document.fonts.load(`400 ${fontSize}px "JetBrains Mono NL"`),
        document.fonts.load(`700 ${fontSize}px "JetBrains Mono NL"`),
      ]).then(() => {
        if (disposed) return;
        term.options.fontFamily = terminalFonts;
        fit();
        term.refresh(0, term.rows - 1);
      });
    }

    return () => {
      disposed = true;
      resize.dispose();
      palette.disconnect();
      ro.disconnect();
      detach();
      unsub();
      dataDisposable.dispose();
      term.dispose();
    };
  }, [ptyKey, provider, cwd, nativeSessionId, autonomyMode, forceInteractive]);

  useEffect(() => {
    if (!initialCommand) return;
    const t = window.setTimeout(() => {
      wsHub.send({
        type: 'pty.input',
        ptyKey,
        data: `${initialCommand}\n`,
      });
      onInitialCommandSent?.();
    }, 380);
    return () => window.clearTimeout(t);
  }, [initialCommand, onInitialCommandSent, ptyKey]);

  return (
    <div className="pty-frame" style={{ minHeight }}>
      <div ref={containerRef} className="pty-host" />
    </div>
  );
}
