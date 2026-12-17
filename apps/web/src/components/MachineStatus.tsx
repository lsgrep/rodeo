import { useEffect, useState } from 'react';
import { Activity, Laptop, Monitor, WifiOff } from 'lucide-react';
import { api } from '../api';

export function MachineStatus({ device }: { device?: string }) {
  if (!device) {
    return <span className="machine-status"><Laptop size={15} aria-hidden="true" />Local</span>;
  }
  return <RemoteStatus key={device} device={device} />;
}

function RemoteStatus({ device }: { device: string }) {
  const [name, setName] = useState(device);
  const [ping, setPing] = useState<number | null>();

  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    async function measure() {
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]);
        const { name, ms } = await api.pingMachine(signal);
        if (name) setName(name);
        setPing(ms);
      } catch {
        if (!controller.signal.aborted) setPing(null);
      }
      if (!controller.signal.aborted) timer = window.setTimeout(measure, 10000);
    }
    void measure();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, []);

  return (
    <span className="machine-status" title={`Remote · ${name} · ${device}`}>
      <Monitor size={15} aria-hidden="true" />
      <span className="machine-name">Remote · {name}</span>
      <span className="machine-ping" title="Round-trip time to this Mac">
        {ping === null ? <WifiOff size={14} aria-hidden="true" /> : <Activity size={14} aria-hidden="true" />}
        {ping === null ? 'Unreachable' : ping === undefined ? 'Pinging…' : ping + ' ms'}
      </span>
    </span>
  );
}
