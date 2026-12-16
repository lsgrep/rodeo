import { createRoot } from 'react-dom/client';
import { ThemeSwitcher } from '../src/components/ThemeSwitcher';
import './copy.js';

createRoot(document.getElementById('appearance')!).render(<ThemeSwitcher />);
