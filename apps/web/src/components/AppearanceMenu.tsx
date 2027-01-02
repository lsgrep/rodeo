import { Menu } from '@base-ui/react/menu';
import { ChevronRight, Palette } from 'lucide-react';
import React, { useRef, type ReactNode } from 'react';
import type { Language } from '../homeLanguages';

export function LanguageIndicator({ language, appearance = false }: { language: Language; appearance?: boolean }) {
  const code = language.split('-')[0].toUpperCase();
  if (!appearance) return code;

  return (
    <>
      <Palette size={18} strokeWidth={1.75} aria-hidden="true" />
      <span className="language-code">{code}</span>
    </>
  );
}

type PanelProps = {
  heading: string;
  children: ReactNode;
  anchor?: Menu.Positioner.Props['anchor'];
};

export function AppearancePanel({ heading, children, anchor }: PanelProps) {
  return (
    <Menu.Portal>
      <Menu.Positioner
        className="ui-positioner"
        positionMethod="fixed"
        anchor={anchor}
        align={anchor ? 'start' : 'center'}
        sideOffset={anchor ? 6 : 9}
        collisionPadding={10}
      >
        <Menu.Popup className="appearance-picker" aria-label={heading}>
          <div className="appearance-heading">{heading}</div>
          {children}
        </Menu.Popup>
      </Menu.Positioner>
    </Menu.Portal>
  );
}

export function AppearanceMenu({ language, label, description, title, children }: {
  language: Language;
  label: string;
  description: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <Menu.Root>
      <Menu.Trigger
        type="button"
        className="appearance-trigger look-trigger"
        aria-label={label}
        aria-description={description}
        title={title}
      >
        <LanguageIndicator language={language} appearance />
      </Menu.Trigger>
      <AppearancePanel heading={label}>{children}</AppearancePanel>
    </Menu.Root>
  );
}

type SectionProps = Pick<Menu.SubmenuRoot.Props, 'onOpenChange' | 'onItemHighlighted'> & {
  label: string;
  heading?: string;
  name: string;
  icon: ReactNode;
  children: ReactNode;
};

export function AppearanceSection({ label, heading = label, name, icon, children, ...events }: SectionProps) {
  const trigger = useRef<HTMLElement>(null);
  // Anchor to the whole menu so a submenu can sit below it on small screens.
  const parentMenu = () => trigger.current?.closest<HTMLElement>('[role="menu"]') ?? null;
  return (
    <Menu.SubmenuRoot {...events}>
      <Menu.SubmenuTrigger ref={trigger} className="appearance-section" label={label}>
        {icon}
        <span>{label}</span>
        <span className="appearance-value">{name}</span>
        <ChevronRight size={15} aria-hidden="true" />
      </Menu.SubmenuTrigger>
      <AppearancePanel heading={heading} anchor={parentMenu}>{children}</AppearancePanel>
    </Menu.SubmenuRoot>
  );
}
