# How Rodeo tracks a goal

```text
                          Approach (version)
                                 |
                                 v
Goal -----------------------> Decision <-------------------+
                                 |                         |
                +----------------+------------+            |
                |                |            |            |
             Check            Act          Wait/stop       |
                |                |                         |
                v                v                         |
             Problem          Action -----> Release        |
                |                ^             |           |
                v                |             v           |
          Investigation          |           Result -------+
                |                |                         |
                v                |                         |
             Finding ------------+-------------------------+
             + evidence[]
             + limitations[]
```

A goal can reuse a recent finding, request a new investigation, or wait for input. A release requires owner approval. An action can involve software or materials such as an outreach draft. A goal measurement can change without proving which action caused it.

| Record | What it owns |
| --- | --- |
| Goal | The outcome, project, targets, and dated readings with provenance (`manual`, `probe`, `report` or unverified `agent` output). |
| Problem | A durable question. Checking it again preserves its identity. |
| Investigation | One dated run of that question. Steps in a single loop stay together. Older individual checks each form a run. |
| Finding | A reviewed answer, its date, status, verdict, limitations, and cited evidence. Several findings can come from a run; `sketch` and `fix` questions with verified primary premises produce a `verified` finding for action design while remaining open until an intervention is evaluated. |
| Action | A proposed intervention. Each version of its plan references the exact findings behind it. The action owns comparison, approval, execution and release. |
| Result | A dated reading or observation window for a particular launch, matched against the action's primary or planned secondary target within a 90-day post-release window (excluding unverified `agent` readings and dropped actions). Local checks belong to execution. |
| Decision | A routing or review choice, its reason and rule, its approach version, and any linked records. |
| Approach | A named method for tackling a goal. Changing its methodology, structure or stage instructions creates a different version. Changing cadence or project-specific focus keeps the same method. |

## Inspect a goal

Open **Goals → a goal → Engine** to [inspect the orchestrator](goal-workflows.md#inspect-a-run). Switch to **Evidence graph**. Select a finding to read the answer and citations. Expand **Limitations** for uncertainty. The default graph shows the latest checks and the checks behind current actions or recorded results. **All checks** includes earlier investigations and earlier plan versions. The decision log shows the method and inputs used at the time.

## Storage and compatibility

- `GET /api/goals/:id/graph` returns the [goal graph](../packages/protocol/src/goalGraph.ts) for the selected goal and project. It omits raw source contents, agent prompts and transcripts. A citation ID is local to its pass.
- The append-only pass journal remains the source for investigation and finding history. A finding ID combines the question ID and the reviewed pass ID. Unverified clues, owner instructions, uncited sources and context-only reads cannot create a finding.
- The existing `investigations` table and routes carry revisioned runner documents. A problem and an action share an agent workspace. The legacy JSON field `findings` holds input clues. Action plans freeze the cited findings they use, including selected supporting findings. Older plans resolve their saved pass references when available.
- The historical `problems` table holds execution plans and attempts, and prototype runs retain their parent `goalId`. An execution plan can be retried independently of the question. Clean isolated prototype worktrees are removed automatically when a release is confirmed or when trashed items are permanently deleted (`DELETE /api/problem-trash/:id` or `DELETE /api/problem-trash`). Results stay in `goal_results`.
- `goal_checks` keeps six recent cycles for the dashboard. SQLite also retains structured decisions and their effective approach versions in `goal_decisions` and `goal_approach_versions`. Startup imports available structured decisions once. `goal_runs` archives each available cycle on migration and checkpoints new runs in the same transaction as the dashboard. A finished run is immutable. `GET /api/goals/:id/graph?run=<runId>` returns a run index and the selected run, defaulting to the latest. Comparisons stay out of the global dashboard snapshot. Older decisions can outlive the available cycles. Missing choices and citations cannot be reconstructed from event descriptions.
