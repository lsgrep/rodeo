import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';

// Key-value storage for the auth client, kept in one file only this user can read.
export class FileStorage {
  constructor(private readonly file: string) {}

  getItem(key: string): string | null {
    return this.read()[key] ?? null;
  }

  setItem(key: string, value: string): void {
    this.write({ ...this.read(), [key]: value });
  }

  removeItem(key: string): void {
    const { [key]: _removed, ...rest } = this.read();
    this.write(rest);
  }

  private read(): Record<string, string> {
    try {
      return JSON.parse(readFileSync(this.file, 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw error;
    }
  }

  private write(values: Record<string, string>) {
    const temp = this.file + '.' + randomUUID();
    writeFileSync(temp, JSON.stringify(values, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    renameSync(temp, this.file);
  }
}
