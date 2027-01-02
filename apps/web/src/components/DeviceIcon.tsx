import { Monitor } from 'lucide-react';

// Match MachinePlatform in the iOS app. Device names can be edited, so use
// the first word of the host's platform string (e.g. "macOS arm64").
function deviceKind(platform?: string | null) {
  switch (platform?.trim().split(/\s+/, 1)[0].toLowerCase()) {
    case 'macos':
    case 'darwin': return 'mac';
    case 'windows':
    case 'win32': return 'windows';
    case 'linux': return 'linux';
    default: return 'unknown';
  }
}

const symbols = {
  mac: <path d="M12 6.3c-.2-2.6 1.9-5 4.6-5.3.2 2.7-2 5.2-4.6 5.3ZM20.6 8.4a5.1 5.1 0 0 0 .7 9c-.8 2.2-2.9 5.6-5 5.6-1.5 0-2.2-.9-4.1-.9-1.8 0-2.7.9-4 .9C5.5 23 2.5 17.1 2.5 13c0-4 2.6-6.5 5.8-6.5 1.6 0 3 1 4 1 1 0 2.5-1.1 4.4-1.1 1.6 0 3 .7 3.9 2Z" />,
  windows: <path d="M2 2h9v9H2zM13 2h9v9h-9zM2 13h9v9H2zM13 13h9v9h-9z" />,
  linux: <path fillRule="evenodd" d="M4 3h16a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H4a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3ZM6.5 7 5 8.5 8.5 12 5 15.5 6.5 17l5-5ZM12 15h6v2h-6Z" />,
};

export function DeviceIcon({ platform, size = 16 }: { platform?: string | null; size?: number }) {
  const kind = deviceKind(platform);
  const props = { 'aria-hidden': true, 'data-platform': kind, className: 'device-icon' };
  if (kind === 'unknown') return <Monitor {...props} size={size} />;
  return (
    <svg {...props} width={size} height={size} viewBox="0 0 24 24" fill="currentColor">
      {symbols[kind]}
    </svg>
  );
}
