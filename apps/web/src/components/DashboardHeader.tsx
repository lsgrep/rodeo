import type { ReactNode } from 'react';

export function DashboardHeader({ home, children }: { home: string; children: ReactNode }) {
  return (
    <header className="home-header">
      <a href={home} className="home-brand" aria-label="Rodeo">
        <span aria-hidden="true" className="rodeo-mark" />
        <span className="home-brand-word">Rodeo</span>
      </a>
      <div className="home-actions">{children}</div>
    </header>
  );
}
