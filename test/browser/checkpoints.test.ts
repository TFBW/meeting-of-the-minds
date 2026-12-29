import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Page } from 'playwright-core';
import { checkpoint, checkpoints, paper, person, saved, text, url } from './setup.ts';

const write = (page: Page, words: string) => page.locator('.cm-content').fill(words);
const pick = (page: Page, name: string) => page.locator('.graph button', { hasText: name }).click();
const settled = (page: Page, base: string) => page.locator('.detail', { hasText: `Based on "${base}"` }).waitFor();
const shot = async (page: Page, name: string) => process.env.SHOTS && (await page.screenshot({ path: join(process.env.SHOTS, name + '.png') }));

test('making checkpoints, switching and branching', async () => {
  const { page } = await paper('Good words.');
  assert.match((await page.getAttribute('#history', 'class'))!, /more/);
  await checkpoint(page, 'Good\n\nBecause they are.');
  assert.doesNotMatch((await page.getAttribute('#history', 'class')) ?? '', /more/);
  await write(page, 'Bad words.');
  await checkpoint(page, '');
  await write(page, 'Bad words, not in a checkpoint.');
  assert.deepEqual(await checkpoints(page), ['Started the paper', 'Good', 'Edited paper.md', 'Working set']);
  await page.locator('.detail ins', { hasText: 'not in a checkpoint' }).waitFor();
  await shot(page, 'working');

  await pick(page, 'Good');
  await page.locator('.comment', { hasText: 'Because they are.' }).waitFor();
  await page.locator('.detail ins', { hasText: 'Good words.' }).waitFor();
  await page.click('text=Switch to this checkpoint');
  await page.click('.detail >> text=Cancel');
  await page.click('text=Switch to this checkpoint');
  await shot(page, 'switch');
  await page.fill('.detail textarea', 'Unfinished');
  await page.click('text=Make checkpoint and switch');
  await settled(page, 'Good');
  assert.equal(await text(page), 'Good words.');
  await page.click('dialog >> text=Close');

  await write(page, 'Better words.');
  await page.click('#history');
  await page.locator('.detail', { hasText: 'starts a branch' }).waitFor();
  await page.fill('.detail textarea', 'Better');
  await page.keyboard.press('Control+Enter');
  await settled(page, 'Better');
  assert.deepEqual((await checkpoints(page)).toSorted(), ['Better', 'Edited paper.md', 'Good', 'Started the paper', 'Unfinished', 'Working set']);
  await shot(page, 'branch');

  // The branch left behind can be picked up again, and discarding leaves no trace.
  await page.click('dialog >> text=Close');
  await write(page, 'Never mind.');
  await page.click('#history');
  await pick(page, 'Unfinished');
  await page.click('text=Switch to this checkpoint');
  await page.click('text=Discard them and switch');
  await settled(page, 'Unfinished');
  assert.equal(await text(page), 'Bad words, not in a checkpoint.');
  assert.equal((await checkpoints(page)).length, 6);
  await page.click('dialog >> text=Close');
  await saved(page);
});

test('the editor warns about an earlier checkpoint', async () => {
  const { page } = await paper('One.');
  const warning = (words: string) => page.locator('#earlier', { hasText: words }).waitFor();
  await checkpoint(page, 'First');
  await write(page, 'Two.');
  await checkpoint(page, 'Second');
  assert.equal(await page.isVisible('#earlier'), false);
  await page.click('#history');
  await pick(page, 'First');
  await page.click('text=Switch to this checkpoint');
  await settled(page, 'First');
  await page.click('dialog >> text=Close');
  await warning('This is an earlier checkpoint, "First"');
  await shot(page, 'earlier');
  await page.reload();
  await warning('you will create a new branch');
  await page.click('#latest');
  await page.locator('#earlier').waitFor({ state: 'hidden' });
  assert.equal(await text(page), 'Two.');

  await page.click('#history');
  await pick(page, 'First');
  await page.click('text=Switch to this checkpoint');
  await settled(page, 'First');
  await page.click('dialog >> text=Close');
  await write(page, 'Three.');
  await warning('You are editing an earlier checkpoint, "First"');
  assert.equal(await page.isVisible('#latest'), false);
  await saved(page);
  await warning('Your next checkpoint will start a new branch');
  await shot(page, 'earlier-edited');
  await checkpoint(page, 'Third');
  assert.equal(await page.isVisible('#earlier'), false);
});

test('a checkpoint that fails says so and can be tried again', async () => {
  const { page } = await paper('Words.');
  await page.route('**/checkpoint', (route) => route.abort('connectionrefused'), { times: 1 });
  await page.click('#history');
  await page.fill('.detail textarea', 'Kept note');
  await page.click('text=Make checkpoint');
  await page.locator('.detail [role=alert]', { hasText: 'cannot be reached' }).waitFor();
  assert.equal(await page.inputValue('.detail textarea'), 'Kept note');
  await page.click('text=Make checkpoint');
  await settled(page, 'Kept note');
});

test('a file added or removed is named as such', async () => {
  const { page, id } = await paper('Words.');
  await checkpoint(page, 'First');
  await page.setInputFiles('#pick', { name: 'new.csv', mimeType: 'text/csv', buffer: Buffer.from('a,b') });
  await page.locator('#files button', { hasText: 'refs.bib' }).click();
  await page.click('#remove');
  await page.click('#ask .go');
  await page.click('#history');
  await page.locator('.change').nth(1).waitFor();
  assert.deepEqual(await page.locator('.change h4').allInnerTexts(), ['addednew.csv', 'removedrefs.bib']);
  const other = await person();
  await other.setViewportSize({ width: 420, height: 800 });
  await other.goto(url(id));
  await other.click('#history');
  await other.locator('.change').first().waitFor();
  await shot(other, 'phone');
});
