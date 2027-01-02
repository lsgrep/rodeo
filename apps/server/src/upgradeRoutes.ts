import { keepAlive } from './runtime/work.js';
import { previewAgent } from './services/previewAgent.js';
import { agentSchema } from './services/agentDefaults.js';
import { mrReviewSchema } from './services/mrReview.js';
import { inferUpgradeScope } from './services/upgradeScope.js';
import { canonicalDirectory, projectDefaults, resolveProjectRegistration } from './services/projectRegistration.js';
import { PassThrough } from 'node:stream';
import type { Publish } from './services/upgradeStream.js';
import type { UpgradeStreamEvent } from '@rodeo/protocol';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  collectContext,
  projectOf,
  upgradeScope,
  type ProjectContext,
} from './services/upgradeContext.js';
import { reportSettings, reportConnections, setupNeeded } from './services/productReport.js';
import type { ReportSource, DefinitionRef, ServerWsMessage, UpgradePreview } from '@rodeo/protocol';
import { goalProgress, type RodeoDb } from './db/database.js';
import { differences, fail, keyOf, labelOf, type Config } from './db/systemVersions.js';
import {
  projectOutcomes,
  applyProposal,
  planUpgrade,
  refSchema,
  type Planner,
} from './services/upgradePlanner.js';

const request = z
  .object({
    baseVersion: z.number().int().positive(),
    scope: refSchema.optional(),
    projectIds: z.array(z.string().min(1)).min(1).max(100).optional(),
    mentions: z.array(refSchema).min(1).max(100).optional(),
    prompt: z.string().trim().min(1).max(24000).optional(),
    restoreVersion: z.number().int().positive().optional(),
  })
  .strict()
  .refine(
    (q) =>
      !!q.prompt !== !!q.restoreVersion &&
      !(q.projectIds && (q.restoreVersion || q.scope)) &&
      !(q.mentions && (q.scope || q.restoreVersion))
  );

function restore(current: Config, target: Config, scope?: DefinitionRef) {
  if (!scope) return target;
  const key = keyOf(scope);
  const next = structuredClone(current);
  const prior = target.get(key);
  if (prior) next.set(key, prior);
  else next.delete(key);
  if (scope.kind === 'routine') {
    // Keep the default goal cycle consistent on selective restore.
    for (const [otherKey, item] of next) {
      const previous = target.get(otherKey);
      if (item.kind === 'goal') {
        if (item.values.routineId === scope.id && previous?.values.routineId !== scope.id)
          delete item.values.routineId;
        if (!item.values.routineId && previous?.values.routineId === scope.id)
          item.values.routineId = scope.id;
      }
    }
  }
  if (scope.kind === 'goal') {
    for (const [otherKey, item] of next) {
      const previous = target.get(otherKey);
      if (item.kind === 'routine') {
        if (!prior && item.values.goalId === scope.id) delete item.values.goalId;
        if (prior && !item.values.goalId && previous?.values.goalId === scope.id)
          item.values.goalId = scope.id;
      }
    }
    const restoredGoal = next.get(key);
    if (restoredGoal?.values.routineId) {
      const linked = next.get('routine:' + restoredGoal.values.routineId);
      if (!linked || linked.values.goalId !== scope.id) delete restoredGoal.values.routineId;
    }
  }
  return next;
}

function checkLinks(before: Config, next: Config) {
  for (const item of next.values()) {
    const v = item.values;
    const old = before.get(keyOf(item))?.values;
    if (
      v.projectId &&
      v.projectId !== 'all' &&
      !next.has('project:' + v.projectId) &&
      (old?.projectId !== v.projectId || before.has('project:' + v.projectId))
    ) {
      fail('A linked definition needs this project. Restore the whole version instead.', 409);
    }
    if (item.kind === 'routine' && v.goalId) {
      const goal = next.get('goal:' + v.goalId);
      if (!goal || (v.projectId !== 'all' && goal.values.projectId !== v.projectId)) {
        if (old?.goalId !== v.goalId || before.has('goal:' + v.goalId))
          fail('Choose a goal in this project or restore the whole version.', 409);
      }
    }
    if (
      item.kind === 'goal' &&
      v.routineId &&
      next.get('routine:' + v.routineId)?.values.goalId !== item.id &&
      (old?.routineId !== v.routineId ||
        before.get('routine:' + v.routineId)?.values.goalId === item.id)
    ) {
      fail('This goal and its cycle routine are linked. Restore them together.', 409);
    }
  }
}

function writeConfig(
  db: RodeoDb,
  before: Config,
  next: Config,
  changes: UpgradePreview['changes'],
  registrations: Map<string, string>
) {
  const now = new Date().toISOString();
  for (const change of changes) {
    const { id, kind } = change;
    const entry = next.get(keyOf(change));
    if (!entry) {
      if (kind === 'routine') db.deleteRoutine(id);
      if (kind === 'goal') db.deleteGoal(id);
      if (kind === 'project') {
        db.deleteProject(db.getProject(id)!);
      }
      if (kind === 'rule') {
        const rule = db.getRule(id)!;
        db.versions.archive(change, rule);
        db.upsertRule({ ...rule, status: 'dismissed' });
      }
      continue;
    }
    const changed = (...names: string[]) => change.fields.some((f) => names.includes(f.name));
    switch (kind) {
      case 'agent':
        db.versions.writeAgents(agentSchema.parse(entry.values));
        break;
      case 'mr_review':
        db.versions.writeMrReview(mrReviewSchema.parse(entry.values));
        break;
      case 'project': {
        const folder = registrations.get(id);
        const base = folder
          ? { ...projectDefaults(labelOf(entry), folder), id, ciStatus: 'Armed', createdAt: now, updatedAt: now }
          : db.getProject(id);
        const project = db.versions.merge('project', entry, base);
        db.upsertProject({ ...project, updatedAt: now });
        break;
      }
      case 'goal': {
        const goal = db.versions.merge('goal', entry, db.getGoal(id));
        if (!before.has(keyOf(entry)) || changed('baselineValue', 'targetValue', 'direction'))
          goal.progressPct = goalProgress(goal);
        db.upsertGoal({ ...goal, updatedAt: now });
        break;
      }
      case 'routine': {
        const rt = db.versions.merge('routine', entry, db.getRoutine(id));
        if (changed('triggerKind', 'targetRepo', 'shape', 'checkCommand', 'reportSources', 'reportPeriod', 'onFail'))
          rt.dedupeCursor = undefined;
        if (changed('triggerKind', 'cronExpr', 'enabled')) rt.lastScheduledSlot = undefined;
        if (changed('enabled', 'triggerKind', 'cronExpr'))
          rt.lastStatus = rt.enabled || rt.triggerKind === 'manual' ? 'Ready' : 'Paused';
        db.upsertRoutine({ ...rt, updatedAt: now });
        break;
      }
      case 'rule': {
        const rule = db.versions.merge('rule', entry, db.getRule(id));
        db.upsertRule({ ...rule, status: 'proposed', syncedAt: undefined });
        break;
      }
    }
  }
}

export function registerUpgradeRoutes(
  app: FastifyInstance,
  db: RodeoDb,
  broadcast: (message: ServerWsMessage) => void,
  planner: Planner = planUpgrade,
  resolveScope?: (input: string) => Promise<unknown>,
  goalsEnabled = true
) {
  const history = db.versions;
  const drafts = new Map<string, {
    preview: UpgradePreview;
    next: Config;
    registrations: Map<string, string>;
    expires: number;
  }>();
  app.get('/api/upgrades', async () => ({ versions: history.history() }));
  async function prepare(input: z.infer<typeof request>, publish?: Publish) {
    const { baseVersion, scope, mentions, prompt, restoreVersion } = input;
    if (!goalsEnabled && (scope?.kind === 'goal' || mentions?.some((m) => m.kind === 'goal'))) {
      fail('Goals are not enabled on this host.', 404);
    }
    if (baseVersion !== history.current())
      fail('Configuration changed. Refresh and preview again.', 409);
    publish?.({ kind: 'step', title: 'Loaded system configuration v' + baseVersion });
    const current = history.at(baseVersion);
    if (!goalsEnabled) {
      for (const [k, item] of current) {
        if (item.kind === 'goal') current.delete(k);
      }
    }
    const registrations = new Map<string, string>();
    let next: Config;
    let summary: string;
    let contexts: ProjectContext[] = [];
    let outcomes: ReturnType<typeof projectOutcomes> = [];
    let required = new Set<string>();
    let reasons = new Map<string, string>();
    if (restoreVersion) {
      if (restoreVersion >= baseVersion) fail('Choose an earlier version.');
      publish?.({ kind: 'step', title: 'Comparing with v' + restoreVersion });
      next = restore(current, history.at(restoreVersion), scope);
      const item = scope && (next.get(keyOf(scope)) ?? current.get(keyOf(scope)));
      summary = `Restore ${item ? labelOf(item) : 'system'} to v${restoreVersion}`;
    } else {
      const settings = history.agents();
      const { provider } = settings;
      const agent = previewAgent(settings, publish);
      const { model, effort } = settings[provider];
      publish?.({
        kind: 'step',
        provider,
        title: [agent.name, model || 'CLI default model', effort ? effort + ' effort' : 'CLI default effort'].join(' · '),
      });
      const refs = mentions ?? (scope ? [scope] : undefined);
      let selection;
      const planningConfig = new Map(current);
      const directory = [...current.values()]
        .filter((item) => item.kind === 'project')
        .map((item) => ({ id: item.id, name: labelOf(item) }));
      let referenceOnly: string[] = [];
      if (input.projectIds?.length) {
        selection = upgradeScope(current, refs, input.projectIds);
      } else {
        publish?.({
          kind: 'step',
          title: 'Matching your request to projects, goals, routines and data sources',
        });
        const match = await inferUpgradeScope(
          current,
          prompt!,
          resolveScope ?? previewAgent(settings).complete,
          refs
        );
        referenceOnly = match.referenceOnly;
        reasons = match.reasons;
        for (const folder of match.registerFolders) {
          const project = await resolveProjectRegistration(planningConfig, folder, prompt!);
          project.id = db.availableProjectId(project.id);
          if (planningConfig.has(keyOf(project))) fail('This project is already registered.', 409);
          planningConfig.set(keyOf(project), project);
          registrations.set(project.id, String(project.values.primaryRepo));
          match.refs.push({ kind: 'project', id: project.id });
          reasons.set(keyOf(project), 'Found folder ' + project.values.primaryRepo);
        }
        selection = upgradeScope(planningConfig, match.refs, match.projectIds);
        for (const key of referenceOnly) selection.allowed.delete(key);
        const names = [...reasons.keys()].map((k) => labelOf(planningConfig.get(k)!));
        publish?.({
          kind: 'evidence',
          title: names.length ? 'Matched ' + names.join(', ') : 'Using mentioned items',
          detail: [
            ...referenceOnly.map((key) => 'Reference · ' + labelOf(current.get(key)!)),
            ...[...reasons].map(([key, reason]) => labelOf(planningConfig.get(key)!) + ' · ' + reason),
          ].join('\n'),
        });
      }
      required = selection.required;
      db.activity.record(
        'Upgrades',
        'Reading context for ' +
          selection.projects.length +
          (selection.projects.length === 1 ? ' project' : ' projects')
      );
      publish?.({
        kind: 'evidence',
        title:
          'Reading ' +
          selection.entries.length +
          ' definitions across ' +
          selection.projects.length +
          ' project' +
          (selection.projects.length === 1 ? '' : 's'),
        detail: selection.entries.map((entry) => entry.kind + ' · ' + labelOf(entry)).join('\n'),
      });
      contexts = await collectContext(planningConfig, selection.projects, prompt!);
      for (const project of contexts) {
        const available = project.repos.filter((r) => r.available);
        const count = available.reduce((n, r) => n + Object.keys(r.files).length, 0);
        publish?.({
          kind: available.length === project.repos.length ? 'evidence' : 'warning',
          title:
            project.name +
            ' · ' +
            count +
            ' file excerpts · ' +
            available.length +
            '/' +
            project.repos.length +
            ' repositories',
          detail: project.repos
            .map((repo) =>
              [
                repo.root,
                repo.available
                  ? Object.keys(repo.files).join('\n') || 'No matching files'
                  : 'Repository unavailable',
              ].join('\n')
            )
            .join('\n\n'),
        });
        const connections = Object.entries(project.reportConnections).filter(
          ([, value]) => !!value
        );
        if (connections.length)
          publish?.({
            kind: 'evidence',
            title: project.name + ' · reporting connections detected',
            detail: connections.map(([key, value]) => key + ' · ' + value).join('\n'),
          });
        db.activity.record(
          'Upgrades',
          'Reviewing ' +
            count +
            ' excerpts · ' +
            available.length +
            '/' +
            project.repos.length +
            ' repositories available',
          available.length < project.repos.length ? 'warning' : 'info',
          project.projectId
        );
      }
      const newProjects = [...registrations.keys()];
      const raw = await planner(
        prompt!,
        selection.entries,
        contexts,
        [...required],
        (stage, warning, detail) => {
          db.activity.record(
            'Upgrades',
            stage,
            warning ? 'warning' : 'info',
            contexts.length === 1 ? contexts[0].projectId : undefined
          );
          publish?.({ kind: warning ? 'warning' : 'step', title: stage, detail });
        },
        publish,
        { directory, referenceOnly, mentions: refs?.map(keyOf) ?? [], newProjects },
        agent
      );
      publish?.({ kind: 'step', title: 'Validating proposed changes and project scope' });
      next = applyProposal(planningConfig, raw, selection.allowed, prompt!, contexts, newProjects);
      outcomes = projectOutcomes(raw);
      summary = prompt!;
      // Include related changes in the same preview and history entry.
      for (const item of next.values()) {
        const old = current.get(keyOf(item))?.values;
        if (!old) continue;
        if (
          item.kind === 'goal' &&
          item.values.routineId &&
          !next.has('routine:' + item.values.routineId)
        ) {
          delete item.values.routineId;
        }
        if (item.kind === 'routine') {
          if (item.values.goalId && !next.has('goal:' + item.values.goalId)) {
            delete item.values.goalId;
          }
          if (old.goalId && old.goalId !== item.values.goalId) {
            const goal = next.get('goal:' + old.goalId);
            if (goal?.values.routineId === item.id) delete goal.values.routineId;
          }
        }
      }
    }
    if (baseVersion !== history.current())
      fail('Configuration changed during planning. Preview again.', 409);
    publish?.({
      kind: 'step',
      title: 'Checking links between projects, goals and routines',
    });
    checkLinks(current, next);
    const changes = differences(current, next);
    if (!goalsEnabled && changes.some((c) => c.kind === 'goal')) {
      fail('Goals are not enabled on this host.', 404);
    }
    if (!changes.length) fail('No configuration changes found.', 422);
    const projects = contexts.map((context) => {
      const targets = changes
        .filter((change) => {
          const entry = next.get(keyOf(change)) ?? current.get(keyOf(change))!;
          return projectOf(entry, current) === context.projectId;
        })
        .map(({ kind, id }) => ({ kind, id }));
      const outcome = outcomes.find((p) => p.projectId === context.projectId);
      if (
        !targets.length &&
        (outcome?.status === 'changed' ||
          (required.has(context.projectId) && outcome?.status !== 'unchanged'))
      )
        fail(
          'The proposal omitted ' +
            context.name +
            '. No changes were applied. Clarify what should happen in each project.',
          422
        );
      if (targets.length && outcome?.status === 'unchanged')
        fail(context.name + ' has changes but was marked unchanged. Preview again.', 422);
      return {
        projectId: context.projectId,
        name: context.name,
        summary: outcome?.summary,
        matchReason: reasons.get('project:' + context.projectId),
        targets,
        repos: context.repos.map((repo) => ({
          root: repo.root,
          available: repo.available,
          files: Object.keys(repo.files),
        })),
      };
    });
    const notices: string[] = [];
    for (const change of changes) {
      const item = next.get(keyOf(change));
      if (item?.values.shape !== 'metrics') continue;
      const id = String(item.values.projectId);
      const project = next.get('project:' + id)!;
      const config = reportSettings(id, {
        name: labelOf(project),
        primaryRepo: String(project.values.primaryRepo),
        dataSources: project.values.dataSources as string[],
      });
      const sources = item.values.reportSources as ReportSource[];
      const missing = setupNeeded(config, sources);
      const connections = reportConnections(config);
      const period =
        item.values.reportPeriod === 'last7Days'
          ? 'last 7 complete days'
          : 'previous Monday through Sunday';
      const available = sources.map((s) => connections[s]).filter(Boolean);
      notices.push(
        [
          labelOf(item),
          id,
          item.values.triggerKind === 'schedule' ? item.values.cronExpr : 'By hand',
          period,
          ...available,
          ...(missing.length ? ['Set up ' + missing.join(', ') + ' in reporting.json'] : []),
        ].join(' · ')
      );
    }
    db.activity.record(
      'Upgrades',
      (restoreVersion ? 'Restore v' + restoreVersion : 'Proposal') +
        ' ready · ' +
        changes.length +
        (changes.length === 1 ? ' change pending review' : ' changes pending review')
    );
    const preview = { token: randomUUID(), summary, baseVersion, changes, notices, projects };
    for (const [key, draft] of drafts)
      if (draft.expires < Date.now() || drafts.size >= 32) drafts.delete(key);
    drafts.set(preview.token, { preview, next, registrations, expires: Date.now() + 15 * 60_000 });
    publish?.({
      kind: 'complete',
      title:
        'Preview ready · ' +
        changes.length +
        (changes.length === 1 ? ' change' : ' changes') +
        ' pending review',
      detail: changes.map((c) => c.action + ' · ' + c.kind + ' · ' + c.label).join('\n'),
    });
    return preview;
  }

  app.post('/api/upgrades/preview', async (req, reply) => {
    const parsed = request.safeParse(req.body);
    if (!parsed.success) fail('Enter a change or select a version to restore.');
    if (req.headers.accept !== 'application/x-ndjson') return prepare(parsed.data);

    // Each response is private to the requesting tab, including simultaneous previews.
    const output = new PassThrough();
    const start = Date.now();
    function send(event: UpgradeStreamEvent) {
      if (!output.destroyed) output.write(JSON.stringify(event) + '\n');
    }
    reply
      .type('application/x-ndjson')
      .header('Cache-Control', 'no-store')
      .header('X-Accel-Buffering', 'no');
    void keepAlive(prepare(parsed.data, (event) =>
      send({ type: 'activity', event: { ...event, elapsedMs: Date.now() - start } })
    ))
      .then((preview) => send({ type: 'preview', preview }))
      .catch((err) => {
        db.activity.record(
          'Upgrades',
          'Preview failed · ' + (Number(err?.statusCode) || 500),
          'error',
          undefined,
          Date.now() - start
        );
        send({
          type: 'error',
          message:
            err instanceof Error && 'statusCode' in err
              ? err.message
              : 'Could not prepare the upgrade. No changes were saved.',
        });
      })
      .finally(() => output.end());
    return reply.send(output);
  });

  app.post('/api/upgrades/apply', async (req) => {
    const input = z.object({ token: z.string().uuid() }).strict().safeParse(req.body);
    if (!input.success) fail('Preview changes first.');
    const draft = drafts.get(input.data.token);
    if (!draft || draft.expires < Date.now()) fail('Preview expired. Preview again.', 409);
    const { preview, next, registrations } = draft;
    for (const folder of registrations.values()) {
      if ((await canonicalDirectory(folder)) !== folder)
        fail('The project folder changed or is unavailable. Preview again.', 409);
    }
    history.commit(
      preview.summary,
      () => {
        const before = history.at(preview.baseVersion);
        if (differences(before, history.read()).length)
          fail('Configuration changed. Preview again.', 409);
        writeConfig(db, before, next, preview.changes, registrations);
        if (differences(next, history.read()).length)
          fail('The change could not be applied exactly. Nothing was saved.', 409);
        if (registrations.size) db.syncSessionsToRuns();
      },
      preview.baseVersion
    );
    drafts.delete(preview.token);
    broadcast({ type: 'state.updated' });
    return { version: history.current() };
  });
}
