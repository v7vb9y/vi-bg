export type Fit = 'cover' | 'contain';

export interface EffectParameters {
  blur: number;
  fringe: number;
  contrast: number;
  lift: number;
  saturation: number;
  iridescence: number;
  scale: number;
  speed: number;
}

export interface EffectStages {
  blur: boolean;
  fringe: boolean;
  grade: boolean;
  iridescence: boolean;
}

export interface RenderOptions {
  intensity?: number;
  fit?: Fit;
  timeSeconds?: number;
  parameters?: Partial<EffectParameters>;
  stages?: Partial<EffectStages>;
}

export interface RenderResolution {
  /** Maximum output pixels per CSS pixel, before the resolution scale. */
  maxDpr?: number;
  /** Output pixel budget, subject to the renderer's hardware and safety limits. */
  maxPixels?: number;
  /** Fraction of the pixel ratio permitted by the viewport and pixel budget. */
  scale?: number;
}

export const DEFAULT_PHASE = 0;
export const DEFAULT_MAX_PIXELS = 8_294_400;

export const DEFAULT_PARAMETERS: Readonly<EffectParameters> = Object.freeze({
  blur: 0.018,
  fringe: 0.022,
  contrast: 0.82,
  lift: 0.07,
  saturation: 0.9,
  iridescence: 0.29,
  scale: 1,
  speed: 1,
});

export const DEFAULT_STAGES: Readonly<EffectStages> = Object.freeze({
  blur: true,
  fringe: true,
  grade: true,
  iridescence: true,
});

export const DEFAULT_PRESET = Object.freeze({
  intensity: 1,
  fit: 'cover',
  timeSeconds: DEFAULT_PHASE,
  parameters: DEFAULT_PARAMETERS,
  stages: DEFAULT_STAGES,
} satisfies RenderOptions);

export function bounded(value: number | undefined, fallback: number, min: number, max: number) {
  return value === undefined || !Number.isFinite(value) ? fallback : Math.min(max, Math.max(min, value));
}
