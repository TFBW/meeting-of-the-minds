import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkpoint, checkpoints, down, go, paper, person, ready, said, saved, text, typeAt, up } from './setup.ts';

test('unsaved words survive a reload', async () => {
  const { page, id } = await paper('One.');
  await typeAt(page, 0, ' Two.');
  await page.reload();
  await ready(page);
  assert.equal(await text(page), 'One. Two.');
  await said(page, /^Saved /);
  const other = await person();
  await go(other, id);
  assert.equal(await text(other), 'One. Two.');
});

test('work goes on while the server is away', async () => {
  const { page } = await paper('One.');
  await down();
  try {
    await typeAt(page, 0, ' Two.');
    await said(page, /cannot be reached.*kept in this browser/);
  } finally {
    await up();
  }
  await said(page, /^Saved /); // it tries again by itself
  assert.equal(await text(page), 'One. Two.');
});

test("a save whose answer was lost is not mistaken for someone else's", async () => {
  const { page, id } = await paper('One.');
  await typeAt(page, 0, ' Two.');
  await page.route('**/save', async (route) => (await route.fetch(), await route.abort('connectionrefused')), { times: 1 });
  await said(page, /cannot be reached/);
  await typeAt(page, 0, ' Three.');
  await page.reload();
  await ready(page);
  await saved(page);
  assert.equal(await text(page), 'One. Two. Three.');
  const other = await person();
  await go(other, id);
  assert.equal(await text(other), 'One. Two. Three.');
});

test('checkpoints, and going back to one', async () => {
  const { page } = await paper('Good words.');
  await checkpoint(page, 'Good');
  assert.equal(await page.isDisabled('#checkpoint'), true);
  await page.locator('.cm-content').fill('Bad words.');
  await checkpoint(page, '');
  await page.locator('.cm-content').fill('Bad words, not in a checkpoint.');
  assert.deepEqual(await checkpoints(page), ['Since the last checkpoint', 'Edited paper.md', 'Good', 'Started the paper']);
  await page.locator('.detail ins', { hasText: 'not in a checkpoint' }).waitFor();
  if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, 'history.png') });
  await page.locator('.versions button', { hasText: 'Good' }).click();
  await page.locator('ins', { hasText: 'Good words.' }).waitFor();
  await page.click('text=Go back to this checkpoint');
  await page.locator('dialog.wide').waitFor({ state: 'detached' });
  assert.equal(await text(page), 'Good words.');
  const [now, before] = await checkpoints(page);
  assert.match(now!, /^Went back to the checkpoint of /);
  assert.equal(before, 'Before going back');
});
