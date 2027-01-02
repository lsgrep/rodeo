import { uiText } from '../workspaceText';
import React, { useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, ArrowUpFromLine, ArrowRightLeft, Copy } from 'lucide-react';
import { agentNames, type ProviderId, type TransferPreview, type TransferResult } from '@rodeo/protocol';
import { api } from '../api';
import { localToken } from '../localAccess';
import { Segments, TickBox } from './Controls';
import { ProviderGlyph, RodeoIcon } from './Icons';
import { Button } from './ui/button';
import { Input } from './ui/input';

const agents = Object.keys(agentNames) as ProviderId[];
type Repo = TransferPreview['repos'][number];
type Mode = 'export' | 'import';

// Preserve subdirectories under the shared parent, even for repeated repository names.
export function relocate(repos: Repo[], folder: string) {
  const paths = repos.filter(r => !r.existing).map(r => r.source.split('/'));
  const parent = paths[0]?.slice(0, -1) ?? [];
  while (parent.length && paths.some(p => p.length <= parent.length || parent.some((part, i) => part !== p[i])))
    parent.pop();
  return repos.map(r => r.existing || !folder.trim() ? r.destination :
    folder.trim().replace(/\/+$/, '') + '/' + r.source.split('/').slice(parent.length).join('/'));
}

export function WorkspaceTransfer({ projectCount, onImported }: { projectCount: number; onImported: () => void }) {
  const [open, setOpen] = useState(false);
  if (!localToken()) return null;
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <ArrowRightLeft /> {uiText('Export / Import')}</Button>
      {open && <TransferDialog projectCount={projectCount} close={() => setOpen(false)} onImported={onImported} />}
    </>
  );
}

export function TransferDialog({ projectCount, close, onImported }: {
  projectCount: number; close: () => void; onImported: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState<Mode>('export');
  const [selected, setSelected] = useState(agents);
  const [history, setHistory] = useState(true);
  const [folder, setFolder] = useState('~/Downloads');
  const [file, setFile] = useState('');
  const [downloads, setDownloads] = useState<string[]>([]);
  const [preview, setPreview] = useState<TransferPreview>();
  const [root, setRoot] = useState('');
  const [paths, setPaths] = useState<string[]>([]);
  const [clone, setClone] = useState<boolean[]>([]);
  const [result, setResult] = useState<TransferResult>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  const exporting = mode === 'export';
  useEffect(() => {
    if (exporting) return;
    void api.transferDownloads().then(setDownloads).catch(() => setDownloads([]));
  }, [exporting]);
  async function submit() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (exporting) {
        setResult(await api.exportWorkspace({ folder, providers: selected, history: !!selected.length && history }));
      } else if (!preview) {
        const plan = await api.previewWorkspace(file);
        setRoot('');
        setPaths(plan.repos.map(r => r.destination));
        setClone(plan.repos.map(() => false));
        setPreview(plan);
      } else {
        const repos = preview.repos.map((r, i) => ({ source: r.source, destination: paths[i], clone: clone[i] }));
        setResult(await api.importWorkspace({ file, fingerprint: preview.fingerprint, repos }));
        onImported();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : uiText('Transfer failed.'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog ref={dialog} className="modal definition-editor transfer-dialog" aria-labelledby="transfer-title"
      onCancel={e => { e.preventDefault(); if (!busy) close(); }}>
      <form onSubmit={e => { e.preventDefault(); if (!result) void submit(); }}>
        <div className="editor-heading">
          <h3 id="transfer-title">{result ? (exporting ? 'Export saved' : 'Import complete') : uiText('Transfer workspace')}</h3>
          <Button type="button" variant="ghost" size="sm" aria-label={uiText('Close')} disabled={busy} onClick={close}>
            <RodeoIcon name="close" />
          </Button>
        </div>
        {result ? (
          <div className="transfer-summary" role="status">
            <strong>{result.projects} {uiText('projects ·')} {result.runs} {uiText('runs ·')} {result.files} {uiText('files')}{!!result.cloned && ' · ' + result.cloned + ' cloned'}</strong>
            {result.file ? <>
              <div className="transfer-file">
                <code>{result.file}</code>
                <Button type="button" size="sm" variant="outline" onClick={async () => {
                  try { await navigator.clipboard.writeText(result.file!); setCopied(true); }
                  catch { setError(uiText('Select the path to copy it.')); }
                }}><Copy />{copied ? uiText('Copied') : uiText('Copy')}</Button>
              </div>
              <p>{uiText('Move the ZIP securely to the other machine. Open System → Export / Import and choose Import.')}</p>
            </> : <p>{uiText('Sign in to the agent CLIs on this machine. Restart any open CLI to load its settings.')}</p>}
            {result.skipped.length > 0 && <details>
              <summary>{result.skipped.length} {uiText('skipped or reused')}</summary>
              {result.skipped.map((name, i) => <p key={i}>{name}</p>)}
            </details>}
          </div>
        ) : <fieldset disabled={busy}>
          {!preview && <Segments<Mode> label={uiText('Transfer direction')} value={mode}
            options={[{ value: 'export', label: uiText('Export'), icon: <ArrowUpFromLine size={14} /> },
              { value: 'import', label: uiText('Import'), icon: <ArrowDownToLine size={14} /> }]}
            onChange={value => { setMode(value); setError(''); }} />}
          {exporting ? <>
            <div>
              <strong>{projectCount} {uiText('projects')}</strong>
              <p>{uiText('Includes project names, folders, Git remotes and CI settings. Source checkouts, shipping scripts and sign-in files stay here.')}</p>
            </div>
            <div>
              <strong>{uiText('Agent preferences and instructions')}</strong>
              <div className="transfer-agents">
                {agents.map(id => <label key={id} className="editor-checkbox">
                  <TickBox label={agentNames[id]} checked={selected.includes(id)}
                    onChange={on => setSelected(on ? [...selected, id] : selected.filter(p => p !== id))} />
                  <ProviderGlyph provider={id} tinted size={15} />{agentNames[id]}
                </label>)}
              </div>
              <p>{uiText('Includes model and display preferences. Configure hooks, permissions, secrets and MCP servers separately.')}</p>
            </div>
            {!!selected.length && <div>
              <label className="editor-checkbox">
                <TickBox label={uiText('Include run history')} checked={history} onChange={setHistory} />
                {uiText('Include run history')}</label>
              <p>{uiText('Native sessions and searchable conversations can take several GB. Close active CLIs for a consistent copy.')}</p>
            </div>}
            <label>{uiText('Save ZIP in')}<Input required value={folder} onChange={e => setFolder(e.target.value)} /></label>
            <p className="transfer-note">{uiText('Keep the ZIP private. It’s unencrypted.')}{!!selected.length &&
              (history ? ' Runs and instructions may contain code or secrets.' : ' Instructions may contain code or secrets.')}</p>
          </> : !preview ? <>
            {!!downloads.length && <div className="transfer-downloads">
              <strong>{uiText('In Downloads')}</strong>
              {downloads.map(path => <Button key={path} type="button" size="sm"
                variant={path === file ? 'secondary' : 'ghost'} onClick={() => { setFile(path); setError(''); }}>
                <ArrowDownToLine />{path.split('/').pop()}
              </Button>)}
            </div>}
            <label>{uiText('Local Rodeo ZIP path')}<Input required value={file} placeholder="~/Downloads/rodeo-….zip" onChange={e => { setFile(e.target.value); setError(''); }} />
            </label>
            <p>{uiText('Use a ZIP you trust. Preview the settings and choose checkout folders before importing. Existing settings and runs are kept.')}</p>
          </> : <>
            <strong>{preview.projects.length} {uiText('projects ·')} {preview.runs} {uiText('runs ·')} {preview.historyFiles} {uiText('history files')}</strong>
            {!!preview.files.length && <details>
              <summary>{preview.files.length} {uiText('settings and instruction files')}</summary>
              {preview.files.map(f => <p key={f}>~/{f}</p>)}
            </details>}
            {preview.repos.some(r => !r.existing) && <>
              <label>{uiText('New parent folder (optional)')}<Input placeholder={uiText('Keep the same layout under this home folder')} value={root}
                  onChange={e => { setRoot(e.target.value); setPaths(relocate(preview.repos, e.target.value)); }} />
              </label>
              <p>{uiText('Edit any destination below. Existing folders are reused. Leave Clone unchecked to register a path for later setup.')}</p>
            </>}
            <div className="transfer-repos">
              {preview.repos.map((r, i) => <div key={r.source}>
                <div className="system-line">
                  <strong>{r.project}</strong>
                  {r.existing ? <small>{uiText('Already registered')}</small> : r.remote ? (
                    <label className="editor-checkbox">
                      <TickBox label={'Clone ' + r.source} checked={clone[i]}
                        onChange={on => setClone(clone.map((c, j) => j === i ? on : c))} />
                      {uiText('Clone if missing')}</label>
                  ) : <small>{uiText('No HTTPS remote')}</small>}
                </div>
                <p>{r.remote ?? r.source}</p>
                <Input aria-label={'Destination for ' + r.source} required disabled={r.existing} value={paths[i]}
                  onChange={e => setPaths(paths.map((p, j) => i === j ? e.target.value : p))} />
              </div>)}
            </div>
            <p>{uiText('Local preferences win. Existing instructions, projects and runs are skipped. Cloning uses your local Git credentials.')}</p>
          </>}
        </fieldset>}
        {error && <p role="alert">{error}</p>}
        <div className="editor-actions">
          {result ? <Button type="button" onClick={close}>{uiText('Done')}</Button> : <>
            <Button type="button" variant="ghost" disabled={busy}
              onClick={() => { if (preview) { setPreview(undefined); setError(''); } else close(); }}>
              {preview ? uiText('Back') : uiText('Cancel')}
            </Button>
            <Button type="submit" busyLabel={busy && (exporting ? 'Writing ZIP…' : preview ? 'Importing…' : 'Reading ZIP…')}>
              {exporting ? uiText('Create ZIP') : preview ? uiText('Import workspace') : uiText('Preview import')}
            </Button>
          </>}
        </div>
      </form>
    </dialog>
  );
}
