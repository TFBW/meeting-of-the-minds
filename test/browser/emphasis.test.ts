import assert from 'node:assert/strict';
import { test } from 'node:test';
import { go, person, store, text } from './setup.ts';

for (const [format, bold, italic] of [
  ['tex', '\\textbf{word}', '\\emph{word}'],
  ['md', '**word**', '*word*'],
] as const)
  test(`bold and italic go on and off again (${format})`, async () => {
    const page = await person();
    await go(page, await store.createPaper(await store.createProject('Project'), 'A paper', format));
    const editor = page.locator('.cm-content'),
      press = (name: string) => page.click(`#ins >> text=${name}`);
    await editor.fill('word');
    await page.keyboard.press('Control+a');
    await press('Bold');
    assert.equal(await text(page), bold);
    await press('Bold');
    assert.equal(await text(page), 'word');
    await page.keyboard.press('Control+i');
    assert.equal(await text(page), italic);
    await page.keyboard.press('Control+i');
    assert.equal(await text(page), 'word');
    await page.keyboard.press('Control+z');
    assert.equal(await text(page), italic);

    // With nothing selected: a stand-in comes and goes, or the key ends what it started.
    await editor.fill('');
    await press('Bold');
    assert.equal(await text(page), bold.replace('word', 'bold'));
    await press('Bold');
    assert.equal((await text(page)).trim(), '');
    await page.keyboard.press('Control+b');
    await page.keyboard.type('word');
    await page.keyboard.press('Control+b');
    await page.keyboard.type(' next');
    assert.equal(await text(page), bold + ' next');
  });
