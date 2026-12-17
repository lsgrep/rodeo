import { agentNames, type AgentDefaults } from '@rodeo/protocol';
import { agyDesigner } from './agyDesigner.js';
import { codexDesigner } from './designComparison.js';
import { requestConfiguration } from './upgradePlanner.js';
import type { Publish } from './upgradeStream.js';

// Preview responses have several valid shapes (including scope, clarification,
// file requests and partial patches). Each caller validates its own JSON contract.
export function previewAgent(settings: AgentDefaults, publish?: Publish) {
  const { provider } = settings;
  const options = settings[provider];
  const report: Publish = (event) => publish?.({ ...event, provider });
  const complete = (prompt: string) => {
    switch (provider) {
      case 'claude':
        return requestConfiguration(prompt, publish && report, options);
      case 'codex':
        return codexDesigner(options)(prompt, report);
      case 'agy':
        return agyDesigner(options)(prompt, report);
    }
  };
  return { name: agentNames[provider], complete };
}
