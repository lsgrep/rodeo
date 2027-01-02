import React from 'react';

export function LandscapeDefs() {
  return (
    <defs>
      <linearGradient id="sky" x2="0" y2="1">
        <stop stopColor="var(--accent)" stopOpacity="0" />
        <stop offset=".78" stopColor="var(--accent)" stopOpacity=".16" />
      </linearGradient>
      <linearGradient id="sun" x2="0" y2="1">
        <stop stopColor="var(--sun)" />
        <stop offset="1" stopColor="var(--accent)" />
      </linearGradient>
      <pattern id="strata" width="40" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(-9)">
        <path d="M0 0h40" stroke="var(--land-shadow)" opacity=".3" strokeWidth="1.5" />
      </pattern>
      <path id="saguaro" d="M-6 0l-1-44q-18-1-20-14l-1-28c0-6 8-7 9-1l2 25q1 6 10 6l1-58c0-10 12-10 12 0l1 40q10 0 11-9l1-14c0-7 9-7 9 0l-1 19q-2 15-20 16L6 0Z" />
      <path id="yucca" d="M-12 0l-9-6 13 3-13-15 17 13-6-19L0-8l3-24 2 23 13-17-10 21 18-10L11 0Z" />
      <path id="flock" d="M0 0q10-2 15 6 3-9 16-12-13 5-15 16Q10 1 0 0m36 21q7-3 13 1 3-5 10-6-7 3-9 9-6-5-14-4m-57 5q6 0 10 4 2-5 9-6-7 3-9 9-4-5-10-7" />
    </defs>
  );
}

/** The hills frame the recording, with the open valley kept clear for the headline. */
export function Landscape() {
  return (
    <svg className="home-landscape" viewBox="0 0 1600 440" preserveAspectRatio="none" aria-hidden="true">
      <LandscapeDefs />

      <path fill="url(#sky)" d="M0 0h1600v360H0z" />
      <circle cx="1309" cy="150" r="77" fill="url(#sun)" />
      <path fill="var(--bg-canvas)" opacity=".85" d="M1200 167l210-2v3zm6 11 199-3v4zm4 11 193-4v6zm10 12 175-5v8zm9 13 148-6v10z" />
      <g fill="var(--cloud)">
        <path d="M0 72l77-7 27-8 63 2 18 7 75 3-30 4zm219 39 53-4 24-7h26l15 5 60 3-38 2zm901 4 63-5 22-7 42 3 8 5 36 2zm262-26 60-7 22-8 37-1 12 6 58 4-41 4z" />
        <path d="M55 86l157-3-112 5zm242 34 121-4-83 5zm1086-22 90-4 111 3zm-280 28 133-5-70 6z" />
      </g>
      <use href="#flock" x="339" y="49" fill="var(--land-shadow)" />
      <use href="#flock" transform="translate(1181 153) scale(.6)" fill="var(--land-shadow)" />

      <path fill="var(--far)" d="M0 210l103-34 84 18 68 7 42-11 28-28 8-3 5-29 36-1 5 18 12 7 6 21 47 31 26 3 84 36 122 24 45-6 72 10 94-12 40 4 159-20 61-27 60-14 39-29 8-30 11 1 2 22 18 19 31 4 17 9 52 9 27-31 65-33 48-9 89 21 41 26 65-2v204H0Z" />
      <path fill="var(--mid)" d="M0 199l139 5 86-21 64 32 54 3 53-4 38 14 63 8 36 16 70 10 34 12 198 14 207-13 39-19 41-8 21-14 9-20 10-2 3-12 28-2 8 17 18 6 58 4 21-16 26-5 14-19 17-3 23 1 11 15 84 6 51-26 89 10v208H0Z" />

      {/* Cut sandstone on both sides, with sunlit ledges and shaded faces. */}
      <path fill="var(--rock)" d="M0 123l59 9 18 24 25 5 20-14 7-27 15-2 6-31 25-1 10 8 45-2 8 7 25 1 5 48 8 1 10 40 24 22 12 15 43 16 25 2 67 24 106 28H0Z" />
      <path fill="var(--land-shadow)" d="M0 124l58 8 18 25 27 5 20-13 7-27 14-4 7-30 25-2 10 8 31-1-9 11-4 59-8 5-2 17-16 12-18 4-22 28-53 2-85-4Z" />
      <path fill="url(#strata)" d="M0 119l96 47 49-35 20-32 57-6 8 49 22 20 7 34 36 26 63 24-162 26L0 236Z" />
      <path fill="var(--lit)" d="M207 100l24-5-6 36-2-24zm31 8 21-4 4 45-7 2-1-37-9-1-1 25zm-22 58 33-8-2 6-16-1zm45-10 9 1 11 36-12-11-3-17zm-22 26 10-1-4 18 10 11-19-7zm-52 20 27-8-8 9-29 7zm77 10 26-2 25 18-27-10zm-95 12 57-11-26 9z" />
      <path fill="var(--rock)" d="M1057 302l121-40 55-9 37-14 67-36 22-22 9-31 17-4 6-18 4-25 10-1 2-14 30-3 5 6 27 1 5 36 8 12 4 31 19 13 23-9 8-28 23-4 5-27 36-7v206Z" />
      <path fill="var(--land-shadow)" d="M1432 93l29-1 8 5 5 35 9 7 4 31 21 13 20-8 9-28 22-5 5-25 36-7v156l-84-18-27-20-36-6-21-21-15-5 11-27-9-5 6-24Z" />
      <path fill="url(#strata)" d="M1301 232l83-67 19-57 29-9 34 82 107 18 27 65-183-3Z" />
      <path fill="var(--lit)" d="M1397 108l23-3-16 9-6 25-7 2zm23 18 3-11-4 44-10 17 6-29zm-43 26 13-3-9 8-9 22-10 6zm-27 46 34-16-10 11-36 13zm55 7 13-25-4 24 6 7zm-97 20 39-12 38-6-46 13zm244-73 10-6-5 13-15 10z" />

      <path fill="var(--near)" d="M0 194l42 8 25 18 57 8 45 28 42 3 67 22 78-4 77 25 204 24 294-3 264-25 36-11 108-8 35-16 51-12 66-3 47-19 62-12v223H0Z" />
      <g fill="var(--foreground)">
        <use href="#saguaro" transform="translate(91 307) scale(1.28)" />
        <use href="#saguaro" transform="translate(161 315) scale(.42)" />
        <use href="#saguaro" transform="translate(1481 315) scale(-.83 .83)" />
        <use href="#saguaro" transform="translate(1541 305) scale(-.45 .45)" />
        <use href="#yucca" transform="translate(30 283) scale(1.3)" />
        <use href="#yucca" transform="translate(124 308) scale(.8)" />
        <use href="#yucca" transform="translate(1578 295) scale(1.25)" />
        <use href="#yucca" transform="translate(1433 324) scale(.72)" />
        <path d="M0 275l34 3 13 8 33 5 29 9 43 7 59 15 170 18 828 2 171-19 70-6 34-14 68-10 25-11 23-3v161H0Z" />
      </g>
    </svg>
  );
}
