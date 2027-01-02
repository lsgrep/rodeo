import fs from 'node:fs';
import path from 'node:path';

/**
 * Detects untracked/modified credential or secret files so Zero-AI Commit & Push
 * never accidentally stages service-account JSONs, .env files, or private keys.
 */
export function detectCredentialBlockReason(repoPath: string, relPath: string): string | undefined {
  const base = path.basename(relPath);
  const lower = relPath.toLowerCase();
  const stat = fs.lstatSync(path.join(repoPath, relPath), { throwIfNoEntry: false });
  if (stat && !stat.isFile()) return 'Only individual regular files can be selected';

  if (/^\.env(\..+)?$/i.test(base) && !/\.example$|\.sample$|\.template$/i.test(base)) {
    return 'Environment secrets (.env)';
  }
  if (/\.(pem|key|p12|pfx|keystore)$/i.test(base) || /^id_(rsa|ed25519)$/i.test(base)) {
    return 'Private key file';
  }
  if (
    /(secret|credential|service[-_]?account|client_secret|firebase-adminsdk)/i.test(lower) ||
    /^[a-z0-9-]+-\d{5,}-[a-f0-9]{8,}\.json$/i.test(base)
  ) {
    return 'Service-account / credential file';
  }

  if (base.endsWith('.json')) {
    const abs = path.join(repoPath, relPath);
    try {
      if (fs.existsSync(abs) && fs.statSync(abs).size < 32_000) {
        const head = fs.readFileSync(abs, 'utf8').slice(0, 2000);
        if (
          head.includes('"private_key"') &&
          (head.includes('"service_account"') || head.includes('"client_email"'))
        ) {
          return 'GCP service-account key';
        }
      }
    } catch {
      // ignore unreadable file
    }
  }
  return undefined;
}
