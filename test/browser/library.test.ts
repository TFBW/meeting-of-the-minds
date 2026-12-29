import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Page } from 'playwright-core';
import { expected, go, person, store, url } from './setup.ts';

const shot = async (page: Page, name: string) => process.env.SHOTS && (await page.screenshot({ path: join(process.env.SHOTS, name + '.png'), fullPage: true }));
const said = (page: Page, words: string | RegExp) => page.locator('#state').filter({ hasText: words }).waitFor();
const names = (page: Page) => page.locator('#list strong').allInnerTexts();

/** The registries, as far as these tests know them. */
async function registries(page: Page) {
  const headers = { 'access-control-allow-origin': '*' };
  await page.route('https://api.crossref.org/**', (route) =>
    route.request().url().endsWith('10.1000%2Fyeast.1')
      ? route.fulfill({
          headers,
          json: {
            message: {
              type: 'journal-article',
              title: ['The growth of <i>yeast</i> &amp; others'],
              author: [{ family: 'Carlson', given: 'Tor' }, { name: 'The Flask Group' }],
              issued: { 'date-parts': [[1913, 2]] },
              'container-title': ['Journal of Flasks'],
              volume: '57',
              page: '313-334',
              publisher: 'Example Press',
            },
          },
        })
      : route.fulfill({ status: 404, headers, body: '' }),
  );
  await page.route('https://api.datacite.org/**', (route) => route.fulfill({ status: 404, headers, body: '' }));
  await page.route('https://openlibrary.org/**', (route) =>
    route.fulfill({
      headers,
      json: route.request().url().includes('ISBN:9780262033848')
        ? {
            'ISBN:9780262033848': {
              title: 'Vessels',
              subtitle: 'a history',
              authors: [{ name: 'Jan van der Berg' }, { name: 'Flask Society of Ghent' }],
              publishers: [{ name: 'Example Press' }],
              publish_date: 'August 2009',
            },
          }
        : {},
    }),
  );
}
/** A one-page PDF with these lines on it, the first one large. */
function pdf(...lines: string[]): Buffer {
  return pages(1, ...lines);
}
/** The same page, this many times. */
function pages(count: number, ...lines: string[]): Buffer {
  const words = lines.map((l, i) => `BT /F1 ${i ? 10 : 22} Tf 40 ${740 - i * 40} Td (${l}) Tj ET`).join('\n');
  const parts = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${'3 0 R '.repeat(count)}] /Count ${count} >>`,
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${words.length} >>\nstream\n${words}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const at = parts.map((p, i) => {
    const start = out.length;
    out += `${i + 1} 0 obj\n${p}\nendobj\n`;
    return start;
  });
  const table = out.length;
  out += `xref\n0 6\n0000000000 65535 f \n${at.map((a) => String(a).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
const file = (name: string, buffer: Buffer | string) => ({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(buffer) });
async function open(): Promise<Page> {
  const page = await person();
  await registries(page);
  await page.goto(url('library'));
  await page.waitForSelector('body[data-ready]');
  return page;
}
const put = async (page: Page, words: string) => {
  await page.fill('#new', words);
  await page.click('#add .go');
};

test('from finding a paper to citing it', async () => {
  const project = await store.createProject('Growth in closed vessels');
  const paper = await store.createPaper(project, 'Filling a flask', 'md');
  const page = await open();
  await page.locator('#none', { hasText: 'Nothing is saved yet.' }).waitFor();
  await shot(page, 'library-empty');

  // A note comes first, and becomes a reference when its DOI is found.
  await put(page, 'the yeast paper B. mentioned');
  await said(page, 'Saved.');
  await page.locator('#list a[aria-current]', { hasText: 'Note' }).waitFor();
  await page.fill('#field-doi', 'https://doi.org/10.1000/YEAST.1');
  await page.keyboard.press('Tab');
  await said(page, 'Filled in the details that were empty.');
  assert.equal(await page.innerText('#item h2'), 'The growth of yeast & others');
  assert.equal(await page.inputValue('#field-authors'), 'Carlson, Tor\nThe Flask Group');
  await page.locator('#list a', { hasText: 'Ready to cite' }).waitFor();
  await shot(page, 'library-item');
  await page.click('text=They are right');
  await page.locator('.check').waitFor({ state: 'detached' });

  await page.selectOption('[aria-label="Add to a project"]', { label: 'Growth in closed vessels' });
  await page.click('[aria-label="Add reference in Filling a flask"]');
  await said(page, 'can now cite this as carlson1913');
  await shot(page, 'library-used');
  await go(page, paper);
  await page.locator('.cm-content').press('Control+End');
  await page.keyboard.type('Yeast grows [@carlson1913].');
  await page.locator('.refs', { hasText: 'Carlson, T. and The Flask Group (1913). The growth of yeast & others. Journal of Flasks 57, 313' }).waitFor();
});

test('PDFs fill in their own details, and the same one is not saved twice', async () => {
  const page = await open();
  const known = pdf('Some large title for a paper', 'https://doi.org/10.1000/yeast.1');
  await page.setInputFiles('#pick', [
    file('known.pdf', known),
    file('scan_of_1802.pdf', pdf('x')),
    file('titled.pdf', pdf('A paper without any number', 'by nobody')),
  ]);
  await said(page, /^Saved 2 items\. 1 was already here\.$/); // the first test saved the same DOI
  assert.deepEqual((await names(page)).slice(0, 2), ['A paper without any number', 'scan of 1802']);
  await page.click('#list >> text=The growth of yeast');
  const [popup] = await Promise.all([page.waitForEvent('popup'), page.click('text=Open PDF')]);
  await popup.close();
  const link = await page.locator('#item li a', { hasText: 'known.pdf' }).getAttribute('href');
  const reply = await page.request.get(url(link!.slice(1)));
  assert.equal(reply.headers()['content-type'], 'application/pdf');
  assert.deepEqual(await reply.body(), known);
  await page.setInputFiles('#pick', [file('again.pdf', known)]);
  await said(page, '1 was already here.');
  assert.equal(await page.locator('#item li', { hasText: '.pdf' }).count(), 1);

  await page.click('[aria-label="Remove known.pdf"]');
  await page.click('dialog .go');
  await page.locator('#item >> text=Open PDF').waitFor({ state: 'detached' });
});

test('books are found by ISBN, and what the author typed is kept', async () => {
  const page = await open();
  await page.setInputFiles('#pick', [file('vessels.pdf', pages(80, 'The largest words here', 'ISBN-13: 978-0-262-03384-8'))]);
  await said(page, 'Saved 1 item.');
  assert.equal(await page.innerText('#item h2'), 'Vessels: a history');
  assert.equal(await page.inputValue('#field-type'), 'book');
  assert.equal(await page.inputValue('#field-authors'), 'van der Berg, Jan\nFlask Society of Ghent');
  assert.equal(await page.inputValue('#field-year'), '2009');
  await page.click('text=Remove from library');
  await page.click('dialog .go');
  await said(page, 'Removed.');

  // A book with no ISBN inside, whose title was put right by hand. The rest comes from the ISBN.
  await page.setInputFiles('#pick', [file('from-the-author.pdf', pages(80, 'Not really the title of it'))]);
  await said(page, 'Saved 1 item.');
  assert.equal(await page.inputValue('#field-type'), 'book');
  await page.fill('#field-title', 'My own title');
  await page.fill('#field-note', 'ISBN in the note');
  await page.fill('#field-isbn', '0-262-03384-4');
  await page.keyboard.press('Tab');
  await said(page, 'Filled in the details that were empty.');
  assert.equal(await page.inputValue('#field-isbn'), '9780262033848');
  assert.equal(await page.inputValue('#field-title'), 'My own title');
  assert.equal(await page.inputValue('#field-note'), 'ISBN in the note');
  assert.equal(await page.inputValue('#field-publisher'), 'Example Press');
  await page.locator('#item >> text=Open PDF').waitFor();
  await shot(page, 'library-book');
  await put(page, 'ISBN 978-0-262-03384-8');
  await said(page, 'That was already in your library.');
  await page.fill('#field-isbn', '978-0-262-03384-9');
  await page.locator('#field-isbn').blur();
  await page.locator('#problem', { hasText: 'does not look like an ISBN' }).waitFor();
  expected(/status of (404|400)/);
});

test('a .bib file, a web page, searching and removing', async () => {
  const page = await open();
  await page.setInputFiles('#pick', [
    file(
      'mine.bib',
      '@book{knuth84, author={Donald E. Knuth}, title={The {\\TeX}book}, year=1984, publisher={Addison-Wesley}}\n@misc{x, title={G\\"odel}, author={van der Berg, Jan and others}}',
    ),
  ]);
  await said(page, 'Saved 2 items.');
  await page.fill('#search', 'knuth');
  assert.deepEqual(await names(page), ['The TeXbook']);
  await page.click('#list a');
  assert.equal(await page.inputValue('#field-authors'), 'Knuth, Donald E.');
  await page.fill('#search', 'nothing like this');
  await page.locator('#none', { hasText: 'Nothing here matches' }).waitFor();
  await page.fill('#search', '');

  // What the bookmark sends is saved only after asking.
  const sent = encodeURIComponent(JSON.stringify({ url: 'https://example.org/flasks', title: 'All about flasks', quote: 'Flasks fill.' }));
  await page.goto(url('library#save=' + sent));
  await page.locator('dialog', { hasText: 'All about flasks' }).waitFor();
  await page.click('dialog >> text=Cancel');
  assert.equal(await page.locator('#list a', { hasText: 'All about flasks' }).count(), 0);
  await page.goto(url('library#save=' + sent));
  await page.click('dialog .go');
  await page.locator('#list a[aria-current]', { hasText: 'All about flasks' }).waitFor();
  assert.equal(await page.inputValue('#field-quote'), 'Flasks fill.');
  await page.selectOption('#show', 'Ready to cite');
  assert.ok((await names(page)).includes('All about flasks'));

  await page.click('text=Remove from library');
  await page.click('dialog .go');
  await said(page, 'Removed.');
  assert.ok(!(await names(page)).includes('All about flasks'));
});

test('mistakes and lost connections are explained, and lose nothing', async () => {
  const page = await open();
  await put(page, '10.1000/unknown');
  await said(page, 'The registries do not know that number.');
  assert.equal(await page.inputValue('#field-doi'), '10.1000/unknown');
  await page.fill('#field-url', 'not an address');
  await page.locator('#field-url').blur();
  await page.locator('#problem', { hasText: 'A web address has to start with' }).waitFor();
  assert.equal(await page.inputValue('#field-url'), '');
  expected(/status of (404|400)/);
});

test('a registry that is down holds nothing up, and the details can be fetched later', async () => {
  const page = await open();
  let down = true;
  await page.route('https://api.datacite.org/dois/*2001.0000*', (route) =>
    down
      ? route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, body: '' })
      : route.fulfill({
          headers: { 'access-control-allow-origin': '*' },
          json: { data: { attributes: { titles: [{ title: 'Real title' }], creators: [{ familyName: 'Ito', givenName: 'K.' }], publicationYear: 2020 } } },
        }),
  );
  await page.setInputFiles('#pick', [
    file('one.pdf', pdf('Words that are only a guess', 'arXiv:2001.00001v2')),
    file('two.pdf', pdf('Another guess at the title', 'arXiv:2001.00002')),
  ]);
  await said(page, 'Saved 2 items.');
  assert.deepEqual((await names(page)).slice(0, 2), ['Another guess at the title', 'Words that are only a guess']);
  down = false;
  await page.click('text=Look them up');
  await said(page, 'Filled in 2 items. 1 could not be found just now.');
  assert.deepEqual((await names(page)).slice(0, 2), ['Real title', 'Real title']);
  expected(/status of (404|503)/);
});

test('the library on a phone', async () => {
  const page = await open();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#list a').first().waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await shot(page, 'library-phone');
  await page.locator('#list a').first().click();
  await page.locator('#back').waitFor();
  assert.equal(await page.locator('#list').isVisible(), false);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await shot(page, 'library-phone-item');
  await page.click('#back');
  await page.locator('#list a').first().waitFor();
});
