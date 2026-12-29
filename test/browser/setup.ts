// Starts a real server on real git repositories, and drives the pages in Chrome.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before } from 'node:test';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { serve } from '../../server/http.ts';
import { Store } from '../../server/store.ts';

export let store: Store;
let dir: string,
  server: ReturnType<typeof serve>,
  port = 0,
  browser: Browser;
export const pages = join(import.meta.dirname, '../../dist');
export const url = (path = '') => `http://localhost:${port}/${path}`;
export const up = async () => {
  server = serve(store, pages).listen(port, '127.0.0.1');
  await new Promise((ok) => server.once('listening', ok));
  port = (server.address() as AddressInfo).port;
};
export const down = async () => {
  server.closeAllConnections();
  await new Promise((ok) => server.close(ok));
};
before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'motm-browser-'));
  store = new Store(dir);
  await store.open();
  await up();
  browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' });
});
after(async () => {
  await browser?.close();
  await down();
  await rm(dir, { recursive: true, force: true });
});

let open: BrowserContext[] = [],
  complaints: string[] = [];
afterEach(async () => {
  await Promise.all(open.map((c) => c.close()));
  open = [];
  assert.deepEqual(complaints.splice(0), []);
});
/** A separate browser, with nothing kept from any other. */
export async function person(): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1360, height: 860 } });
  open.push(context);
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', (e) => complaints.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !/ERR_CONNECTION_REFUSED/.test(m.text()) && complaints.push(m.text()));
  return page;
}
/** Leaves out complaints that a test sets out to cause. */
export const expected = (words: RegExp) => void (complaints = complaints.filter((c) => !words.test(c)));
export const ready = (page: Page) => page.waitForSelector('body[data-ready]');
export const go = async (page: Page, id: string) => (await page.goto(url(id)), await ready(page));
export const text = (page: Page) =>
  page
    .locator('.cm-line')
    .allTextContents()
    .then((lines) => lines.join('\n'));
export const typeAt = async (page: Page, line: number, words: string) => {
  await page.locator('.cm-line').nth(line).click();
  await page.keyboard.press('End');
  await page.keyboard.type(words);
};
export const said = (page: Page, words: string | RegExp) => page.locator('#saved').filter({ hasText: words }).waitFor();
export const saved = async (page: Page) => (await page.keyboard.press('Control+s'), await said(page, /^Saved /));
export async function paper(words: string) {
  const project = await store.createProject('Project');
  const id = await store.createPaper(project, 'A paper', 'md');
  const page = await person();
  await go(page, id);
  await page.locator('.cm-content').fill(words);
  await saved(page);
  return { id, project, page };
}
/** Records a checkpoint. */
export async function checkpoint(page: Page, note: string) {
  await page.click('#history');
  await page.fill('dialog textarea', note);
  await page.click('text=Make checkpoint');
  await page.locator('.graph .working', { hasText: 'No changes yet' }).waitFor();
  await page.click('dialog >> text=Close');
}
/** Opens the checkpoint view, and gives the names in the diagram. */
export async function checkpoints(page: Page): Promise<string[]> {
  if (!(await page.locator('dialog.checkpoints[open]').count())) await page.click('#history');
  await page.locator('dialog.checkpoints[open] .graph .working').waitFor();
  return page.locator('.graph strong').allInnerTexts();
}
