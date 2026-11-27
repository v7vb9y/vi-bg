<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { createViBgRenderer } from './renderer.js';
  import type { ViBgRenderer } from './renderer.js';
  import { bounded, DEFAULT_PHASE } from './settings.js';
  import type { ViBgProps, ViBgStatus } from './svelte-types.js';

  let {
    src, alt = '', intensity = 1, fit = 'cover', animated = false,
    timeSeconds, parameters, stages, resolution, onStatusChange,
  }: ViBgProps = $props();

  let root: HTMLDivElement;
  let canvas: HTMLCanvasElement;
  let mounted = $state(false);
  let canvasVisible = $state(false);
  let renderer: ViBgRenderer | undefined;
  let contextReady = false;
  let imageReady = false;
  let width = 0;
  let height = 0;
  let frame = 0;
  let phase = DEFAULT_PHASE;
  let lastTime: number | undefined;
  let inViewport = false;
  let scale = 1;
  let slowFrames = 0;
  let fastFrames = 0;
  let reportedStatus: ViBgStatus | undefined;
  const amount = $derived(bounded(intensity, 1, 0, 1));

  function report(status: ViBgStatus) {
    if (reportedStatus === status || (reportedStatus === 'image-error' && status === 'fallback')) return;
    reportedStatus = status;
    onStatusChange?.(status);
  }

  function cancelFrame() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    lastTime = undefined;
    slowFrames = fastFrames = 0;
  }

  function moving() {
    return animated && timeSeconds === undefined && amount > 0 &&
      (stages?.iridescence ?? true) && (parameters?.speed ?? 1) > 0 &&
      (parameters?.iridescence ?? 1) > 0 && !document.hidden;
  }

  function invalidate() {
    if (inViewport && !document.hidden && contextReady && imageReady && width > 0 && height > 0 && !frame) {
      frame = requestAnimationFrame(draw);
    }
  }

  function draw(now: number) {
    frame = 0;
    if (!inViewport || document.hidden || !renderer || !imageReady || !contextReady) return;
    if (amount === 0) {
      canvasVisible = false;
      lastTime = undefined;
      report('ready');
      return;
    }
    const animate = moving();
    if (animate && lastTime !== undefined) {
      const interval = now - lastTime;
      phase += interval / 1000;
      if (resolution?.adaptive !== false) {
        // Hysteresis avoids reallocating GPU buffers during isolated slow frames.
        slowFrames = interval > 24 ? slowFrames + 1 : Math.max(0, slowFrames - 1);
        fastFrames = interval < 19 ? fastFrames + 1 : Math.max(0, fastFrames - 2);
        if (slowFrames >= 12) {
          scale = Math.max(0.6, scale - 0.15);
          slowFrames = 0;
        } else if (fastFrames >= 60) {
          scale = Math.min(1, scale + 0.15);
          fastFrames = 0;
        }
      }
    }
    if (!animate || resolution?.adaptive === false) {
      scale = 1;
      slowFrames = fastFrames = 0;
    }
    lastTime = animate ? now : undefined;
    try {
      renderer.resize(width, height, window.devicePixelRatio, {
        maxDpr: resolution?.maxDpr, maxPixels: resolution?.maxPixels, scale,
      });
      canvasVisible = renderer.render({ intensity: amount, fit, timeSeconds: timeSeconds ?? phase, parameters, stages });
      if (canvasVisible) report('ready');
    } catch {
      canvasVisible = false;
      report('fallback');
      return;
    }
    if (animate && canvasVisible) invalidate();
  }

  onMount(() => {
    try {
      renderer = createViBgRenderer(canvas, {
        onStatusChange(status) {
          contextReady = status === 'ready';
          if (contextReady) {
            invalidate();
          } else {
            cancelFrame();
            canvasVisible = false;
            report('fallback');
          }
        },
      });
      contextReady = true;
    } catch {
      contextReady = false;
    }

    const resize = new ResizeObserver(([entry]) => {
      width = entry.contentRect.width;
      height = entry.contentRect.height;
      if (width && height) invalidate();
      else cancelFrame();
    });
    resize.observe(root);

    const intersection = new IntersectionObserver(([entry]) => {
      inViewport = entry.isIntersecting;
      if (inViewport) invalidate();
      else cancelFrame();
    });
    intersection.observe(root);

    let dprQuery: MediaQueryList;
    function watchDpr() {
      dprQuery?.removeEventListener('change', watchDpr);
      dprQuery = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      dprQuery.addEventListener('change', watchDpr);
      invalidate();
    }
    function onVisibility() {
      if (document.hidden) cancelFrame();
      else invalidate();
    }
    watchDpr();
    document.addEventListener('visibilitychange', onVisibility);
    mounted = true;
    return () => {
      cancelFrame();
      resize.disconnect();
      intersection.disconnect();
      dprQuery.removeEventListener('change', watchDpr);
      document.removeEventListener('visibilitychange', onVisibility);
      renderer?.dispose();
    };
  });

  $effect(() => {
    if (!mounted) return;
    const current = src;
    let cancelled = false;
    untrack(() => {
      cancelFrame();
      imageReady = false;
      canvasVisible = false;
      report('loading');
      const image = new Image();
      try {
        const url = new URL(current, document.baseURI);
        if ((url.protocol === 'http:' || url.protocol === 'https:') && url.origin !== location.origin) {
          image.crossOrigin = 'anonymous';
        }
        image.src = url.href;
      } catch {
        report('image-error');
        return;
      }

      void image.decode().then(() => {
        if (cancelled) return;
        if (!renderer) {
          report('fallback');
          return;
        }
        try {
          renderer.setSource(image);
          imageReady = true;
          if (contextReady) invalidate();
          else report('fallback');
        } catch {
          report('fallback');
        }
      }, () => {
        // The visible image can still load when CORS blocks the GPU upload.
        if (!cancelled) report('fallback');
      });
    });
    return () => { cancelled = true; };
  });

  $effect(() => {
    if (!mounted) return;
    // Read nested keys so callers can mutate reactive parameter objects.
    void [amount, fit, animated, timeSeconds, { ...parameters }, { ...stages }, { ...resolution }];
    untrack(() => {
      if (!moving()) lastTime = undefined;
      invalidate();
    });
  });
</script>

<div class="effect" bind:this={root}>
  {#key src}
    <img
      {src}
      {alt}
      style:object-fit={fit}
      class:covered={canvasVisible && amount > 0}
      onerror={() => report('image-error')}
    />
  {/key}
  <canvas bind:this={canvas} class:visible={canvasVisible && amount > 0} aria-hidden="true"></canvas>
</div>

<style>
  .effect { display: block; position: relative; width: 100%; height: 100%; overflow: hidden; }
  img, canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
  img.covered, canvas { opacity: 0; }
  canvas.visible { opacity: 1; }
</style>
