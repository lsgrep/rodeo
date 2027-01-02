import React from 'react';

type Point = readonly [x: number, y: number];

// Each numeral stands on y = 0, centered on x = 0, with y up. Outlines run clockwise and holes run
// the other way, so the solid side of every edge is known.
const numerals = {
  0: [
    [[-110, 0], [-122, 40], [-127, 44], [-143, 92], [-151, 158], [-145, 228], [-128, 288], [-121, 294], [-92, 336], [-42, 345], [44, 342], [98, 326], [130, 284], [146, 224], [152, 218], [151, 150], [143, 88], [137, 82], [121, 38], [112, 0]],
    [[0, 296], [-45, 284], [-74, 242], [-82, 184], [-76, 126], [-54, 82], [-20, 62], [18, 62], [54, 82], [76, 126], [82, 186], [72, 242], [44, 284]],
  ],
  3: [
    [[-112, 300], [-88, 334], [-42, 346], [48, 344], [96, 322], [116, 280], [114, 232], [92, 196], [74, 182], [100, 160], [122, 118], [120, 66], [96, 22], [46, 0], [-46, 0], [-94, 14], [-120, 50], [-118, 88], [-58, 96], [-50, 72], [-18, 60], [24, 62], [46, 80], [48, 112], [30, 136], [-4, 146], [-38, 146], [-38, 206], [-2, 206], [28, 218], [40, 242], [36, 268], [14, 284], [-22, 286], [-48, 276], [-58, 252], [-116, 262]],
  ],
  4: [
    [[-8, 0], [0, 38], [4, 78], [-90, 80], [-132, 84], [-146, 100], [-140, 138], [-116, 176], [-110, 180], [-84, 226], [-50, 284], [-44, 288], [-18, 332], [4, 344], [80, 338], [92, 326], [93, 300], [87, 296], [88, 232], [94, 228], [92, 150], [138, 146], [147, 130], [145, 94], [133, 80], [92, 78], [96, 44], [102, 40], [106, 0]],
    [[2, 252], [-36, 196], [-64, 148], [2, 146], [4, 200]],
  ],
} satisfies Record<number, Point[][]>;

export type Numeral = keyof typeof numerals;

const round = (n: number) => Math.round(n * 10) / 10;
const toPath = (points: Point[]) => 'M' + points.map(([x, y]) => round(x) + ' ' + round(-y)).join('L') + 'Z';
const outline = (value: Numeral, place: (point: Point) => Point = point => point) =>
  (numerals[value] as Point[][]).map(contour => toPath(contour.map(place))).join('');

/** The flat face of a numeral. */
export const facePath = (value: Numeral) => outline(value);

/** The sides that face the light, receding toward it. The front face hides the rest. */
export function sidePath(value: Numeral, light: Point, depth: number) {
  const recede = ([x, y]: Point): Point => [light[0] + (x - light[0]) * depth, light[1] + (y - light[1]) * depth];
  return (numerals[value] as Point[][]).flatMap(contour => contour.map((a, i) => {
    const b = contour[(i + 1) % contour.length];
    const facesLight = (b[0] - a[0]) * (light[1] - a[1]) - (b[1] - a[1]) * (light[0] - a[0]) > 0;
    return facesLight ? toPath([a, b, recede(b), recede(a)]) : '';
  })).join('');
}

/** The shadow a numeral throws toward the viewer. It widens as it gets closer. */
export function shadowPath(value: Numeral, light: Point, reach: number, drop: number) {
  return outline(value, ([x, y]) => {
    const near = 1 + reach * y;
    return [light[0] + (x - light[0]) * near, -drop * (near - 1)];
  });
}
