import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { down, go, paper, person, ready, said, saved, text, typeAt, up } from './setup.ts';

test('unsaved words survive a reload', async () => {
  const { page, id } = await paper('One.');
  await typeAt(page, 0, ' Two.');
  await page.reload();
  await ready(page);
  assert.equal(await text(page), 'One. Two.');
  await said(page, /^Not saved yet/);
  await saved(page);
  const other = await person();
  await go(other, id);
  assert.equal(await text(other), 'One. Two.');
});

test('work goes on while the server is away', async () => {
  const { page } = await paper('One.');
  await down();
  try {
    await typeAt(page, 0, ' Two.');
    await page.click('#save');
    await said(page, /cannot be reached/);
    await page.keyboard.press('Control+End');
  } finally {
    await up();
  }
  await saved(page);
  assert.equal(await text(page), 'One. Two.');
});

test("a save whose answer was lost is not mistaken for someone else's", async () => {
  const { page, id } = await paper('One.');
  await typeAt(page, 0, ' Two.');
  await page.route('**/save', async (route) => (await route.fetch(), await route.abort('connectionrefused')), { times: 1 });
  await page.click('#save');
  await said(page, /cannot be reached/);
  await typeAt(page, 0, ' Three.');
  await page.reload();
  await ready(page);
  await saved(page);
  assert.equal(await text(page), 'One. Two. Three.');
  await page.click('#history');
  await page.locator('.versions li').first().waitFor();
  assert.equal(await page.locator('.versions li').count(), 4, `versions of ${id}`);
});

test('going back to an earlier version', async () => {
  const { page } = await paper('Good words.');
  await page.locator('.cm-content').fill('Bad words.');
  await saved(page);
  await page.locator('.cm-content').fill('Bad words, not even saved.');
  await page.click('#history');
  await page.locator('.versions li').nth(1).locator('button').click();
  await page.locator('ins', { hasText: 'Good words.' }).waitFor();
  if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, 'history.png') });
  await page.click('text=Go back to this version');
  await page.locator('dialog.wide').waitFor({ state: 'detached' });
  assert.equal(await text(page), 'Good words.');
  await page.click('#history');
  await page.locator('.versions li').nth(4).waitFor(); // what was unsaved became a version of its own
  await page.locator('.detail pre').waitFor();
});
