import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, copyFileSync, chmodSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

mkdirSync('dist', { recursive: true });

for (const [format, outfile] of [['esm', 'dist/index.js'], ['cjs', 'dist/index.cjs']]) {
  await build({
    entryPoints: ['src/index.ts'],
    bundle: true,
    minify: true,
    platform: 'node',
    format,
    outfile,
    target: 'node20',
  });
}

await build({
  entryPoints: ['src/cli.ts'],
  bundle: true,
  minify: true,
  platform: 'node',
  format: 'esm',
  outfile: 'dist/cli.js',
  target: 'node20',
  banner: { js: '#!/usr/bin/env node' },
});
chmodSync('dist/cli.js', 0o755);

execFileSync(process.execPath, ['node_modules/typescript/bin/tsc'], { stdio: 'inherit' });
copyFileSync('dist/index.d.ts', 'dist/index.d.cts');

const bytes = readFileSync('dist/index.js');
console.log(`ESM: ${bytes.length} bytes minified; ${gzipSync(bytes, { level: 9 }).length} bytes min+gzip (Node ${process.versions.node})`);
