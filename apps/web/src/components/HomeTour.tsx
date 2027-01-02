import React, { useEffect, useRef, useState } from 'react';
import { Maximize2, Play, Square } from 'lucide-react';
import { playCatSound } from '../catSounds';
import { useHomeText } from '../homeLocales/context';
import english from '../homeLocales/en';
import { demoClip, demoPoster } from '../siteLinks';
import { PerchedCat } from './PerchedCat';
import { Button } from './ui/button';

// Full-resolution stills used by the guides, About and social cards.
export const PRODUCT_STAGES = [
  { id: 'quick-launch', alt: english.launchAlt },
  { id: 'goal-canvas', alt: english.goalAlt },
  { id: 'jump-to', alt: english.jumpAlt },
  { id: 'pipeline-strategy', alt: english.pipelineAlt },
  { id: 'run-review', alt: english.reviewAlt },
] as const;
export type ProductShowcaseStage = typeof PRODUCT_STAGES[number];

interface DemoProps {
  id: string;
  label: string;
  description: string;
}

/** A GIF can't be paused by CSS. Only mount it while it's meant to play.
 * The poster and direct link also work on the unhydrated static site. */
export function Demo({ id, label, description }: DemoProps) {
  const t = useHomeText();
  const frame = useRef<HTMLElement>(null);
  const [visible, setVisible] = useState(false);
  const [enabled, setEnabled] = useState<boolean>();
  const [failed, setFailed] = useState(false);
  const opening = id === 'workspace';

  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const preference = () => setEnabled(!media.matches);
    preference();
    media.addEventListener('change', preference);

    const threshold = 0.15;
    let inView = !('IntersectionObserver' in window);
    const update = () => setVisible(inView && !document.hidden);
    const observer = inView ? null : new IntersectionObserver(([entry]) => {
      inView = entry.intersectionRatio >= threshold;
      update();
    }, { threshold });
    observer?.observe(frame.current!);
    update();
    document.addEventListener('visibilitychange', update);
    return () => {
      observer?.disconnect();
      document.removeEventListener('visibilitychange', update);
      media.removeEventListener('change', preference);
    };
  }, []);

  const playing = visible && enabled && !failed;
  const action = enabled ? t.stopDemo : t.playDemo;
  const expand = t.openImage.replace('{label}', label);
  return (
    <figure ref={frame} className="demo-window" data-theme="graphite" data-demo={id}>
      <figcaption className="demo-bar">
        <span className="demo-lights" aria-hidden="true"><i /><i /><i /></span>
        <span className="demo-label">{label}</span>
        <span className="demo-controls">
          {enabled !== undefined && !failed && (
            <Button variant="ghost" size="icon" className="demo-control"
              aria-label={action + ' · ' + label} title={action} onClick={() => setEnabled(!enabled)}>
              {enabled ? <Square size={12} fill="currentColor" /> : <Play size={14} fill="currentColor" />}
            </Button>
          )}
          <a href={demoClip(id)} className="demo-control" target="_blank" rel="noopener" aria-label={expand} title={expand}>
            <Maximize2 size={14} aria-hidden="true" />
          </a>
        </span>
      </figcaption>
      <div className="demo-screen">
        <img src={demoPoster(id)} width={opening ? 1220 : 800} height={opening ? 688 : 500}
          alt={description} loading={opening ? 'eager' : 'lazy'} />
        {playing && <img className="demo-motion" src={demoClip(id)} alt="" onError={() => setFailed(true)} />}
      </div>
    </figure>
  );
}

export function Tour() {
  const t = useHomeText();
  return (
    <section id="tour" className="home-tour" aria-label={t.demos}>
      <Demo id="workspace" label="Rodeo" description={t.workspaceAlt} />
      <PerchedCat className="window-cat" onPet={playCatSound} />
    </section>
  );
}
