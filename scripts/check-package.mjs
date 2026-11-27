import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dev = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).devDependencies;
const workspace = mkdtempSync(join(tmpdir(), 'vi-bg-pack-'));
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

function run(command, args, cwd) {
  execFileSync(command, args, { cwd, stdio: 'inherit' });
}

function npmRun(args, cwd) {
  run(npm, args, cwd);
}

function tsc(args, cwd) {
  run(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), ...args], cwd);
}

function fixture(name, files) {
  const dir = join(workspace, name);
  mkdirSync(dir);
  for (const [filename, contents] of Object.entries(files)) {
    writeFileSync(join(dir, filename), contents);
  }
  return dir;
}

try {
  const pack = JSON.parse(execFileSync(npm, [
    'pack', '--ignore-scripts', '--json', '--pack-destination', workspace,
  ], { cwd: root, encoding: 'utf8' }))[0];
  const tarball = resolve(workspace, pack.filename);
  const publicFiles = new Set(['package.json', 'README.md', 'LICENSE', 'CHANGELOG.md']);
  assert(pack.files.every(({ path }) => publicFiles.has(path) || path.startsWith('lib-dist/')));
  assert(pack.files.some(({ path }) => path === 'lib-dist/ViBg.svelte.d.ts'));
  assert(pack.files.some(({ path }) => path === 'lib-dist/index.js'));

  const vanilla = fixture('vanilla', {
    'package.json': JSON.stringify({ name: 'vanilla-consumer', private: true, type: 'module' }),
    'index.html': '<!doctype html><canvas id="preview"></canvas><script type="module" src="/client.js"></script>',
    'client.js': `
import { createViBgRenderer } from 'vi-bg';
const renderer = createViBgRenderer(document.querySelector('canvas'));
const image = document.createElement('canvas');
image.getContext('2d').fillRect(0, 0, 300, 150);
renderer.setSource(image);
renderer.render();
`,
    'index.mjs': `
import assert from 'node:assert/strict';
import { createViBgRenderer, DEFAULT_PRESET, DEFAULT_PARAMETERS } from 'vi-bg';
assert.equal(typeof createViBgRenderer, 'function');
assert.equal(DEFAULT_PRESET.parameters, DEFAULT_PARAMETERS);
assert.equal(DEFAULT_PARAMETERS.iridescence, 0.29);
assert.equal(globalThis.document, undefined);
`,
    'types.ts': `
import { createViBgRenderer, DEFAULT_PRESET } from 'vi-bg';
import type { EffectParameters, ImageSource, RenderResolution, RendererOptions } from 'vi-bg';
declare const canvas: HTMLCanvasElement;
declare const source: ImageSource;
const hooks: RendererOptions = { onStatusChange(status) { const valid: 'ready' | 'lost' | 'error' = status; } };
const resolution: RenderResolution = { maxDpr: 1.5 };
const renderer = createViBgRenderer(canvas, hooks);
const parameters: Partial<EffectParameters> = { blur: 0.018 };
renderer.resize(640, 480, 2, resolution);
renderer.setSource(source);
const drew: boolean = renderer.render({ ...DEFAULT_PRESET, parameters });
renderer.dispose();
`,
  });
  npmRun(['install', '--no-audit', '--no-fund', tarball], vanilla);
  run(process.execPath, ['index.mjs'], vanilla);
  const installed = JSON.parse(execFileSync(npm, ['ls', '--all', '--json'], { cwd: vanilla, encoding: 'utf8' }));
  assert.deepEqual(Object.keys(installed.dependencies), ['vi-bg']);
  assert(!existsSync(join(vanilla, 'node_modules/svelte')));
  assert(!existsSync(join(vanilla, 'node_modules/tweakpane')));
  const installedManifest = JSON.parse(readFileSync(join(vanilla, 'node_modules/vi-bg/package.json'), 'utf8'));
  assert.deepEqual(installedManifest.dependencies ?? {}, {});
  tsc(['--strict', '--noEmit', '--module', 'NodeNext', '--target', 'ES2022', 'types.ts'], vanilla);

  run(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), 'build'], vanilla);

  const svelte = fixture('svelte', {
    'package.json': JSON.stringify({
      name: 'svelte-consumer', private: true, type: 'module',
      dependencies: { 'vi-bg': 'file:' + tarball, svelte: dev.svelte },
      devDependencies: { vite: dev.vite, '@sveltejs/vite-plugin-svelte': dev['@sveltejs/vite-plugin-svelte'] },
    }),
    'vite.config.js': `
import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
export default defineConfig({ plugins: [svelte()] });
`,
    'index.html': '<!doctype html><div id="app"></div><script type="module" src="/client.js"></script>',
    'client.js': `
import { mount } from 'svelte';
import App from './App.svelte';
mount(App, { target: document.getElementById('app') });
`,
    'App.svelte': `
<script lang="ts">
  import { ViBg } from 'vi-bg/svelte';
  import { DEFAULT_PRESET } from 'vi-bg';
</script>
<ViBg {...DEFAULT_PRESET} src="/test.png" alt="Server-rendered fallback" />
`,
    'types.ts': `
import { ViBg } from 'vi-bg/svelte';
import type { ViBgProps, ViBgResolution, ViBgStatus } from 'vi-bg/svelte';
import type { Component } from 'svelte';
const component: Component<ViBgProps> = ViBg;
const resolution: ViBgResolution = { adaptive: false, maxPixels: 1_000_000 };
const props: ViBgProps = { src: '/test.png', resolution, onStatusChange(status: ViBgStatus) {} };
`,
    'server.js': `
import assert from 'node:assert/strict';
import { render } from 'svelte/server';
import App from './App.svelte';
assert.match(render(App).body, /Server-rendered fallback/);
`,
  });
  npmRun(['install', '--no-audit', '--no-fund'], svelte);
  tsc(['--strict', '--noEmit', '--module', 'ESNext', '--moduleResolution', 'Bundler', '--target', 'ES2022', 'types.ts'], svelte);
  const vite = join(svelte, 'node_modules/vite/bin/vite.js');
  run(process.execPath, [vite, 'build'], svelte);
  run(process.execPath, [vite, 'build', '--ssr', 'server.js', '--outDir', 'server-dist'], svelte);
  run(process.execPath, ['server-dist/server.js'], svelte);
  console.log('Tarball passed independent Vanilla JS and Svelte client, TypeScript, and SSR checks.');
} finally {
  rmSync(workspace, { recursive: true, force: true });
}
