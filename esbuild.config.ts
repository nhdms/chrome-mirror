import * as esbuild from 'esbuild';
import { copyFileSync, readFileSync, writeFileSync } from 'fs';

const serverBuild = esbuild.build({
  entryPoints: ['src/server/cli/index.ts'],
  platform: 'node',
  format: 'esm',
  outdir: 'dist/server/',
  bundle: true,
  packages: 'external',
});

// Task 1: viewer main build with code splitting enabled
const viewerMainBuild = esbuild.build({
  entryPoints: ['src/viewer/main.ts'],
  platform: 'browser',
  format: 'esm',
  outdir: 'dist/viewer/',
  bundle: true,
  splitting: true,
});

const viewerWorkerBuild = esbuild.build({
  entryPoints: ['src/viewer/worker.ts'],
  platform: 'browser',
  format: 'iife',
  outfile: 'dist/viewer/worker.js',
  bundle: true,
});

await Promise.all([serverBuild, viewerMainBuild, viewerWorkerBuild]);

// Task 1: inline critical CSS into built index.html
const criticalCss = readFileSync('src/viewer/critical.css', 'utf8').trim();
let indexHtml = readFileSync('src/viewer/index.html', 'utf8');
indexHtml = indexHtml.replace('<!-- CRITICAL_CSS -->', criticalCss);
writeFileSync('dist/viewer/index.html', indexHtml);

copyFileSync('src/viewer/styles.css', 'dist/viewer/styles.css');

console.log('Build complete.');
