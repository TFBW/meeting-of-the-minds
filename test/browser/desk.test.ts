import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Page } from 'playwright-core';
import { checkpoint, go, person, ready, saved, store, typeAt, url } from './setup.ts';

const shot = async (page: Page, name: string) => process.env.SHOTS && (await page.screenshot({ path: join(process.env.SHOTS, name + '.png'), fullPage: true }));

test('the desk, from empty to several papers', async () => {
  const page = await person();
  await page.goto(url());
  await page.fill('#name', 'Robin Vale');
  await page.click('#who button');
  await page.locator('#sample').waitFor();
  assert.equal(await page.locator('#writing').count(), 0);
  await shot(page, 'desk-empty');

  await page.click('text=New project');
  await page.fill('dialog input', 'Growth in closed vessels');
  await page.click('dialog >> text=Create');
  await page.locator('h1', { hasText: 'Growth in closed vessels' }).waitFor();
  await page.locator('#papers', { hasText: 'There are no papers here yet.' }).waitFor();
  const project = new URL(page.url()).hash.slice(1);
  await page.click('#screens >> text=Desk');
  await page.locator('#writing', { hasText: 'The papers you work on will appear here.' }).waitFor();

  const older = await store.createPaper(project, 'Counting cells', 'md');
  const newer = await store.createPaper(project, 'Filling a flask', 'md');
  await go(page, older);
  await typeAt(page, 0, '');
  await page.keyboard.press('Control+End');
  await page.keyboard.type('One.');
  await saved(page);
  await checkpoint(page, 'First count');
  // Saved times are in whole seconds.
  await page.waitForTimeout(1100);
  await go(page, newer);
  await page.keyboard.press('Control+End');
  await page.locator('.cm-content').press('Control+End');
  await page.keyboard.type('Two.');
  await saved(page);

  await page.click('#screens >> text=Desk');
  await page.locator('.last', { hasText: 'Filling a flask' }).waitFor();
  assert.match(await page.innerText('.last'), /Changed since the last checkpoint, “Started the paper”/);
  assert.match(await page.innerText('#writing li'), /Counting cells[\s\S]*No changes/);
  assert.match(await page.innerText('#projects li'), /Growth in closed vessels\s+2 papers/);
  await shot(page, 'desk');
  await page.click('#projects li a');
  await page.locator('#papers li').nth(1).waitFor();
  await shot(page, 'desk-project');
  await page.goBack();
  await page.click('.last .go');
  await ready(page);
  assert.equal(await page.textContent('#title'), 'Filling a flask');
});

test('renaming and removing, from a project', async () => {
  const project = await store.createProject('Old name');
  await store.createPaper(project, 'Unwanted', 'md');
  const page = await person();
  await page.goto(url('projects#' + project));
  await page.click('[aria-label="Rename Old name"]');
  await page.fill('dialog input', 'New name');
  await page.click('dialog .go');
  await page.locator('h1', { hasText: 'New name' }).waitFor();
  await page.click('[aria-label="Remove Unwanted"]');
  await page.click('dialog .go');
  await page.locator('#papers', { hasText: 'There are no papers here yet.' }).waitFor();
  await page.click('[aria-label="Remove New name"]');
  await page.click('dialog .go');
  await page.locator('h1', { hasText: /^Projects$/ }).waitFor();
  assert.equal(await page.locator('#projects', { hasText: 'New name' }).count(), 0);
  await page.goto(url('projects#' + project));
  await page.reload();
  await page.locator('#problem', { hasText: 'That project is not here.' }).waitFor();
});

test('the desk on a phone', async () => {
  const project = await store.createProject('Small screens');
  await store.createPaper(project, 'A paper with quite a long title, to see whether it wraps', 'md');
  const page = await person();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(url());
  await page.locator('.last').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await shot(page, 'desk-phone');
});

test('the top bar is the same everywhere', async () => {
  const project = await store.createProject('Places');
  const paper = await store.createPaper(project, 'A paper', 'md');
  const page = await person();
  const bar = async () => {
    const box = await page.locator('#screens').boundingBox();
    return { at: [box!.x, box!.y], lit: await page.innerText('#screens [aria-current]'), all: await page.locator('#screens a').allInnerTexts() };
  };
  await page.goto(url());
  await page.locator('.last').waitFor();
  const desk = await bar();
  assert.equal(desk.lit, 'Desk');
  assert.equal(desk.all[0], 'Desk');
  await page.click('#screens >> text=Projects');
  await page.locator('#projects a', { hasText: 'Places' }).waitFor();
  assert.deepEqual(await bar(), { ...desk, lit: 'Projects' });
  await shot(page, 'projects');
  await page.click('#screens >> text=Library');
  await page.locator('h1', { hasText: 'Library' }).waitFor();
  assert.deepEqual(await bar(), { ...desk, lit: 'Library' });
  await page.click('#screens >> text=Projects');
  await page.click('#projects a >> text=Places');
  await page.locator('h1', { hasText: 'Places' }).waitFor();
  await go(page, paper);
  assert.deepEqual(await bar(), { ...desk, lit: 'Projects' });
  await shot(page, 'bar-editor');
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, 'bar-editor-phone');
  await page.click('#screens >> text=Projects');
  await page.locator('h1', { hasText: /^Projects$/ }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
});
