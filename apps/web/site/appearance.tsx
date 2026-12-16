import { createRoot } from 'react-dom/client';
import { ThemeSwitcher } from '../src/components/ThemeSwitcher';

createRoot(document.getElementById('appearance')!).render(<ThemeSwitcher />);
