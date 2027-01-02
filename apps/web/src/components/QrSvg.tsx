import React, { useMemo } from 'react';
import { encodeQR } from '@rodeo/protocol';

export function QrSvg({ value, size = 168, label }: { value: string; size?: number; label: string }) {
  const { viewBoxSize, pathData } = useMemo(() => {
    const matrix = encodeQR(value);
    const quiet = 2;
    const total = matrix.length + quiet * 2;
    const segments: string[] = [];
    for (let r = 0; r < matrix.length; r++) {
      const row = matrix[r]!;
      for (let c = 0; c < row.length; c++) {
        if (row[c]) {
          segments.push(`M${c + quiet},${r + quiet}h1v1h-1z`);
        }
      }
    }
    return { viewBoxSize: total, pathData: segments.join('') };
  }, [value]);

  return (
    <svg
      className="rodeo-qr-svg"
      width={size}
      height={size}
      viewBox={`0 0 ${viewBoxSize} ${viewBoxSize}`}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
    >
      <rect className="rodeo-qr-bg" width={viewBoxSize} height={viewBoxSize} />
      <path className="rodeo-qr-fg" d={pathData} />
    </svg>
  );
}
