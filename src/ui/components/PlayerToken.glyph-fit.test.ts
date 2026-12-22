// @vitest-environment jsdom

import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import PlayerToken from './PlayerToken.vue';

type Point = readonly [number, number];

function polygon(d: string): Point[] | null {
  if (/[^MLZ\d.\s-]/.test(d)) return null;
  const nums = d.replace(/[MLZ]/g, ' ').trim().split(/\s+/).map(Number);
  const points: Point[] = [];
  for (let i = 0; i < nums.length; i += 2) points.push([nums[i], nums[i + 1]]);
  return points;
}

function inside([x, y]: Point, poly: Point[]): boolean {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

function digitOutline(size: number, fontPx: number, topPercent: number): Point[] {
  const toShape = (px: number) => ((px - 1) / (size - 2)) * 100;
  const cx = size / 2;
  const cy = (topPercent / 100) * size;
  const halfW = fontPx * 0.3;
  const halfH = fontPx * 0.36;
  const steps = 20;
  const out: Point[] = [];
  for (let k = 0; k <= steps; k++) {
    const x = cx - halfW + (2 * halfW * k) / steps;
    const y = cy - halfH + (2 * halfH * k) / steps;
    out.push([toShape(x), toShape(cy - halfH)], [toShape(x), toShape(cy + halfH)]);
    out.push([toShape(cx - halfW), toShape(y)], [toShape(cx + halfW), toShape(y)]);
  }
  return out;
}

describe('PlayerToken glyph fit', () => {
  it.each([28, 38])(
    'keeps a single bold digit (about 0.6em wide, 0.72em tall) inside every polygon shape at %ipx (#2148)',
    (size) => {
      const curved: string[] = [];
      for (let seat = 1; seat <= 13; seat++) {
        const tok = mount(PlayerToken, { props: { name: `Seat ${seat}`, seat, glyph: '2', size } }).find('.tok');
        const shape = tok.classes().find(c => c.startsWith('sh-'))!;
        const poly = polygon(tok.find('.shape path').attributes('d')!);
        if (!poly) {
          curved.push(shape);
          continue;
        }
        const fontPx = Number((tok.element as HTMLElement).style.fontSize.match(/(\d+)px/)![1]);
        const top = parseFloat((tok.find('.ini').element as HTMLElement).style.top);
        const outside = digitOutline(size, fontPx, top).filter(p => !inside(p, poly));
        expect(outside, `seat ${seat} (${shape}) digit pokes outside its shape`).toEqual([]);
      }
      expect(curved, 'only the convex circle and rounded square may go unchecked').toEqual(['sh-circle', 'sh-square']);
    },
  );
});
