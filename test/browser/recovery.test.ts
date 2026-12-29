import assert from 'node:assert/strict';
import { test } from 'node:test';
import { down, go, paper, person, ready, said, saved, text, typeAt, up } from './setup.ts';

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
