export const artTitle = 'How cities make room for rain';
export const answer =
  'Parks, porous streets and planted roofs hold rain where it falls. That slows the rush into drains while giving neighborhoods more usable green space.';
export const follow =
  'A sunken park can store runoff during a storm and serve as a playground on a dry day.';
export function Landscape() {
  return (
    <svg
      className="landscape"
      viewBox="0 0 600 200"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
    >
      <defs>
        <pattern
          id="rain"
          width={9}
          height={18}
          patternTransform="rotate(23)"
          patternUnits="userSpaceOnUse"
        >
          <path d="M2 3v7" stroke="#faf2cf" strokeWidth="1" opacity=".6" />
        </pattern>
      </defs>
      <rect width={600} height={200} fill="#bad4ca" />
      <circle cx={425} cy={65} r={46} fill="#f5c17c" />
      <path d="M0 78 Q85 2 208 71 T430 72 T630 35 V200 H0" fill="#87ab99" />
      <path d="M0 75 C120 113 194 0 341 88 S523 98 610 53 V200 H0" fill="#547c71" />
      {Array.from({ length: 20 }, (_, i) => (
        <g
          key={i}
          transform={'translate(' + (i * 29 + 6) + ' ' + (69 + Math.round(23 * Math.sin(i * 7.1))) + ')'}
        >
          <path d="M0 82V4l14-4 12 6v76" fill={['#c59460', '#f7d8ac', '#e4b68b', '#dae1c2'][i % 4]} />
          <path d="M14 0l12 6v75H14" fill="#152f32" opacity=".25" />
          <path d="M4 13v44 M9 13v44 M19 13v44" stroke="#3c6257" strokeWidth="2" strokeDasharray="4 5" />
        </g>
      ))}
      <path fill="#1d5048" d="M0 90 Q170 148 275 115 T600 106 V200H0" />
      <path fill="#acbc73" d="M0 134 Q109 89 286 143 T600 115 V200H0" />
      <path fill="#508d78" d="M0 160 C170 140 210 203 393 152 S513 143 610 144V200H0" />
      <path
        fill="#cce5d4"
        d="M600 162 Q400 152 330 180 T120 164 Q230 200 265 200H490 Q423 173 600 162"
      />
      {[10, 38, 60, 95, 156, 198, 231, 385, 425, 465, 499, 540, 565, 591].map((x, i) => (
        <g
          key={x}
          transform={
            'translate(' + x + ' ' + (130 + (i % 4) * 11) + ') scale(' + ((i % 3) + 3) / 4 + ')'
          }
        >
          <ellipse cx="0" cy="-23" rx="11" ry="26" fill={i % 2 ? '#285949' : '#123d39'} />
          <path d="M0 10v-37" stroke="#e9bf80" />
        </g>
      ))}
      <rect width="600" height="200" fill="url(#rain)" />
    </svg>
  );
}
