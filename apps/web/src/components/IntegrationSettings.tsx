import { useEffect, useState, type FormEvent } from 'react';
import { defaultJiraJql, type IntegrationId, type IntegrationSettings as Settings, type WorkQueue } from '@rodeo/protocol';
import { api } from '../api';
import { formatMessageTimestamp } from '../utils/time';
import { Toggle } from './Controls';
import { Button } from './ui/button';
import { Input } from './ui/input';

type Check = { busy?: boolean; ok?: string; error?: string };

export function IntegrationSettings({ queue, refreshSnapshot }: {
  queue?: WorkQueue;
  refreshSnapshot: () => Promise<unknown>;
}) {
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
      setCheck(id, {});
      await refreshSnapshot();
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
    if (settings?.[id].enabled && queueError) return <p className="integration-status error">Last refresh failed: {queueError}</p>;
    if (settings?.[id].enabled && queue?.fetchedAt) {
      const count = queue.items.filter(i => i.source === id).length;
      return <p className="integration-status">{count} open {count === 1 ? 'item' : 'items'} · refreshed {formatMessageTimestamp(queue.fetchedAt)}</p>;
    }
    return null;
  };

  return (
    <>
      <h3 className="system-heading">Integrations</h3>
      {loadError && <p className="integration-status error" role="alert">{loadError}</p>}
      {settings && (
        <div className="system-grid integration-grid">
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
                <small>Merge requests assigned to you or waiting for your review, through the glab CLI</small>
              </div>
              <Toggle
                label="Show GitLab merge requests"
                checked={settings.gitlab.enabled}
                disabled={checks.gitlab?.busy}
                onChange={enabled => void save('gitlab', { enabled })}
              />
            </div>
            <label>
              GitLab host
              <Input name="host" defaultValue={settings.gitlab.host} placeholder="gitlab.example.com" />
            </label>
            <small className="integration-hint">Sign in once in a terminal with <code>glab auth login --hostname &lt;host&gt;</code>.</small>
            <div className="integration-actions">
              <Button type="submit" variant="outline" size="sm" busyLabel={checks.gitlab?.busy && 'Checking…'}>
                Save and test
              </Button>
            </div>
            {status('gitlab')}
          </form>

          <form
            className="card integration-card"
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
                <small>Issues that match your filter, through the Jira Cloud API</small>
              </div>
              <Toggle
                label="Show Jira issues"
                checked={settings.jira.enabled}
                disabled={checks.jira?.busy}
                onChange={enabled => void save('jira', { enabled })}
              />
            </div>
            <label>
              Jira site
              <Input name="site" defaultValue={settings.jira.site} placeholder="your-company.atlassian.net" />
            </label>
            <label>
              Account email
              <Input name="email" type="email" defaultValue={settings.jira.email} autoComplete="off" />
            </label>
            <label>
              API token
              <Input
                name="token"
                type="password"
                autoComplete="new-password"
                placeholder={settings.jira.tokenSet ? 'Saved · enter a new token to replace it' : 'Create one at id.atlassian.com → Security → API tokens'}
              />
            </label>
            <label>
              Issue filter (JQL)
              <Input name="jql" className="mono" defaultValue={settings.jira.jql} placeholder={defaultJiraJql} />
            </label>
            <div className="integration-actions">
              <Button type="submit" variant="outline" size="sm" busyLabel={checks.jira?.busy && 'Checking…'}>
                Save and test
              </Button>
              {settings.jira.tokenSet && (
                <Button type="button" variant="ghost" size="sm" onClick={() => void save('jira', { clearToken: true, enabled: false })}>
                  Remove token
                </Button>
              )}
            </div>
            {status('jira')}
          </form>
        </div>
      )}
    </>
  );
}
