import { uiText } from '../workspaceText';
import { useEffect, useState } from 'react';
import { CircleCheck, Wifi, WifiOff } from 'lucide-react';
import { watchRemoteMachine, type RemoteStatus } from '../remoteConnection';
import { PingWave } from './ActivityMotion';
import { DeviceIcon } from './DeviceIcon';

export function MachineStatus({ device, platform }: { device?: string; platform?: string }) {
  if (!device) {
    const label = uiText('Local');
    return (
      <span className="machine-status" title={[label, platform].filter(Boolean).join(' · ')}>
        <DeviceIcon platform={platform} />
        <span className="machine-name">{label}</span>
      </span>
    );
  }
  return <RemoteMachine key={device} device={device} platform={platform} />;
}

function RemoteMachine({ device, platform }: { device: string; platform?: string }) {
  const [name, setName] = useState(device);
  const [status, setStatus] = useState<RemoteStatus>();
  const [reconnected, setReconnected] = useState(false);

  useEffect(() => {
    let interrupted = false;
    let timer: number;
    const stop = watchRemoteMachine(result => {
      setStatus(result);
      if (typeof result === 'string') {
        interrupted = true;
        window.clearTimeout(timer);
        setReconnected(false);
        return;
      }
      if (result.name) setName(result.name);
      // A fresh ping during the confirmation still updates the latency.
      if (interrupted) {
        interrupted = false;
        setReconnected(true);
        timer = window.setTimeout(() => setReconnected(false), 1600);
      }
    });
    return () => {
      stop();
      window.clearTimeout(timer);
    };
  }, []);

  const label = `${uiText('Remote ·')} ${name}`;
  return (
    <span className="machine-status" title={[label, platform, device].filter(Boolean).join(' · ')}>
      <DeviceIcon platform={platform} />
      <span className="machine-name">{label}</span>
      <RemotePing status={reconnected ? 'reconnected' : status} />
    </span>
  );
}

export function RemotePing({ status }: { status?: RemoteStatus | 'reconnected' }) {
  if (status === 'expired') return (
    <a className="machine-ping" href="https://rdo.run/dashboard" target="_blank" rel="noopener">
      <WifiOff size={14} aria-hidden="true" />{uiText('Back to Devices')}
    </a>
  );
  if (status === 'reconnecting' || status === 'reconnected') {
    const searching = status === 'reconnecting';
    return (
      <span className="machine-ping" data-connection={status} role="status"
        title={searching ? uiText('Could not reach the server. Retrying…') : undefined}>
        {searching ? <Wifi size={17} aria-hidden="true" /> : <CircleCheck size={17} aria-hidden="true" />}
        {searching ? uiText('Reconnecting…') : uiText('Reconnected')}
      </span>
    );
  }
  return (
    <span className="machine-ping" title={uiText('Round-trip time to this Mac')}>
      <PingWave />{status ? status.ms + ' ms' : uiText('Pinging…')}
    </span>
  );
}
