import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { go, paper, person, ready, said, saved, store, text, typeAt, url } from './setup.ts';

test('the sample paper, with its formulas, figures and diagram', async () => {
  const page = await person();
  await page.goto(url());
  await page.fill('#name', 'Robin Vale');
  await page.click('#who button');
  await page.click('#sample');
  await ready(page);
  await page.locator('#page .katex').first().waitFor();
  await page.locator('#page img, #page svg').first().waitFor();
  await page.waitForTimeout(1500);
  if (process.env.SHOTS) {
    await page.screenshot({ path: join(process.env.SHOTS, 'write.png') });
    await page.click('text=Projects');
    await page.locator('.project').waitFor();
    await page.screenshot({ path: join(process.env.SHOTS, 'home.png') });
  }
});

test('from a name to a saved paper', async () => {
  const page = await person();
  await page.goto(url());
  await page.fill('#title', 'Yeast growth');
  await page.click('#new button');
  await page.click('text=New paper');
  await page.fill('dialog input[type=text]', 'How yeast grows');
  await page.click('dialog >> text=Create');
  await ready(page);
  assert.equal(await page.textContent('#title'), 'How yeast grows');
  await typeAt(page, 0, '');
  await page.keyboard.press('Control+End');
  await page.keyboard.type('\nCells divide.');
  await said(page, /^Saving/);
  await said(page, /^Saved /);
  await page.fill('#note', 'First words');
  await page.press('#note', 'Enter');
  await said(page, 'Checkpoint made');
  await page.locator('#page', { hasText: 'Cells divide.' }).waitFor();
  await page.click('#history');
  await page.locator('.versions button', { hasText: 'First words' }).waitFor();
  await page.locator('.detail', { hasText: 'Robin Vale' }).waitFor();
  await page.click('dialog >> text=Close');
  await page.click('text=Projects');
  await page.locator('.project li', { hasText: 'How yeast grows' }).waitFor();
});

test('notes, pictures and removed files', async () => {
  const project = await store.createProject('Notes');
  const page = await person();
  await go(page, project);
  await page.click('#new');
  await page.click('#name button[type=submit], #name button:has-text("Create")');
  await page.keyboard.type('Bought more agar.');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  await page.setInputFiles('#pick', { name: 'dish #1.png', mimeType: 'image/png', buffer: png });
  await page.locator('#files button', { hasText: '.png' }).waitFor();
  await saved(page);
  const other = await person();
  await go(other, project);
  assert.match(await text(other), /Bought more agar\./);
  await other.locator('#files button', { hasText: 'dish -1.png' }).click();
  await other.waitForFunction(() => (document.querySelector('#page img') as HTMLImageElement)?.naturalWidth === 1);
  await go(page, project);
});

test('a second tab does not overwrite the first', async () => {
  const { page, id } = await paper('One.');
  const second = await page.context().newPage();
  await second.goto(url(id));
  await second.locator('#stopped', { hasText: 'already open in another tab' }).waitFor();
});

test('a figure that is a PDF', async () => {
  const { page } = await paper('![A plot](plot.pdf)');
  await page.setInputFiles('#pick', { name: 'plot.pdf', mimeType: 'application/pdf', buffer: await page.pdf({ width: '300px', height: '200px' }) });
  await page.locator('#files button', { hasText: 'plot.pdf' }).waitFor();
  await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('#page img')].some((i) => i.naturalWidth > 100));
});
