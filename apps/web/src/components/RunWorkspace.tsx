import { Menu } from '@base-ui/react/menu';
import { Folder } from 'lucide-react';
import { uiText } from '../workspaceText';
import { RodeoIcon } from './Icons';

// A run's branch and folder are long and rarely read. The header shows an
// icon, and the menu spells both out and copies either one.
export function RunWorkspace({ branch, path, notify }: {
  branch?: string;
  path?: string;
  notify: (message: string) => void;
}) {
  if (!branch && !path) {
    return <span className="run-branch"><RodeoIcon name="branch" size={12} /> {uiText('Local')}</span>;
  }
  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      notify(uiText('Copied'));
    } catch {
      notify(uiText('Copy failed'));
    }
  };
  return (
    <Menu.Root>
      <Menu.Trigger className="run-workspace" aria-label={uiText('Copy branch or path')} title={branch || path}>
        <RodeoIcon name="branch" size={12} />
        {branch ? <span className="run-workspace-branch">{branch}</span> : uiText('Local')}
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner className="ui-positioner" align="start" sideOffset={6}>
          <Menu.Popup className="ui-popup">
            {branch && (
              <Menu.Item className="ui-item" onClick={() => void copy(branch)}>
                <span className="ui-glyph" aria-hidden><RodeoIcon name="branch" size={14} /></span>
                <span className="ui-item-copy">{uiText('Copy branch')}<small>{branch}</small></span>
              </Menu.Item>
            )}
            {path && (
              <Menu.Item className="ui-item" onClick={() => void copy(path)}>
                <span className="ui-glyph" aria-hidden><Folder size={14} /></span>
                <span className="ui-item-copy">{uiText('Copy path')}<small>{path}</small></span>
              </Menu.Item>
            )}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
