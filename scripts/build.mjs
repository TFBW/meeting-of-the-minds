// Puts the browser's files in dist/.
import { build } from 'esbuild';
import { cp, mkdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const from = (p) => join(root, p);
const to = (p) => join(root, 'dist', p);

if (process.argv.includes('--if-missing') && (await stat(to('home.html')).catch(() => null))) process.exit(0);

await rm(to(''), { recursive: true, force: true });
await mkdir(to(''), { recursive: true });
await build({
  entryPoints: ['web/write.js', 'web/home.ts', 'web/write.css', 'web/home.css'].map(from),
  outdir: to(''),
  bundle: true,
  minify: true,
  format: 'esm',
  target: 'es2023',
  legalComments: 'linked',
  loader: { '.woff2': 'file', '.woff': 'file', '.ttf': 'file' },
  assetNames: 'fonts/[name]-[hash]',
  publicPath: '/',
  external: ['/pdf.js'],
  logLevel: 'warning',
});
for (const [source, name] of [
  ['web/write.html', 'write.html'],
  ['web/home.html', 'home.html'],
  ['web/growth.svg', 'growth.svg'],
  ['node_modules/mermaid/dist/mermaid.min.js', 'mermaid.js'],
  ['node_modules/pdfjs-dist/build/pdf.min.mjs', 'pdf.js'],
  ['node_modules/pdfjs-dist/build/pdf.worker.min.mjs', 'pdf.worker.js'],
])
  await cp(from(source), to(name));
console.log('Built the pages in dist/');
