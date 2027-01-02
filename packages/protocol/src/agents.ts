// Only Solo and pipeline tasks support configured agents. Defaults, planners,
// native terminals and VM accounts still require a built-in CLI.
export type ProviderId = 'claude' | 'codex' | 'agy';
export type AcpId = `acp-${string}`;
export type RunProvider = ProviderId | AcpId;
export const agentNames = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity' } as const;

export function isAcp(id: unknown): id is AcpId {
  return typeof id === 'string' && /^acp-[a-z0-9][a-z0-9_-]{0,39}$/.test(id);
}

export function agentName(id: RunProvider) {
  return isAcp(id) ? id.slice(4) + ' (ACP)' : agentNames[id];
}

export interface AcpConfig {
  id: AcpId;
  command: string;
  args: string[];
  autonomyMode: 'supervised' | 'autonomous';
}

// Only this summary may be exposed in the shared dashboard snapshot.
export interface AcpAgent {
  id: AcpId;
  autonomyMode: AcpConfig['autonomyMode'];
  implementation?: string;
  protocolVersion: number;
  loadSession: boolean;
  image: boolean;
  audio: boolean;
  embeddedContext: boolean;
}

export function acpUnavailable(agent: AcpAgent | undefined, images: boolean) {
  if (!agent) return 'Connect this ACP agent in System → Overview.';
  if (images && !agent.image)
    return 'This agent does not support image prompts. Remove the images or choose another agent.';
}
