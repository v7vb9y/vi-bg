import type { RenderOptions, RenderResolution } from './settings.js';

export interface ViBgResolution extends Omit<RenderResolution, 'scale'> {
  /** Reduce backing resolution if animated frames are repeatedly slow. Default: true. */
  adaptive?: boolean;
}

export type ViBgStatus = 'loading' | 'ready' | 'fallback' | 'image-error';

export interface ViBgProps extends RenderOptions {
  src: string;
  alt?: string;
  animated?: boolean;
  resolution?: ViBgResolution;
  onStatusChange?: (status: ViBgStatus) => void;
}
