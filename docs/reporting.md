# Product reports

[Back to using Rodeo](usage.md)

Use **Saved Checks → New Check** to request the metrics you need. Preview the connections and reporting period, then apply the check. **Run check** queries the configured sources and saves aggregate counts.

## Connect a source

| Source | Discovery and access |
| --- | --- |
| Supabase | The linked project reference must match `NEXT_PUBLIC_SUPABASE_URL`. The server uses `SUPABASE_SERVICE_ROLE_KEY` to read the account count. A configured PostgreSQL service takes precedence and also supports signup counts with read access to `auth.users` through `psql`. |
| Google Analytics | Rodeo looks for the `google-analytics` stdio MCP server in `~/.claude.json` and matches a GA4 property by live domain or project name. A chat session contains at least one matching event. Rodeo looks for `chat_message_sent` in the project's analytics module. |
| Google Search Console | The `search-console` stdio MCP server provides clicks and impressions. Rodeo looks for a Live URL or Production URL in the primary repository’s `AGENTS.md` and matches the domain to a connected site. |

To override discovery, create `reporting.json` in the data directory. Use a JSON object keyed by project ID. Each value is an object containing only the relevant fields.

| Field | Value |
| --- | --- |
| `pgService` | Local read-only PostgreSQL service name |
| `ga4Property` | Numeric GA4 property ID as a string |
| `chatEvent` | Analytics event name used to count sessions with chat |
| `searchSite` | Exact Search Console domain or URL-prefix property |

Keep passwords, keys, and tokens out of this file and prompts. With explicit Google identifiers and no local MCP server, Rodeo uses `gcloud auth application-default print-access-token`. The account needs read access to the corresponding APIs.

## Read the results

Recent activity covers seven completed calendar days. “Last week” covers the previous Monday through Sunday. The account total is current. Signup dates use UTC. Google metrics use the provider’s reporting timezone and recent search data may be preliminary.

Select a metric to view daily measurements or choose an older snapshot for comparison. A dash means the value is missing. A zero is a measured value. Weekly unique users are counted over the full period, so summing daily counts can overstate the total.

Use **Edit Check** to save a default chart, table, or summary. Restoring the configuration preserves earlier snapshots.
