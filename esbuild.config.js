import esbuild from 'esbuild';

await esbuild.build({
  entryPoints: ['src/**/*.ts'],
  format: 'esm',
  loader: { '.ts': 'ts' },
  // Stack traces in logs and PostHog keep the original names.
  minify: false,
  outbase: 'src',
  outdir: 'dist',
  platform: 'node',
  sourcemap: false,
  target: ['esnext'],
});
