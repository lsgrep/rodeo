import { encodeQR } from '../../../packages/protocol/src/qr.js';

export { encodeQR };

// Renders a QR code using Unicode half-blocks with a 2-module quiet zone so
// light-on-dark terminals display crisp dark modules on a light background.
export function renderTerminalQR(text: string): string {
  const matrix = encodeQR(text);
  const quiet = 2;
  const size = matrix.length + quiet * 2;
  const darkAt = (r: number, c: number): boolean => {
    const mr = r - quiet;
    const mc = c - quiet;
    if (mr < 0 || mc < 0 || mr >= matrix.length || mc >= matrix.length) return false;
    return matrix[mr]![mc]!;
  };

  // Invert polarity for typical dark terminals: light background = '█', dark module = ' '
  const lines: string[] = [];
  for (let r = 0; r < size; r += 2) {
    let line = '  ';
    for (let c = 0; c < size; c++) {
      const topLight = !darkAt(r, c);
      const botLight = r + 1 < size ? !darkAt(r + 1, c) : true;
      if (topLight && botLight) line += '█';
      else if (topLight && !botLight) line += '▀';
      else if (!topLight && botLight) line += '▄';
      else line += ' ';
    }
    lines.push(line);
  }
  return lines.join('\n');
}
