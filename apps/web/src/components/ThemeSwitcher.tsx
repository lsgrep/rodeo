import { useEffect, useLayoutEffect, useState } from 'react';
import { Menu } from '@base-ui/react/menu';
import { Check } from 'lucide-react';
import {
  applyFont, applyTheme, fontKey, fonts, storedFont, storedTheme, themeKey, themes,
} from '../theme';

export function ThemeSwitcher({ loadTheme = storedTheme, loadFont = storedFont } = {}) {
  return (
    <div className="appearance-controls">
      <AppearanceMenu kind="theme" options={themes} storageKey={themeKey} load={loadTheme} apply={applyTheme} />
      <AppearanceMenu kind="font" options={fonts} storageKey={fontKey} load={loadFont} apply={applyFont} />
    </div>
  );
}

function AppearanceMenu<Id extends string>({
  kind, options, storageKey, load, apply,
}: {
  kind: 'theme' | 'font';
  options: readonly { id: Id; name: string; light?: boolean }[];
  storageKey: string;
  load: () => Id;
  apply: (id: Id) => void;
}) {
  const [selected, setSelected] = useState(load);
  const [preview, setPreview] = useState<Id>();
  const [sessionOnly, setSessionOnly] = useState(false);

  useLayoutEffect(() => {
    apply(preview ?? selected);
  }, [apply, preview, selected]);

  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key === storageKey || event.key === null) setSelected(load());
    }
    function receive(event: Event) {
      const { key, id } = (event as CustomEvent).detail;
      if (key === storageKey && options.some((option) => option.id === id)) save(id);
    }
    window.addEventListener('storage', sync);
    window.addEventListener('rodeo:apply-appearance', receive);
    return () => {
      window.removeEventListener('storage', sync);
      window.removeEventListener('rodeo:apply-appearance', receive);
    };
  }, [load, options, storageKey]);

  function choose(id: Id) {
    save(id);
    window.dispatchEvent(new CustomEvent('rodeo:appearance', { detail: { key: storageKey, id } }));
  }

  function save(id: Id) {
    setPreview(undefined);
    setSelected(id);
    try {
      window.localStorage.setItem(storageKey, id);
      setSessionOnly(false);
    } catch {
      setSessionOnly(true);
    }
  }

  const isTheme = kind === 'theme';
  const label = isTheme ? 'Theme' : 'Interface font';
  const heading = isTheme ? 'Workspace theme' : label;
  const name = options.find((option) => option.id === selected)?.name;
  const renderItem = (option: { id: Id; name: string; light?: boolean }) => (
    <Menu.RadioItem
      key={option.id}
      value={option.id}
      data-palette={option.id}
      data-font={isTheme ? undefined : option.id}
      label={option.name}
      closeOnClick
      className={kind + '-option'}
      onPointerEnter={(e) => {
        if (e.pointerType !== 'touch') setPreview(option.id);
      }}
    >
      {isTheme && (
        <span data-theme={option.id} className="theme-sample" aria-hidden="true">
          <span />
          <span />
          <span />
        </span>
      )}
      <span>{option.name}</span>
      {!isTheme && <span className="font-sample" aria-hidden="true">0O 1lI =&gt;</span>}
      <Menu.RadioItemIndicator>
        <Check size={16} />
      </Menu.RadioItemIndicator>
    </Menu.RadioItem>
  );
  return (
    <Menu.Root
      onOpenChange={() => setPreview(undefined)}
      onItemHighlighted={(item, { reason }) => {
        if (!item || reason !== 'none') {
          setPreview(options.find((option) => option.id === item?.dataset.palette)?.id);
        }
      }}
    >
      <Menu.Trigger
        className={kind + '-trigger'}
        aria-label={label + ', currently ' + name}
        title={label + ' · ' + name}
      >
        {isTheme ? <><span aria-hidden="true" className="theme-wheel" />Theme</> : 'Aa'}
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner className="ui-positioner" align="end" sideOffset={9} collisionPadding={10}>
          <Menu.Popup className="theme-picker" aria-label={heading}>
            <header>{heading}</header>
            <Menu.RadioGroup
              value={selected}
              onValueChange={choose}
              onPointerLeave={() => setPreview(undefined)}
            >
              {isTheme ? (
                <>
                  <Menu.Group>
                    <Menu.GroupLabel className="theme-group-label">Dark</Menu.GroupLabel>
                    {options.filter((option) => !option.light).map(renderItem)}
                  </Menu.Group>
                  <Menu.Group>
                    <Menu.GroupLabel className="theme-group-label">Light</Menu.GroupLabel>
                    {options.filter((option) => option.light).map(renderItem)}
                  </Menu.Group>
                </>
              ) : (
                options.map(renderItem)
              )}
            </Menu.RadioGroup>
            <footer>
              {sessionOnly
                ? 'Storage unavailable. Applies to this tab.'
                : 'Hover or press ↑ ↓ to preview.'}
            </footer>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
