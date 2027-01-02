import { useId } from 'react';
import { maxPartsLimit } from '@rodeo/protocol/pro';
import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';

export function Words({ label, value, write, rows = 3 }: {
  label: string;
  value: string;
  write: (text: string) => void;
  rows?: number;
}) {
  const id = useId();
  return (
    <div className="gp-field">
      <label htmlFor={id}>{label}</label>
      <Textarea
        id={id}
        rows={rows}
        maxLength={rows > 3 ? 8000 : 2000}
        value={value}
        onChange={(e) => write(e.target.value)}
      />
    </div>
  );
}

export function Turns({ label, value, write }: { label: string; value: number; write: (turns: number) => void }) {
  const id = useId();
  return (
    <div className="gp-field gp-turns">
      <label htmlFor={id}>{label}</label>
      <Input
        id={id}
        type="number"
        min={1}
        max={maxPartsLimit}
        value={value || ''}
        onChange={(e) => write(Math.min(maxPartsLimit, Math.max(0, Math.floor(Number(e.target.value)) || 0)))}
      />
    </div>
  );
}
