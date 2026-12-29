// Puts the browser's files in dist/.
import { build } from 'esbuild';
import { cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** The buttons in the top bar, from the left. The desk comes first, and is what opens after signing in. */
const SCREENS = [
  { name: 'Desk', address: '/' },
  { name: 'Projects', address: '/projects' },
  { name: 'Library', address: '/library' },
];
/** Each page, what it is made from, and which button is lit while it is open. server/http.ts says which address gives which page. */
const PAGES = [
  { page: 'home.html', from: 'home.html', screen: 'Desk' },
  { page: 'projects.html', from: 'home.html', screen: 'Projects' },
  { page: 'library.html', from: 'library.html', screen: 'Library' },
  { page: 'write.html', from: 'write.html', screen: 'Projects' },
];
const screens = (open) =>
  `<nav id="screens" aria-label="Screens">${SCREENS.map(({ name, address }) => `<a href="${address}"${name === open ? ' aria-current="true"' : ''}>${name}</a>`).join('')}</nav>`;

const root = join(import.meta.dirname, '..');
const from = (p) => join(root, p);
const to = (p) => join(root, 'dist', p);

if (process.argv.includes('--if-missing') && (await stat(to('library.html')).catch(() => null))) process.exit(0);

await rm(to(''), { recursive: true, force: true });
await mkdir(to(''), { recursive: true });
await build({
  entryPoints: ['web/write.js', 'web/home.ts', 'web/library.ts', 'web/bibtex.ts', 'web/write.css', 'web/home.css', 'web/library.css'].map(from),
  outdir: to(''),
  bundle: true,
  minify: true,
  format: 'esm',
  target: 'es2023',
  legalComments: 'linked',
  loader: { '.woff2': 'file', '.woff': 'file', '.ttf': 'file' },
  assetNames: 'fonts/[name]-[hash]',
  publicPath: '/',
  external: ['/pdf.js', '/bibtex.js'],
  logLevel: 'warning',
});
for (const [source, name] of [
  ['web/growth.svg', 'growth.svg'],
  ['node_modules/mermaid/dist/mermaid.min.js', 'mermaid.js'],
  ['node_modules/pdfjs-dist/build/pdf.min.mjs', 'pdf.js'],
  ['node_modules/pdfjs-dist/build/pdf.worker.min.mjs', 'pdf.worker.js'],
])
  await cp(from(source), to(name));
for (const { page, from: source, screen } of PAGES) {
  const parts = (await readFile(from('web/' + source), 'utf8')).split('<!-- screens -->');
  if (parts.length !== 2) throw new Error(`web/${source} needs one <!-- screens --> where the buttons go.`);
  await writeFile(to(page), parts.join(screens(screen)));
}
console.log('Built the pages in dist/');
