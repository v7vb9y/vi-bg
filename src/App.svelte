<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { Pane } from 'tweakpane';
  import type { BindingParams, FolderApi } from 'tweakpane';
  import { ViBg } from 'vi-bg/svelte';
  import { DEFAULT_PARAMETERS, DEFAULT_STAGES } from 'vi-bg';
  import type { Fit } from 'vi-bg';
  import { sampleTransition, TRANSITION_SECONDS } from './transitions';
  import type { Direction } from './transitions';
  import dayImage from '../public/examples/day.webp?url';
  import nightImage from '../public/examples/night.webp?url';

  const assets = {
    day: { url: dayImage, alt: 'Sunlit street lined with trees' },
    night: { url: nightImage, alt: 'Neon lights reflected on a wet city street' },
  };

  type Source = keyof typeof assets | 'custom';
  function defaults(animated: boolean) {
    return {
      intensity: 1,
      fit: 'cover' as Fit,
      animated,
      parameters: { ...DEFAULT_PARAMETERS },
      stages: { ...DEFAULT_STAGES },
    };
  }

  const controls = defaults(true);
  const sourceControl: { image: Source } = { image: 'day' };
  let config = $state.raw(defaults(true));
  let selected = $state<Source>('day');
  let custom = $state.raw<{ url: string; name: string }>();
  let paneHost: HTMLElement;
  let fileInput: HTMLInputElement;
  let pane: Pane | undefined;
  let refreshSource: (() => void) | undefined;
  let focusBeforeHide: HTMLElement | undefined;
  let showOriginal = $state(false);
  let hidden = $state(false);
  let dragging = $state(false);
  let dragDepth = 0;
  let loadId = 0;
  let message = $state('');
  let viewStatus = $state<'loading' | 'ready' | 'fallback' | 'image-error'>('loading');
  let playback = $state<{ direction: Direction; seconds: number; amount: number }>();
  let animationFrame = 0;
  let lastEffectAmount = 1;

  const sample = $derived(assets[selected === 'custom' ? 'day' : selected]);
  const src = $derived(selected === 'custom' && custom ? custom.url : sample.url);
  const alt = $derived(selected === 'custom' && custom ? custom.name : sample.alt);
  const transition = $derived(playback ? sampleTransition(playback.direction, playback.seconds) : undefined);
  const renderAmount = $derived(playback && transition ? playback.amount * transition.intensity : config.intensity);
  const renderParameters = $derived(transition ? {
    ...config.parameters,
    lift: config.parameters.lift + transition.extraLift,
    iridescence: config.parameters.iridescence * transition.color,
  } : config.parameters);
  const notice = $derived(message || (viewStatus === 'fallback' ? 'WebGL unavailable. Showing original.'
    : viewStatus === 'image-error' ? 'This image could not be opened.' : ''));

  function syncConfig() {
    config = { ...controls, parameters: { ...controls.parameters }, stages: { ...controls.stages } };
  }

  function cancelPlayback() {
    cancelAnimationFrame(animationFrame);
    playback = undefined;
  }

  function play(direction: Direction) {
    cancelPlayback();
    if (config.intensity > 0) lastEffectAmount = config.intensity;
    const amount = config.intensity || lastEffectAmount;
    playback = { direction, seconds: 0, amount };
    const start = performance.now();
    function advance(now: number) {
      const seconds = (now - start) / 1000;
      if (seconds >= TRANSITION_SECONDS[direction]) {
        playback = undefined;
        controls.intensity = direction === 'enter' ? amount : 0;
        pane?.refresh();
        syncConfig();
        return;
      }
      playback = { direction, seconds, amount };
      animationFrame = requestAnimationFrame(advance);
    }
    animationFrame = requestAnimationFrame(advance);
  }

  function reset(animated: boolean) {
    cancelPlayback();
    const baseline = defaults(animated);
    lastEffectAmount = controls.intensity = baseline.intensity;
    controls.fit = baseline.fit;
    controls.animated = baseline.animated;
    Object.assign(controls.parameters, baseline.parameters);
    Object.assign(controls.stages, baseline.stages);
    pane?.refresh();
    syncConfig();
  }

  function exportConfig() {
    const file = new Blob([JSON.stringify(config, null, 2) + '\n'], { type: 'application/json' });
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'vi-bg.json';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function select(image: Source) {
    if (image === selected) return;
    loadId++;
    sourceControl.image = selected = image;
    message = '';
    refreshSource?.();
  }

  async function useFile(file: File) {
    const id = ++loadId;
    message = '';
    if (file.type && !file.type.startsWith('image/')) {
      message = 'Choose an image file.';
      return;
    }
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.src = url;
    try {
      await image.decode();
      if (id !== loadId) {
        URL.revokeObjectURL(url);
        return;
      }
    } catch {
      URL.revokeObjectURL(url);
      if (id === loadId) message = 'This image could not be opened.';
      return;
    }
    if (custom) URL.revokeObjectURL(custom.url);
    custom = { url, name: file.name };
    select('custom');
  }

  function chooseFile() {
    const file = fileInput.files?.[0];
    if (file) void useFile(file);
    fileInput.value = '';
  }

  function fileDrag(event: DragEvent) {
    return event.dataTransfer?.types.includes('Files') ?? false;
  }

  function dragEnter(event: DragEvent) {
    if (!fileDrag(event)) return;
    event.preventDefault();
    dragDepth++;
    dragging = true;
  }

  function dragOver(event: DragEvent) {
    if (!fileDrag(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    dragging = true;
  }

  function dragLeave(event: DragEvent) {
    if (!dragging) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0 || !event.relatedTarget) {
      dragDepth = 0;
      dragging = false;
    }
  }

  function drop(event: DragEvent) {
    const file = event.dataTransfer?.files[0];
    if (!file && !fileDrag(event)) return;
    event.preventDefault();
    dragDepth = 0;
    dragging = false;
    if (file) void useFile(file);
  }

  function space(event: KeyboardEvent) {
    return event.code === 'Space' || event.key === ' ';
  }

  function keyDown(event: KeyboardEvent) {
    if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
    if (event.key.toLowerCase() === 'h' && !event.repeat) {
      event.preventDefault();
      if (!hidden) {
        const focused = document.activeElement;
        if (focused instanceof HTMLElement && paneHost.contains(focused)) {
          focusBeforeHide = focused;
          focused.blur();
        }
      } else if (focusBeforeHide) {
        const focused = focusBeforeHide;
        focusBeforeHide = undefined;
        void tick().then(() => focused.focus());
      }
      hidden = !hidden;
    }
    if (space(event) && !event.defaultPrevented && !(event.target instanceof HTMLElement &&
      event.target.closest('button, input, select, textarea, [contenteditable]'))) {
      event.preventDefault();
      showOriginal = true;
    }
  }

  function keyUp(event: KeyboardEvent) {
    if (space(event)) showOriginal = false;
  }

  function releaseKeys() {
    showOriginal = false;
  }

  onMount(() => {
    const preference = matchMedia('(prefers-reduced-motion: reduce)');
    controls.animated = !preference.matches;
    syncConfig();
    const panel = new Pane({ container: paneHost, title: 'Controls' });
    pane = panel;

    function bind<O extends object, K extends keyof O>(
      folder: FolderApi, target: O, key: K, label: string, options: BindingParams = {},
      onChange = syncConfig,
    ) {
      const binding = folder.addBinding(target, key, { label, ...options });
      for (const input of binding.element.querySelectorAll('input, select')) {
        input.setAttribute('aria-label', label);
      }
      binding.on('change', onChange);
      return binding;
    }

    const general = panel.addFolder({ title: 'General' });
    const imageBinding = bind(general, sourceControl, 'image', 'Image', {
      options: { Day: 'day', Night: 'night', Custom: 'custom' },
    }, () => {
      if (sourceControl.image === 'custom' && !custom) {
        sourceControl.image = selected;
        imageBinding.refresh();
        fileInput.click();
      } else {
        select(sourceControl.image);
      }
    });
    refreshSource = () => imageBinding.refresh();
    general.addButton({ title: 'Open Image…' }).on('click', () => fileInput.click());
    bind(general, controls, 'fit', 'Fit', { options: { Cover: 'cover', Contain: 'contain' } });
    bind(general, controls, 'intensity', 'Intensity', { min: 0, max: 1, step: 0.01 }, () => {
      cancelPlayback();
      syncConfig();
    });
    general.addButton({ title: 'Reset Parameters' }).on('click', () => reset(!preference.matches));
    general.addButton({ title: 'Export JSON' }).on('click', exportConfig);

    const blur = panel.addFolder({ title: 'Blur', expanded: false });
    bind(blur, controls.stages, 'blur', 'Enabled');
    bind(blur, controls.parameters, 'blur', 'Radius (σ)', { min: 0, max: 0.08, step: 0.001 });

    const chromatic = panel.addFolder({ title: 'Chromatic Aberration', expanded: false });
    bind(chromatic, controls.stages, 'fringe', 'Enabled');
    bind(chromatic, controls.parameters, 'fringe', 'Separation', { min: 0, max: 0.08, step: 0.001 });

    const tone = panel.addFolder({ title: 'Tone', expanded: false });
    bind(tone, controls.stages, 'grade', 'Enabled');
    bind(tone, controls.parameters, 'contrast', 'Contrast', { min: 0, max: 2, step: 0.01 });
    bind(tone, controls.parameters, 'lift', 'Shadow Lift', { min: -0.25, max: 0.25, step: 0.005 });
    bind(tone, controls.parameters, 'saturation', 'Saturation', { min: 0, max: 2, step: 0.01 });

    const iridescence = panel.addFolder({ title: 'Iridescence' });
    bind(iridescence, controls.stages, 'iridescence', 'Enabled');
    bind(iridescence, controls, 'animated', 'Animate');
    bind(iridescence, controls.parameters, 'iridescence', 'Strength', { min: 0, max: 1, step: 0.01 });
    bind(iridescence, controls.parameters, 'scale', 'Scale', { min: 0.25, max: 4, step: 0.05 });
    bind(iridescence, controls.parameters, 'speed', 'Speed', { min: 0, max: 4, step: 0.05 });

    const transitionPane = panel.addFolder({ title: 'Transition', expanded: false });
    transitionPane.addButton({ title: 'Play Enter' }).on('click', () => play('enter'));
    transitionPane.addButton({ title: 'Play Exit' }).on('click', () => play('exit'));
    transitionPane.addButton({ title: 'Cancel Playback' }).on('click', cancelPlayback);

    function reduceMotion() {
      if (preference.matches) {
        controls.animated = false;
        panel.refresh();
        syncConfig();
      }
    }
    preference.addEventListener('change', reduceMotion);
    document.addEventListener('visibilitychange', releaseKeys);
    return () => {
      cancelAnimationFrame(animationFrame);
      loadId++;
      if (custom) URL.revokeObjectURL(custom.url);
      document.removeEventListener('visibilitychange', releaseKeys);
      preference.removeEventListener('change', reduceMotion);
      panel.dispose();
    };
  });
</script>

<svelte:window onkeydown={keyDown} onkeyup={keyUp} onblur={releaseKeys}
  ondragenter={dragEnter} ondragover={dragOver} ondragleave={dragLeave} ondrop={drop} />

<main class="stage" aria-label="Image preview">
  <div class="processed" class:obscured={showOriginal}>
    <ViBg {src} {alt} fit={config.fit} intensity={renderAmount} animated={config.animated || Boolean(playback)}
      parameters={renderParameters} stages={config.stages} onStatusChange={(status) => { viewStatus = status; }} />
  </div>
  <img class="original" class:obscured={!showOriginal} {src} {alt} style:object-fit={config.fit} />
</main>

<div hidden={hidden}>
  <aside class="pane-host" aria-label="Effect controls" bind:this={paneHost}></aside>
  <input type="file" accept="image/*" bind:this={fileInput} onchange={chooseFile} hidden />
  <div class="hud">
    <p class="notice" role="status">{notice}</p>
    <p class="shortcuts"><span>Drop an image</span><span><kbd>Space</kbd> Hold for original</span><span><kbd>H</kbd> Hide controls</span></p>
  </div>
  {#if selected !== 'custom'}
    <p class="image-credit">Sample images © Rockstar Games</p>
  {/if}
  {#if dragging}
    <div class="drop-target" aria-hidden="true">Drop image</div>
  {/if}
</div>
