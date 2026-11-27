# VI-bg

VI-bg is a procedural image post-processing library inspired by the pause-menu visuals of GTA VI. It runs on WebGL 2 and combines Gaussian blur, chromatic aberration, tone adjustment, and animated iridescence. The renderer has zero runtime dependencies.

## Install

```sh
npm install vi-bg
```

| Entry point | Use |
| --- | --- |
| `vi-bg` | Framework-agnostic ES modules, renderer, preset, and types |
| `vi-bg/svelte` | Svelte 5 component and its types. Install `svelte@^5` in the host project. |

TypeScript consumers can use `moduleResolution: "Bundler"`, `"Node16"`, or `"NodeNext"`. The core can be imported on the server. Create a renderer after the DOM canvas is available. The Svelte entry supports SSR through Svelte's compiler and initializes WebGL on mount.

## Vanilla JavaScript

```html
<canvas id="preview" style="display: block; width: 100%; aspect-ratio: 16 / 9"></canvas>
```

```js
import { createViBgRenderer } from 'vi-bg';

const canvas = document.querySelector('#preview');
const image = new Image();
image.src = '/photo.jpg';
await image.decode();

const renderer = createViBgRenderer(canvas, {
  onStatusChange(status) {
    if (status === 'ready') draw(); // The WebGL context was restored.
  },
});
renderer.setSource(image);

function draw() {
  renderer.resize(canvas.clientWidth, canvas.clientHeight, window.devicePixelRatio);
  renderer.render({ intensity: 1, fit: 'cover', timeSeconds: 0 });
}

const size = new ResizeObserver(draw);
size.observe(canvas);
draw();

// When removing the canvas:
// size.disconnect();
// renderer.dispose();
```

Keep the canvas CSS dimensions independent of its backing buffer dimensions. Call `draw` on changes to parameters, source, or DPR. To animate, pass successive values of `timeSeconds` from your frame loop. You can stop that loop with `IntersectionObserver` or the Page Visibility API.

### Core API

| API | Behavior |
| --- | --- |
| `createViBgRenderer(canvas, options?)` | Creates one renderer for an `HTMLCanvasElement`. Throws if WebGL 2 is unavailable or the canvas already belongs to an active renderer. Independent canvases can render concurrently. |
| `setSource(image)` | Uploads a decoded `HTMLImageElement`, `ImageBitmap`, or populated `HTMLCanvasElement`. Call it again after changing a source canvas. Keep the source valid until replacement or disposal so it can be uploaded after context restoration. |
| `resize(width, height, dpr = 1, resolution?)` | Sets the buffer from CSS pixels and DPR. `RenderResolution` accepts `maxDpr`, `maxPixels`, and `scale` (0.1–1). The device and the default 8,294,400-pixel budget also bound the result. |
| `render(options?)` | Draws one frame and returns `true`, or returns `false` when it cannot draw, including after disposal, during context loss, or at zero size. |
| `dispose()` | Releases GPU objects and event listeners. Safe to call repeatedly. |

`RendererOptions.onStatusChange` reports `lost`, `ready` after successful restoration, or `error` if restoration fails. Source assignment and resizing can be queued while a context is lost. If you pass an `ImageBitmap`, close it after replacing the source or disposing the renderer. Use CORS-enabled image URLs and set `image.crossOrigin` before assigning a cross-origin `src`.

## Svelte 5

```svelte
<script lang="ts">
  import { ViBg } from 'vi-bg/svelte';
  import type { ViBgResolution } from 'vi-bg/svelte';

  const resolution: ViBgResolution = { maxDpr: 2 };
</script>

<div style="width: 100%; aspect-ratio: 16 / 9">
  <ViBg src="/photo.jpg" alt="City street" animated {resolution} />
</div>
```

The component fills its parent. Give the parent an explicit height or aspect ratio. During SSR and when WebGL or CORS prevents processing, the component can display the source image with the requested fit.

- `src` is required. `alt` defaults to an empty string.
- `animated` defaults to `false`. When enabled, it pauses while the component is outside the viewport or the document is hidden and resumes from the saved phase.
- A supplied `timeSeconds` drives the phase explicitly and disables the internal animation loop.
- `resolution` accepts `maxDpr`, `maxPixels`, and `adaptive`. Animated rendering can lower its backing resolution under sustained load and recover as frame times improve. Static frames use the full resolution permitted by the limits. Set `adaptive: false` for a fixed render scale.
- `onStatusChange` receives `loading`, `ready`, `fallback`, or `image-error`. `intensity={0}` displays the original directly.
- `ViBgProps`, `ViBgResolution`, and `ViBgStatus` are exported types.

## Render options and preset

`DEFAULT_PRESET` is the calibrated, immutable preset. `DEFAULT_PARAMETERS`, `DEFAULT_STAGES`, `DEFAULT_PHASE`, and `DEFAULT_MAX_PIXELS` are available individually. Override just the options you need.

- `intensity` is 0–1 and defaults to 1.
- `fit` is `cover` by default or `contain` with transparent margins.
- `timeSeconds` selects a deterministic phase in the 0–86,400 second range and defaults to 0.
- `parameters` and `stages` accept partial objects. All four stages are enabled by default.

| Stage key | Parameter | Default | Range and unit |
| --- | --- | ---: | --- |
| `blur` | `blur` | 0.018 | 0–0.08, Gaussian σ as a fraction of the visible image's shorter side |
| `fringe` | `fringe` | 0.022 | 0–0.08, horizontal channel separation as a fraction of the visible image's shorter side |
| `grade` | `contrast` | 0.82 | 0–2, contrast multiplier |
| `grade` | `lift` | 0.07 | −0.25–0.25, additive tone offset |
| `grade` | `saturation` | 0.9 | 0–2, saturation multiplier |
| `iridescence` | `iridescence` | 0.29 | 0–1, color field strength |
| `iridescence` | `scale` | 1 | 0.25–4, spatial frequency multiplier |
| `iridescence` | `speed` | 1 | 0–4, time multiplier |

Two Gaussian passes create the blurred image. The composite pass shifts the color channels, applies the tone correction, and adds the procedural color field while preserving the corrected luminance. Animated frames reuse cached blur passes when the source, resolution, fit, and radius stay the same.

## Playground and release

Use Node.js 22 LTS for development.

```sh
npm ci
npm run dev
npm run verify
```

The Playground imports the two public entry points. Press **H** to toggle the interface or hold **Space** to see the original image. Drop an image on the viewport or choose one in **General**. The bundled Playground sample images are credited to Rockstar Games and remain separate from the MIT-licensed code.

`npm run build:playground` prepares the static site in `dist/`. Upload its contents to a static host. The npm tarball is built separately and contains the library, declarations, and documentation.

Once npm access is configured, run `npm publish` from the project root. The release hooks run verification and rebuild the library before packing. `npm pack` creates the local release tarball.
