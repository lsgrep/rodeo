// The public site also uses native menus on pages that don't hydrate React.
export function bindHomeMenus() {
  const openMenu = () => document.querySelector<HTMLDetailsElement>('.home-language[open], .package-picker[open]');

  function escape(event: KeyboardEvent) {
    if (event.key !== 'Escape') return;
    const menu = openMenu();
    if (!menu) return;
    menu.open = false;
    menu.querySelector('summary')?.focus();
  }

  function dismissOutside(event: Event) {
    const menu = openMenu();
    if (menu && event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
  }

  document.addEventListener('keydown', escape);
  document.addEventListener('pointerdown', dismissOutside);
  document.addEventListener('focusin', dismissOutside);
  return () => {
    document.removeEventListener('keydown', escape);
    document.removeEventListener('pointerdown', dismissOutside);
    document.removeEventListener('focusin', dismissOutside);
  };
}
