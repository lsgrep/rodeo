import { uiText } from '../workspaceText';
import React, { useEffect, useState, type FormEvent } from 'react';
import { defaultGithubQuery, defaultJiraJql, isClosedGithubIssue, type IntegrationId, type IntegrationSettings as Settings, type WorkQueue } from '@rodeo/protocol';
import { api } from '../api';
import { githubTabs } from '../workQueue';
import { formatMessageTimestamp } from '../utils/time';
import { Orbit } from './ActivityMotion';
import { Toggle } from './Controls';
import { RodeoIcon } from './Icons';
import { Button } from './ui/button';
import { Input } from './ui/input';

type Check = { busy?: boolean; ok?: string; error?: string };

type SettingsProps = {
  queue?: WorkQueue;
  refreshSnapshot: () => Promise<unknown>;
};

export function IntegrationSettings(props: SettingsProps) {
  return (
    <section className="view-container system-overview">
      <div className="page-head">
        <div>
          <h2 className="page-title">
            <RodeoIcon name="plug" size={19} /> {uiText('Integrations')}</h2>
          <p className="page-sub">
            {uiText('Turn on an integration to show it under Apps in the sidebar.')}</p>
        </div>
      </div>
      <IntegrationForms {...props} />
    </section>
  );
}

function IntegrationForms({ queue, refreshSnapshot }: SettingsProps) {
  const [settings, setSettings] = useState<Settings>();
  const [loadError, setLoadError] = useState('');
  const [checks, setChecks] = useState<Partial<Record<IntegrationId, Check>>>({});
  useEffect(() => {
    api.integrations().then(setSettings, (e: Error) => setLoadError(e.message));
  }, []);

  const setCheck = (id: IntegrationId, check: Check) => setChecks(current => ({ ...current, [id]: check }));

  async function save(id: IntegrationId, body: Record<string, unknown>) {
    setCheck(id, { busy: true });
    try {
      setSettings(await api.updateIntegration(id, body));
      await refreshSnapshot();
      setCheck(id, {});
      return true;
    } catch (error) {
      setCheck(id, { error: error instanceof Error ? error.message : String(error) });
      return false;
    }
  }

  async function test(id: IntegrationId) {
    setCheck(id, { busy: true });
    try {
      const { account } = await api.testIntegration(id);
      setCheck(id, { ok: `Signed in as ${account}` });
    } catch (error) {
      setCheck(id, { error: error instanceof Error ? error.message : String(error) });
    }
  }

  const status = (id: IntegrationId) => {
    const check = checks[id];
    const queueError = queue?.errors[id];
    if (check?.error) return <p className="integration-status error" role="alert">{check.error}</p>;
    if (check?.ok) return <p className="integration-status ok">{check.ok}</p>;
    if (settings?.[id].enabled && queueError) return <p className="integration-status error">{uiText('Last refresh failed:')} {queueError}</p>;
    if (settings?.[id].enabled && queue?.fetchedAt) {
      const count = new Set(queue.items.filter(i => i.source === id && !isClosedGithubIssue(i)).map(i => i.url)).size;
      return <p className="integration-status">{count} {uiText('open')} {count === 1 ? uiText('item') : uiText('items')} {uiText('· refreshed')} {formatMessageTimestamp(queue.fetchedAt)}</p>;
    }
    return null;
  };

  return (
    <>
      {!settings && !loadError && <p className="integration-status" role="status"><Orbit /> {uiText('Loading integrations…')}</p>}
      {loadError && <p className="integration-status error" role="alert">{loadError}</p>}
      {settings && (
        <div className="system-grid integration-grid">
          {settings.github && (
            <GithubSettings settings={settings} checks={checks} queue={queue} save={save} test={test} />
          )}

          <form
            className="card integration-card"
            onSubmit={(e: FormEvent<HTMLFormElement>) => {
              e.preventDefault();
              const host = new FormData(e.currentTarget).get('host');
              void save('gitlab', { host }).then(saved => { if (saved) return test('gitlab'); });
            }}
          >
            <div className="integration-head">
              <div>
                <b>GitLab</b>
                <small>{uiText('Merge requests assigned to you or waiting for your review, through the glab CLI')}</small>
              </div>
              <Toggle
                label={uiText('Show GitLab merge requests')}
                checked={settings.gitlab.enabled}
                disabled={checks.gitlab?.busy}
                onChange={enabled => void save('gitlab', { enabled })}
              />
            </div>
            <label>
              {uiText('GitLab host')}<Input name="host" defaultValue={settings.gitlab.host} placeholder="gitlab.example.com" />
            </label>
            <small className="integration-hint">{uiText('Sign in once in a terminal with')} <code>glab auth login --hostname &lt;host&gt;</code>.</small>
            <div className="integration-actions">
              <Button type="submit" variant="outline" size="sm" busyLabel={checks.gitlab?.busy && 'Checking…'}>
                {uiText('Save and test')}</Button>
            </div>
            {status('gitlab')}
          </form>

          <form
            className="card integration-card integration-jira"
            onSubmit={(e: FormEvent<HTMLFormElement>) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              const token = String(form.get('token') || '');
              void save('jira', {
                site: form.get('site'),
                email: form.get('email'),
                jql: form.get('jql'),
                ...(token ? { token } : {}),
              }).then(saved => {
                if (!saved) return;
                (e.target as HTMLFormElement).querySelector<HTMLInputElement>('input[name=token]')!.value = '';
                return test('jira');
              });
            }}
          >
            <div className="integration-head">
              <div>
                <b>Jira</b>
                <small>{uiText('Issues that match your filter, through the Jira Cloud API')}</small>
              </div>
              <Toggle
                label={uiText('Show Jira issues')}
                checked={settings.jira.enabled}
                disabled={checks.jira?.busy}
                onChange={enabled => void save('jira', { enabled })}
              />
            </div>
            <label>
              {uiText('Jira site')}<Input name="site" defaultValue={settings.jira.site} placeholder="your-company.atlassian.net" />
            </label>
            <label>
              {uiText('Account email')}<Input name="email" type="email" defaultValue={settings.jira.email} autoComplete="off" />
            </label>
            <label>
              {uiText('API token')}<Input
                name="token"
                type="password"
                autoComplete="new-password"
                placeholder={settings.jira.tokenSet ? uiText('Saved · enter a new token to replace it') : uiText('Create one at id.atlassian.com → Security → API tokens')}
              />
            </label>
            <label>
              {uiText('Issue filter (JQL)')}<Input name="jql" className="mono" defaultValue={settings.jira.jql} placeholder={defaultJiraJql} />
            </label>
            <div className="integration-actions">
              <Button type="submit" variant="outline" size="sm" busyLabel={checks.jira?.busy && 'Checking…'}>
                {uiText('Save and test')}</Button>
              {settings.jira.tokenSet && (
                <Button type="button" variant="ghost" size="sm" onClick={() => void save('jira', { clearToken: true, enabled: false })}>
                  {uiText('Remove token')}</Button>
              )}
            </div>
            {status('jira')}
          </form>
        </div>
      )}
    </>
  );
}

export function GithubSettings({ settings, checks, queue, save, test }: {
  settings: Pick<Settings, 'github' | 'github-pr'>;
  checks: Partial<Record<IntegrationId, Check>>;
  queue?: WorkQueue;
  save: (id: IntegrationId, body: Record<string, unknown>) => Promise<boolean>;
  test: (id: IntegrationId) => Promise<void>;
}) {
  const [query, setQuery] = useState<string>();
  const tabs = githubTabs.filter(tab => settings[tab.source]);
  const enabled = tabs.filter(tab => settings[tab.source].enabled);
  const busy = tabs.some(tab => checks[tab.source]?.busy);
  const signedIn = checks.github?.ok ?? checks['github-pr']?.ok;

  async function saveAndTest() {
    if (settings.github.enabled && query !== undefined) {
      if (!await save('github', { query })) return;
      setQuery(undefined);
    }
    // Each source tests its own GitHub API query with the same CLI account.
    if (!enabled.length) return test('github');
    await Promise.all(enabled.map(tab => test(tab.source)));
  }

  return (
    <form className="card integration-card" onSubmit={e => {
      e.preventDefault();
      void saveAndTest();
    }}>
      <div className="integration-head">
        <div>
          <b>GitHub</b>
          <small>{uiText('Sign in with')} <code>gh auth login</code> {uiText('and choose which tabs to show.')}</small>
        </div>
      </div>
      {tabs.map(({ source, label }) => {
        const checked = settings[source].enabled;
        const check = checks[source];
        const error = check?.error || (checked && !check?.ok && queue?.errors[source]);
        return (
          <div className="integration-head github-option" key={source}>
            <div>
              <strong>{label}</strong>
              <small>{source === 'github'
                ? uiText('Open and closed issues from linked repositories and your saved search.')
                : uiText('PRs you authored, are assigned to, or need to review. Only a confirmed approval posts to GitHub.')}</small>
              {error && <p className="integration-status error" role="alert">{error}</p>}
            </div>
            <Toggle
              label={`Show GitHub ${label.toLowerCase()}`}
              checked={checked}
              disabled={busy}
              onChange={enabled => void save(source, { enabled })}
            />
          </div>
        );
      })}
      {settings.github.enabled && (
        <>
          <label>
            {uiText('Saved issue search')}<Input
              name="query" className="mono" value={query ?? settings.github.query}
              placeholder={defaultGithubQuery} disabled={busy}
              onChange={e => setQuery(e.target.value)}
            />
          </label>
          <small className="integration-hint">
            {uiText('This search can add issues from other repositories. Starting work on a linked issue assigns it to you and adds an')} <code>in progress</code> {uiText('label.')}</small>
        </>
      )}
      <div className="integration-actions">
        <Button type="submit" variant="outline" size="sm" busyLabel={busy && 'Checking…'}>
          {settings.github.enabled ? uiText('Save and test') : uiText('Test connection')}
        </Button>
      </div>
      {signedIn
        ? <p className="integration-status ok">{signedIn}</p>
        : enabled.length > 0 && queue?.fetchedAt && (
          <p className="integration-status">{uiText('Refreshed')} {formatMessageTimestamp(queue.fetchedAt)}</p>
        )}
    </form>
  );
}
