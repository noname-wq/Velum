import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Text colours against the surfaces they are shown on, as WCAG 2.2 AA asks: 4.5:1. The end-to-end
// checks (`tests/e2e/accessibility.spec.ts`) see only what a page happens to show; this covers every pair.
type Oklch = [number, number, number];

/** Relative luminance of an `oklch()` colour, through sRGB as the browser shows it. */
function luminance([L, C, h]: Oklch): number {
  const a = C * Math.cos((h * Math.PI) / 180);
  const b = C * Math.sin((h * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const clip = (x: number) => Math.min(1, Math.max(0, x));
  return (
    0.2126 * clip(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s) +
    0.7152 * clip(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s) +
    0.0722 * clip(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
  );
}

function contrast(x: Oklch, y: Oklch): number {
  const [lo, hi] = [luminance(x), luminance(y)].sort((p, q) => p - q) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const css = readFileSync('src/ui/tokens.css', 'utf8');
const [lightCss, darkCss] = css.split(":root[data-theme='dark']") as [string, string];
function tokens(...parts: string[]): (name: string) => Oklch {
  const values = new Map(parts.flatMap((p) => [...p.matchAll(/--v-([\w-]+): ([^;]+);/g)].map((m) => [m[1]!, m[2]!] as const)));
  const read = (name: string): Oklch => {
    const value = values.get(name)!;
    const alias = /^var\(--v-([\w-]+)\)$/.exec(value);
    return alias ? read(alias[1]!) : (/^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/.exec(value)!.slice(1).map(Number) as Oklch);
  };
  return read;
}

const PAIRS: Record<string, string[]> = {
  fg: ['bg', 'surface', 'surface-2', 'surface-3', 'brand-soft'],
  muted: ['bg', 'surface', 'surface-2', 'surface-3', 'brand-soft'],
  subtle: ['bg', 'surface', 'surface-2', 'surface-3'],
  brand: ['bg', 'surface', 'surface-2'],
  'brand-strong': ['surface', 'surface-2', 'brand-soft'],
  'on-brand': ['brand', 'brand-strong', 'off-text'],
  'ok-text': ['surface', 'surface-2', 'ok-soft'],
  'warn-text': ['surface', 'surface-2', 'warn-soft'],
  'off-text': ['surface', 'surface-2', 'off-soft'],
};

describe.each([
  ['light', tokens(lightCss)],
  ['dark', tokens(lightCss, darkCss)],
] as const)('text contrast, %s', (_theme, color) => {
  it.each(Object.entries(PAIRS))('%s', (text, surfaces) => {
    for (const s of surfaces) expect(contrast(color(text), color(s)), `${text} on ${s}`).toBeGreaterThanOrEqual(4.5);
  });
});
