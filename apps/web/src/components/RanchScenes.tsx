import React from 'react';
import { LandscapeDefs } from './HomeLandscape';
import { Cat, CatRider, Cow, Horse, LonghornBody, LonghornHead } from './RanchAnimals';
import { facePath, shadowPath, sidePath, type Numeral } from './RanchNumerals';

const width = 3200;
const center = width / 2;

// The drawing is far wider than any screen. Height alone sets its scale and the sides crop.
type SceneKind = 'home' | 'footer' | 404 | 403;

function Scene({ kind, children }: { kind: SceneKind; children: React.ReactNode }) {
  const className = kind === 403 ? 'closed-gate' : 'open-range';
  return (
    <svg className={'ranch-art ' + className} viewBox={`0 0 ${width} 640`} preserveAspectRatio="xMidYMax slice" aria-hidden="true">
      {/* The homepage hero already defines these gradients and shapes. */}
      {kind !== 'home' && <LandscapeDefs />}
      {(kind === 404 || kind === 403) && (
        <defs>
          {([0, 3, 4] as const).map(value => (
            <clipPath key={value} id={'numeral-' + value}><path id={'face-' + value} d={facePath(value)} /></clipPath>
          ))}
        </defs>
      )}
      {children}
    </svg>
  );
}

const Mirrored = ({ children }: { children: React.ReactNode }) => (
  <>
    {children}
    <g transform={`matrix(-1 0 0 1 ${width} 0)`}>{children}</g>
  </>
);

/** Two sheets of the same numeral. The front one sits lower, so every ledge keeps a lit edge. */
function Face({ value, ledge }: { value: Numeral; ledge: number }) {
  const face = '#face-' + value;
  return (
    <>
      <use href={face} fill="var(--ledge)" />
      <g clipPath={`url(#numeral-${value})`}>
        <use href={face} fill="var(--stone)" y={ledge} />
        <use href={face} fill="url(#strata)" />
      </g>
    </>
  );
}

/** A sandstone numeral. Its inner walls and its shadow both follow the sun behind the zero. */
function Monument({ value, x, children }: { value: Numeral; x: number; children?: React.ReactNode }) {
  const sun = [-x, 156] as const;
  return (
    <g transform={`translate(${center + x * 0.9} 420) scale(.9)`}>
      <path className="ranch-shadow" fill="var(--shade)" d={shadowPath(value, sun, 0.0062, 46)} />
      <path fill="var(--glow)" d={sidePath(value, sun, 0.88)} />
      <Face value={value} ledge={9} />
      {children}
    </g>
  );
}

const Mesas = () => (
  <>
    <path fill="var(--far)" d="M0 322l210-16 40-46 24-4 14-34 120-3 16 36 40 8 30 40 180 24 90-10 34-62 22-6 10-44 34-2 8 22 90-3 12 40 44 14 40 46 170 14h744l150-20 50-46 40-6 16-52 20-3 6-30 30 1 7 30 54 5 20 58 60 12 60 44 150 12 60-40 26-54 160-6 22 52 80 44 217 14v110H0Z" />
    <path fill="var(--mid)" d="M0 352l300-14 90 14 60-22 150-4 40 24 160 18 190-10 200 26h820l180-26 110-6 50-26 130 4 34 26 190 10 160-20 336 14v80H0Z" />
  </>
);

/** The page color begins here, so the animals and cacti are cut from the page itself. */
const Foreground = () => (
  <g fill="var(--foreground)">
    <path d="M0 556l200 8 260 4 300 9 240 1 180 5 320-2 240 5 300-5 200 2 280-9 260-5 420-9v120H0Z" />
    <use href="#saguaro" transform="translate(712 580) scale(1.9)" />
    <use href="#saguaro" transform="translate(786 582) scale(-.6 .6)" />
    <use href="#saguaro" transform="translate(2482 578) scale(-1.5 1.5)" />
    <use href="#yucca" transform="translate(1236 586)" />
    <use href="#yucca" transform="translate(1272 588) scale(.55)" />
    <use href="#yucca" transform="translate(1958 586) scale(1.2)" />
    <use href="#yucca" transform="translate(2420 580) scale(.9)" />
  </g>
);

const tumbleweed = 'M-21 4c0-15 13-26 28-22s19 21 8 31-36 6-36-9ZM-15-13c11-9 29-6 33 8s-9 27-22 25-21-22-11-33ZM-23-3c13-7 33-4 43 9M-13 18c0-17 9-31 25-34M-7-21c-7 13-4 32 11 41M5-23c10 11 13 28 4 43M-19 11c10-13 24-19 39-14';

export function FooterRange({ hasHero = false }: { hasHero?: boolean }) {
  return <div className="ranch-stage footer-range"><OpenRange kind={hasHero ? 'home' : 'footer'} /></div>;
}

export function OpenRange({ kind }: { kind: Exclude<SceneKind, 403> }) {
  return (
    <Scene kind={kind}>
      <path fill="url(#sky)" d="M0 0h3200v400H0z" />
      <g className="ranch-distance">
        <g fill="var(--cloud)">
          <path d="M640 118l92-7 34-9 70 2 22 7 96 3-40 5zm300 62 60-4 30-7h34l18 5 70 3-44 3zm1120-46 78-5 30-8 58 2 14 7 60 2-46 4zm300 52 70-6 26-8 46-1 16 6 70 4-50 4z" />
          <path d="M700 134l190-4-130 6zm1430 18 150-5-86 7zm250 50 120-5 60 5z" />
        </g>
        <g className="ranch-sun">
          <circle cx={center} cy="276" r="68" fill="url(#sun)" />
          <path fill="var(--bg-canvas)" opacity=".85" d="M1528 292l144-2v3zm4 13 136-3v5zm9 13 118-3v7z" />
        </g>
        <use className="ranch-birds" href="#flock" x="1968" y="60" fill="var(--land-shadow)" />
        <Mesas />
        <path fill="var(--plain)" d="M-1600 384h2200l700-2 700 1 600-3h2200v900h-6400z" />
        {kind === 404 && (
          <>
            <Monument value={4} x={-335} />
            <Monument value={4} x={335} />
            <Monument value={0} x={0}>
              {/* The cat's shadow lies in the patch of light from the zero, ears toward you. */}
              <path className="ranch-shadow" fill="var(--shade)" d="M-33 16-30 27-21 37-12 43-11 46-20 50-25 56-24 62-26 81-10 68 10 68 25 81 24 62 25 56 20 50 11 46 12 43 21 37 30 27 33 16Z" />
              <g transform="translate(0 -63)"><Cat /></g>
            </Monument>
          </>
        )}
        <g fill="var(--shade)">
          <use href="#yucca" transform="translate(1130 446) scale(.42)" />
          <use href="#yucca" transform="translate(1764 452) scale(.4)" />
          <use href="#yucca" transform="translate(2076 440) scale(.36)" />
        </g>
      </g>
      <g className="ranch-horse"><Horse />{kind !== 404 && <CatRider />}</g>
      <g className="ranch-cow"><Cow /></g>
      <Foreground />
      <g className="ranch-tumbleweed">
        <path fill="none" stroke="var(--foreground)" strokeWidth="2.2" strokeLinecap="round" d={tumbleweed} />
      </g>
    </Scene>
  );
}

const stars = [
  [596, 90], [668, 214], [742, 62], [820, 150], [884, 40], [936, 188], [1010, 96], [1064, 30], [1118, 172], [1176, 78], [1226, 216], [1278, 40],
  [1388, 50], [1490, 34], [1622, 44], [1748, 30], [1826, 58], [1926, 44], [1972, 176], [2030, 92], [2088, 208], [2142, 38], [2206, 130], [2268, 70], [2330, 196], [2402, 48], [2476, 140], [2560, 84],
];
// Three sizes, and each size twinkles on its own beat.
const starPath = (size: number) => stars.filter((_, i) => i % 3 === size)
  .map(([x, y]) => {
    const long = 3 + size * 2, short = 1 + size * 0.4;
    return `M${x} ${y - long}l${short} ${long - short} ${long - short} ${short} ${short - long} ${short} ${-short} ${long - short} ${-short} ${short - long} ${short - long} ${-short} ${long - short} ${-short}Z`;
  }).join('');

const sign = [
  { value: 4, x: -156, links: [6, 62] },
  { value: 0, x: 0, links: [-46, 50] },
  { value: 3, x: 142, links: [-44, 50] },
] as const;

/** 403: the gate is locked, the moon is up and the whole herd has noticed you. */
export function ClosedGate() {
  return (
    <Scene kind={403}>
      <defs>
        <linearGradient id="night" x2="0" y2="1">
          <stop stopColor="var(--night)" />
          <stop offset="1" stopColor="var(--horizon)" />
        </linearGradient>
        <radialGradient id="moonlight">
          <stop stopColor="var(--moon)" stopOpacity=".26" />
          <stop offset="1" stopColor="var(--moon)" stopOpacity="0" />
        </radialGradient>
      </defs>
      <path fill="url(#night)" d="M0 0h3200v400H0z" />
      <g fill="var(--moon)">
        {[0, 1, 2].map(i => <path key={i} className="ranch-stars" d={starPath(i)} />)}
      </g>
      <g className="ranch-gate">
        <circle cx={center} cy="210" r="210" fill="url(#moonlight)" />
        <circle cx={center} cy="210" r="37" fill="var(--moon)" />
        <Mesas />
        <path fill="var(--plain)" d="M0 392l600-6 700 4 400-2 700-2 800 4v250H0Z" />
        <path fill="var(--trail)" d="M1588 389h22l170 201h-370Z" />
        <g className="ranch-cow"><Cow /></g>
        <g className="ranch-bull"><LonghornBody /></g>
        <Sign />
        <Fence />
        <g className="ranch-bull"><LonghornHead /></g>
        <g className="ranch-horse"><Horse /></g>
      </g>
      <Foreground />
    </Scene>
  );
}

/** Iron numerals on short chains. Each one swings from its own hook. The cat rides along and the moon stays put. */
const Sign = () => sign.map(({ value, x, links }) => (
  <g key={value} className="ranch-sign" style={{ transformOrigin: `${center + x}px 100px` }}>
    <g transform={`translate(${center + x} 300) scale(.5)`}>
      <path stroke="var(--timber)" strokeWidth="8" strokeDasharray="13 5" d={links.map(link => `M${link}-420v86`).join('')} />
      <path fill="var(--glow)" d={sidePath(value, [-x * 2, 180], 0.95)} />
      <Face value={value} ledge={10} />
      {value === 0 && <g transform="translate(0 -60) scale(1.6)"><Cat facing /></g>}
    </g>
  </g>
));

function Fence() {
  return (
    <g fill="var(--timber)">
      <Mirrored>
        <path d="M0 466l420 5 400-5 484 4v11l-484-4-400 5-420-5ZM0 510l420-4 400 5 484-3v11l-484 3-400-5-420 4ZM0 552l420 4 400-4 484 3v11l-484-3-400 4-420-4Z" />
        {[1150, 986, 822, 658, 494, 330, 166].map(x => <path key={x} d={`M${x} 446l5-8 14 1 5 9 2 150h-28Z`} />)}
        <path d="M1302 88l9-16 18 1 7 15-2 512h-34ZM1334 160v-17l31-32h17Z" />
        <path d="M1338 446l259 5v11l-259-4zM1338 476l259 2v9l-259-2zM1338 506l259-1v9l-259 1zM1338 536l259-2v10l-259 1zM1338 566l259-2v10l-259 2zM1346 446h11v130h-11zM1585 450h11v124h-11zM1354 572l231-122v11l-231 122Z" />
      </Mirrored>
      <path d="M1258 92l10-9 332-4 332 4 10 11-5 18-337-4-337 4Z" />
      <g className="ranch-lock">
        <path fill="none" stroke="var(--glow)" strokeWidth="4" strokeDasharray="7 3" d="M1580 512q20 13 40 0" />
        <path fill="none" stroke="var(--glow)" strokeWidth="4" d="M1592 530v-7a8 8 0 0 1 16 0v7" />
        <path fill="var(--moon)" d="M1584 530h32l2 24-6 5h-24l-6-5Z" />
        <path fill="var(--plain)" d="M1600 537l4 4-2 4 2 8h-8l2-8-2-4Z" />
      </g>
    </g>
  );
}
