import { createRoot } from 'react-dom/client';
import { ThemeSwitcher } from '../src/components/ThemeSwitcher';
import './copy.js';

createRoot(document.getElementById('appearance')!).render(<ThemeSwitcher />);

const video = document.querySelector<HTMLVideoElement>('.tour video')!;
const buttons = document.querySelectorAll<HTMLButtonElement>('.tour-switch button');
const description = document.getElementById('tour-description')!;
function playDemo() {
  video.muted = true;
  // Native controls remain available when autoplay is disabled.
  void video.play().catch(() => {});
}

if (!matchMedia('(prefers-reduced-motion: reduce)').matches) playDemo();
buttons.forEach(button => button.addEventListener('click', () => {
  buttons.forEach(item => item.setAttribute('aria-pressed', String(item === button)));
  description.textContent = button.dataset.description!;
  video.removeAttribute('poster');
  video.src = button.dataset.video!;
  video.setAttribute('aria-label', button.textContent + ' demo');
  playDemo();
}));
