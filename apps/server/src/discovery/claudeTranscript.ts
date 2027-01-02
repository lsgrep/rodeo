// Claude Code sends image scaling instructions to the model as user-role text.
const imageScalingNote = /^\[Image: original \d+x\d+, displayed at \d+x\d+\. Multiply coordinates by \d+(?:\.\d+)? to map to original image\.\]$/;

export function claudeMessageText(role: string, text: string, isMeta = false): string {
  if (role !== 'user') return text;
  if (isMeta === true) return '';
  if (!text.includes('[Image: original ')) return text;
  return text.split('\n').filter(line => !imageScalingNote.test(line.trim())).join('\n');
}
