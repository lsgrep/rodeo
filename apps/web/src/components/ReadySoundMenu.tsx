import { useState } from 'react';
import { Menu } from '@base-ui/react/menu';
import { Check, Volume2, VolumeX } from 'lucide-react';
import { allowSystemSound, playReadySound, readySound, readySounds, saveReadySound, type ReadySound } from '../readySound';
import { uiText } from '../workspaceText';
import { AppearanceSection } from './AppearanceMenu';

const names: Record<ReadySound, string> = {
  whip: 'Whip', horse: 'Horse', gallop: 'Gallop', cow: 'Cow', cowbell: 'Cowbell',
  meow: 'Meow', purr: 'Purr', trill: 'Trill', system: 'System sound', off: 'Off',
};

export function ReadySoundMenu() {
  const [selected, setSelected] = useState(readySound);
  const [blocked, setBlocked] = useState(false);
  const Icon = selected === 'off' ? VolumeX : Volume2;
  async function choose(next: ReadySound) {
    const allowed = next !== 'system' || await allowSystemSound();
    setBlocked(!allowed);
    if (!allowed) return;
    saveReadySound(next);
    setSelected(readySound());
    void playReadySound();
  }
  return (
    <AppearanceSection label={uiText('Sound when ready')} name={uiText(names[selected])} icon={<Icon size={16} aria-hidden="true" />}>
      <Menu.RadioGroup value={selected} onValueChange={choose}>
        {readySounds.map(id => (
          <Menu.RadioItem key={id} value={id} label={uiText(names[id])} className="appearance-option language-option">
            {uiText(names[id])}
            <Menu.RadioItemIndicator><Check size={16} aria-hidden="true" /></Menu.RadioItemIndicator>
          </Menu.RadioItem>
        ))}
      </Menu.RadioGroup>
      {blocked && <p role="status" className="appearance-note">{uiText('Allow notifications for this site to use the system sound.')}</p>}
    </AppearanceSection>
  );
}
