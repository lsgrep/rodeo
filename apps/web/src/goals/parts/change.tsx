import { Pencil, Plus } from 'lucide-react';
import { useState } from 'react';
import type { GoalPartView } from '@rodeo/protocol';
import { Button } from '../../components/ui/button';
import { uiText } from '../../workspaceText';
import type { Acting } from './Decision';
import { Words } from './fields';
import { fill } from './words';

// The owner changes a part where its text is. The stones it would open again
// light up before anything is saved.

type Field = 'promise' | 'check';

interface Changing extends Acting {
  part: GoalPartView;
  whole?: boolean;
  names: (ids: string[]) => string;
  mark: (parts: string[]) => void;
}

function effect({ part, whole, names }: Changing, field: Field) {
  if (whole)
    return field === 'promise'
      ? uiText('Rodeo divides the goal again and keeps the parts that still fit.')
      : uiText('The finished whole is checked again.');
  const again = part.affects.length ? ' ' + fill(uiText('Checked again afterwards: %@'), names(part.affects)) : '';
  return uiText('This part is opened again.') + again;
}

function ChangeForm({ field, close, ...changing }: Changing & { field: Field; close: () => void }) {
  const { part, send, sending } = changing;
  const promise = field === 'promise';
  const [text, write] = useState(promise ? part.promise : '');
  const words = text.trim();
  return (
    <div className="gp-change">
      <Words
        label={promise ? uiText('What must it deliver?') : uiText('What has to be true?')}
        value={text}
        write={write}
        rows={promise ? 5 : 2}
      />
      <p>{effect(changing, field)}</p>
      <div className="gp-buttons">
        <Button
          size="sm"
          disabled={!words || words === part.promise || !!sending}
          busyLabel={sending === 'change' && uiText('Saving…')}
          onClick={async () => {
            if (await send({ action: 'change', part: part.id, [field]: words })) close();
          }}
        >
          {uiText('Save')}
        </Button>
        <Button size="sm" variant="ghost" disabled={!!sending} onClick={close}>
          {uiText('Cancel')}
        </Button>
      </div>
    </div>
  );
}

export function useChange(changing: Changing) {
  const [field, open] = useState<Field>();
  const { part, whole, mark } = changing;
  function show(next?: Field) {
    open(next);
    mark(next && !whole ? [part.id, ...part.affects] : []);
  }
  return {
    // The small button beside a heading.
    button(which: Field) {
      const label = which === 'promise' ? uiText('Change what it must deliver') : uiText('Add a check');
      const Icon = which === 'promise' ? Pencil : Plus;
      return (
        <button type="button" className="gp-tool" aria-label={label} title={label} onClick={() => show(which)}>
          <Icon size={13} />
        </button>
      );
    },
    form: (which: Field) =>
      field === which ? <ChangeForm key={part.id} {...changing} field={which} close={() => show()} /> : undefined,
  };
}

export type Change = ReturnType<typeof useChange>;
