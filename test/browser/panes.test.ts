// The left pane holds the raw file, and the right pane shows that same file rendered.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Page } from 'playwright-core';
import { go, paper, person, ready, saved, text, url } from './setup.ts';

const show = (page: Page, name: string) => page.locator('#files button', { hasText: name }).click();
const add = (page: Page, name: string, words: string) => page.setInputFiles('#pick', { name, mimeType: 'text/plain', buffer: Buffer.from(words) });
const raw = async (page: Page, words: string) => await page.locator('.cm-content').fill(words);
const loaded = (page: Page) => page.waitForFunction(() => (document.querySelector('#page img') as HTMLImageElement)?.naturalWidth > 0);
const shot = async (page: Page, name: string) => process.env.SHOTS && (await page.screenshot({ path: join(process.env.SHOTS, name + '.png') }));

test('every file of the sample', async () => {
  const page = await person();
  await page.goto(url());
  await page.fill('#name', 'Robin Vale');
  await page.click('#who button');
  await page.click('#sample');
  await ready(page);
  await page.locator('#page h1').waitFor();
  await show(page, 'growth.svg');
  await loaded(page);
  assert.match(await text(page), /<svg/);
  assert.equal(await page.locator('#page h1').count(), 0);
  await shot(page, 'svg');
  await show(page, 'steps.mmd');
  await page.locator('#page .diagram svg').waitFor();
  await shot(page, 'mmd');
  await show(page, 'refs.bib');
  await page.locator('#page .entry', { hasText: 'carlson1913' }).waitFor();
  await shot(page, 'bib');
  await page.locator('#page .entry', { hasText: 'pearl1927' }).click();
  await page.locator('.cm-activeLine', { hasText: 'pearl1927' }).waitFor();
  await show(page, 'paper.tex');
  await page.locator('#page h1').waitFor();
  await page.locator('#page .diagram svg').waitFor();
});

test('an SVG is edited as text, and a slip keeps the last good picture', async () => {
  const svg = (w: number) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="20"><rect width="9" height="9"/></svg>`;
  const { page, id } = await paper('![A box](box.svg)');
  await add(page, 'box.svg', svg(40));
  await loaded(page);
  await show(page, 'box.svg');
  await raw(page, svg(70));
  const wide = (w: number) => page.waitForFunction((n) => (document.querySelector('#page img') as HTMLImageElement)?.naturalWidth === n, w);
  await wide(70);
  await raw(page, svg(90).replace('</svg>', '<'));
  await page.locator('#page .bad', { hasText: 'error on line' }).waitFor();
  await wide(70);
  await raw(page, svg(90));
  await wide(90);
  await show(page, 'paper.md');
  await wide(90);
  await saved(page);
  const other = await person();
  await go(other, id);
  await show(other, 'box.svg');
  assert.equal(await text(other), svg(90));
});

test('a diagram with a slip keeps the last good drawing', async () => {
  const { page } = await paper('Words.');
  await add(page, 'steps.mmd', 'flowchart LR\n  A[Start] --> B[Finish]\n');
  await show(page, 'steps.mmd');
  await page.locator('#page .diagram svg', { hasText: 'Finish' }).waitFor();
  await raw(page, 'flowchart LR\n  A[Start --> B');
  await page.locator('#page .diagram .bad').waitFor();
  await page.locator('#page .diagram svg', { hasText: 'Finish' }).waitFor();
  await raw(page, 'flowchart LR\n  A[Start] --> B[Done]');
  await page.locator('#page .diagram svg', { hasText: 'Done' }).waitFor();
  assert.equal(await page.locator('#page .bad').count(), 0);
});

test('tables, files with no rendered form, and parts of a paper', async () => {
  const { page } = await paper('Words.');
  await add(page, 'data.csv', 'Name,Size\n"Vale, R",3\n"Say ""hi""",\n');
  await show(page, 'data.csv');
  await page.locator('#page td').first().waitFor();
  assert.deepEqual(await page.locator('#page tr').evaluateAll((rows) => rows.map((r) => [...r.children].map((c) => c.textContent))), [
    ['Name', 'Size'],
    ['Vale, R', '3'],
    ['Say "hi"', ''],
  ]);
  await add(page, 'plan.txt', 'Hello');
  await show(page, 'plan.txt');
  await page.locator('#page', { hasText: 'no rendered form' }).waitFor();
  await add(page, 'part.tex', '\\section{Alone}');
  await page.locator('#page h2', { hasText: 'Alone' }).waitFor();
  await add(page, 'whole.tex', '\\documentclass{article}\\title{Everything}\\begin{document}\\maketitle\n\\input{part}\n\\end{document}');
  await show(page, 'part.tex');
  await page.locator('#page h1', { hasText: 'Everything' }).waitFor();
  assert.equal(await text(page), '\\section{Alone}');
  await page.click('#remove');
  await page.click('#ask .go');
  await page.locator('#files button', { hasText: 'part.tex' }).waitFor({ state: 'detached' });
});

test('unsaved work kept by the first build, which did not treat an SVG as text', async () => {
  const { page, id } = await paper('Words.');
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"/>';
  await add(page, 'box.svg', svg);
  await saved(page);
  await raw(page, 'Unsaved words.');
  await page.waitForTimeout(600);
  await page.goto(url());
  await page.evaluate(
    ([id, svg]) =>
      new Promise<void>((ok) => {
        const opening = indexedDB.open('meeting-of-the-minds');
        opening.onsuccess = () => {
          const items = opening.result.transaction('items', 'readwrite').objectStore('items'),
            got = items.get(id!);
          got.onsuccess = () => {
            const kept = got.result;
            kept.files = kept.files.map((f: { name: string }) => (f.name === 'box.svg' ? { name: f.name, blob: new Blob([svg!]), oid: 'old' } : f));
            kept.base.set('box.svg', 'old');
            items.put(kept, id).onsuccess = () => ok();
          };
        };
      }),
    [id, svg],
  );
  await go(page, id);
  assert.equal(await text(page), 'Unsaved words.');
  await show(page, 'box.svg');
  assert.equal(await text(page), svg);
  await saved(page);
  // The picture must not count as changed.
  const changes = await (await fetch(url(`api/items/${id}/changes/working`))).json();
  assert.deepEqual(
    changes.map((c: { name: string }) => c.name),
    ['box.svg', 'paper.md'],
  );
  assert.equal((await (await fetch(url(`api/items/${id}`))).json()).files.find((f: { name: string }) => f.name === 'box.svg').text, svg);
});
