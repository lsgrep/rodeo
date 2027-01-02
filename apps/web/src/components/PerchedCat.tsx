import React, { useEffect, useRef, useState } from 'react';
import { SittingCat, type CatPose } from './RanchAnimals';

/** ranch.css animates each one; helper sub-animations use `sub-*` names so only `cat-*` ends a turn. */
export const catMoves = ['swish', 'blink', 'look', 'flick', 'hop', 'groom', 'stretch', 'bat', 'nap', 'pet'] as const;
export type CatMove = (typeof catMoves)[number];

const idleDeck: readonly CatMove[] = [
  'look', 'swish', 'hop', 'groom', 'blink', 'bat', 'flick', 'hop', 'stretch', 'swish', 'look', 'nap',
];

function poseFor(move?: CatMove): CatPose {
  if (move === 'stretch' || move === 'groom' || move === 'bat' || move === 'nap' || move === 'pet') {
    return move;
  }
  return 'sit';
}

function nextHopSpot(current: number): number {
  const goHigh = current < 0.2 ? true : current > 0.8 ? false : Math.random() < 0.5;
  const step = 0.22 + Math.random() * 0.24;
  const target = goHigh ? Math.min(1, current + step) : Math.max(0, current - step);
  return Math.round(target * 100) / 100;
}

/** The cat on a ledge. It hops lightly between spots, grooms, stretches tall, bats over the edge, naps,
 * and reacts when you pet it — resting between finite moves so an open page stays idle. */
export function PerchedCat({ className, onPet }: { className: string; onPet?: () => void }) {
  const anchoredRight = className.includes('sidebar');
  const svgRef = useRef<SVGSVGElement>(null);
  const [move, setMove] = useState<CatMove>();
  const [turn, setTurn] = useState(0);
  const [spot, setSpot] = useState(0);
  const [fromSpot, setFromSpot] = useState(0);
  const [facingLeft, setFacingLeft] = useState(false);
  const lastMove = useRef<CatMove>('blink');

  function finishMove() {
    setFromSpot(spot);
    setMove(undefined);
    setTurn(t => t + 1);
  }

  function startMove(chosen: CatMove) {
    if (svgRef.current && svgRef.current.clientHeight === 0) return;
    lastMove.current = chosen;
    if (chosen === 'hop') {
      const target = nextHopSpot(spot);
      setFromSpot(spot);
      setSpot(target);
      setFacingLeft(anchoredRight ? target > spot : target < spot);
    }
    setMove(chosen);
  }

  // Fallback guard if a container query hides the SVG mid-animation so `animationend` never fires.
  useEffect(() => {
    if (!move) return;
    const limitMs = move === 'nap' ? 7400 : move === 'swish' ? 4800 : 4000;
    const guard = window.setTimeout(finishMove, limitMs);
    return () => window.clearTimeout(guard);
  }, [move, spot]);

  useEffect(() => {
    if (move) return;
    const media = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (media?.matches) return;

    const prev = lastMove.current;
    const pauseMs = turn === 0 ? 1200
      : prev === 'nap' ? 600
      : prev === 'hop' ? 850 + Math.random() * 800
      : 1500 + Math.random() * 2100;

    let timer = 0;
    const schedule = () => {
      window.clearTimeout(timer);
      if (document.hidden || media?.matches) return;
      timer = window.setTimeout(() => {
        let next: CatMove;
        if (turn === 0) {
          next = 'look';
        } else if (prev === 'nap') {
          next = 'stretch';
        } else if (prev === 'hop') {
          const arrivals: readonly CatMove[] = ['look', 'bat', 'groom', 'swish'];
          next = arrivals[Math.floor(Math.random() * arrivals.length)]!;
        } else {
          const pick = idleDeck[(turn + Math.floor(Math.random() * 3)) % idleDeck.length]!;
          next = pick === prev ? 'look' : pick;
        }
        startMove(next);
      }, pauseMs);
    };

    schedule();
    document.addEventListener('visibilitychange', schedule);
    media?.addEventListener?.('change', schedule);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', schedule);
      media?.removeEventListener?.('change', schedule);
    };
  }, [move, turn]);

  function handleAnimationEnd(event: React.AnimationEvent<HTMLDivElement>) {
    if (!event.animationName.startsWith('cat-')) return;
    finishMove();
  }

  function handlePet() {
    if (move === 'pet') return;
    onPet?.();
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    setFromSpot(spot);
    lastMove.current = 'pet';
    setMove('pet');
  }

  function handleHover() {
    if (move || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    startMove('look');
  }

  const activeStyle = (spot !== 0 || fromSpot !== 0 || move === 'hop')
    ? ({
        '--from': fromSpot,
        '--spot': spot,
      } as React.CSSProperties)
    : undefined;

  return (
    <div
      className={'perched-cat ' + className}
      data-move={move}
      style={activeStyle}
      onAnimationEnd={handleAnimationEnd}
      aria-hidden="true"
    >
      <svg ref={svgRef} viewBox="0 0 120 180" onMouseEnter={handleHover} onClick={handlePet}>
        <SittingCat
          transform="translate(60 119)"
          onEdge
          pose={poseFor(move)}
          dir={facingLeft ? -1 : 1}
        />
      </svg>
    </div>
  );
}
