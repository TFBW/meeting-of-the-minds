import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { go, paper, person, said, saved, text, typeAt } from './setup.ts';

test('changes to different passages are combined', async () => {
  const { page, id } = await paper('First.\n\nMiddle.\n\nLast.');
  const other = await person();
  await go(other, id);
  await typeAt(page, 0, ' From one.');
  await saved(page);
  await typeAt(other, 4, ' From two.');
  await saved(other);
  assert.equal(await text(other), 'First. From one.\n\nMiddle.\n\nLast. From two.');
});

test('words typed while a save is on its way are kept', async () => {
  const { page, id } = await paper('First.\n\nMiddle.\n\nLast.');
  const other = await person();
  await go(other, id);
  await typeAt(page, 0, ' From one.');
  await saved(page);
  await typeAt(other, 4, ' From two.');
  await other.route('**/save', async (route) => (await new Promise((ok) => setTimeout(ok, 700)), await route.continue()));
  await other.keyboard.press('Control+s');
  await typeAt(other, 2, ' Typed meanwhile.');
  await other.waitForResponse('**/save');
  await other.locator('.cm-line', { hasText: 'From one.' }).waitFor();
  assert.equal(await text(other), 'First. From one.\n\nMiddle. Typed meanwhile.\n\nLast. From two.');
  await other.keyboard.type('!');
  assert.match(await text(other), /meanwhile\.!/);
  await saved(other);
});

test('the author chooses when both changed the same passage', async () => {
  const { page, id } = await paper('It grows.\n\nThe end.');
  const other = await person();
  await go(other, id);
  await typeAt(page, 0, ' Fast.');
  await saved(page);
  await typeAt(other, 0, ' Slowly.');
  await said(other, /same passage was changed in another browser/);
  assert.equal(await other.locator('.clashes').count(), 0, 'nothing interrupts the typing');
  await other.click('#choose');
  await other.locator('.clashes').waitFor();
  if (process.env.SHOTS) await other.screenshot({ path: join(process.env.SHOTS, 'clash.png') });
  await other.click('dialog >> text=Decide later');
  await said(other, /same passage/);
  assert.match(await text(other), /Slowly/);
  await other.click('#choose');
  await other.locator('.clashes label', { hasText: 'Fast.' }).first().click();
  await other.click('text=Save with these choices');
  await said(other, /^Saved /);
  assert.equal(await text(other), 'It grows. Fast.\n\nThe end.');
});

test('coming back to a page shows what was written elsewhere', async () => {
  const { page, id } = await paper('First.\n\nLast.');
  const other = await person();
  await go(other, id);
  await typeAt(other, 0, ' From two.');
  await said(other, /^Saved /);
  await page.waitForTimeout(3000);
  await page.evaluate(() => dispatchEvent(new Event('focus')));
  await page.locator('.cm-line', { hasText: 'From two.' }).waitFor();
  await said(page, /^Saved /);
});
