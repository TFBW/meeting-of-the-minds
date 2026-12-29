import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { entries, identify, lacking, place, toBib, type Reference } from '../shared/reference.ts';
import { Store } from '../server/store.ts';
import * as git from '../server/git.ts';

let dir: string, store: Store;
before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'motm-library-'));
  store = new Store(dir);
  await store.open();
});
after(() => rm(dir, { recursive: true, force: true }));

const YEAST = {
  type: 'article',
  title: 'Yeast & {growth}: 50% faster',
  authors: 'Carlson, Tor\nThe Flask Group',
  year: '1913',
  container: 'Biochemische Zeitschrift',
  doi: 'https://doi.org/10.1000/ABC.1',
};
const one = async (id: string) => (await store.library.show()).items.find((i) => i.id === id)!;
const add = async (item: object) => (await store.library.add([item])).ids[0]!;
const bibOf = async (paper: string) => {
  const repo = await store.repo(paper);
  const entry = (await git.list(repo, await git.head(repo))).find((e) => e.name === 'refs.bib')!;
  return (await git.read(repo, [entry.oid]))[0]!.toString();
};

test('identifiers are recognised in what people paste', () => {
  assert.deepEqual(identify('https://doi.org/10.1000/ABC.1'), { doi: '10.1000/abc.1' });
  assert.deepEqual(identify('doi: 10.1000/x(1)y.'), { doi: '10.1000/x(1)y' });
  assert.deepEqual(identify('https://arxiv.org/pdf/2301.00001v2.pdf'), { arxiv: '2301.00001' });
  assert.deepEqual(identify('arXiv:hep-th/9901001'), { arxiv: 'hep-th/9901001' });
  assert.deepEqual(identify('https://example.org/a?b=c'), { url: 'https://example.org/a?b=c' });
  assert.equal(identify('the study B. mentioned, 10.1000/x'), null);
  assert.equal(identify('javascript:alert(1)'), null);
});

test('an item grows from a note to a reference, and keeps its history', async () => {
  const id = await add({ note: 'the yeast paper B. mentioned' });
  await store.library.edit(id, YEAST);
  const item = await one(id);
  assert.equal(item.doi, '10.1000/abc.1');
  assert.equal(item.note, 'the yeast paper B. mentioned');
  assert.deepEqual(lacking(item), []);
  assert.deepEqual(await store.library.add([{ doi: '10.1000/abc.1' }]), { ids: [id], already: [id] });
  await assert.rejects(store.library.edit(id, { doi: 'nonsense' }), /does not look like a DOI/);
  await assert.rejects(store.library.edit(id, { url: 'javascript:alert(1)' }), /web address/);
  await assert.rejects(store.library.edit(id, { type: 'constructor' }), /not known/);
  await assert.rejects(store.library.edit('ref-aaaaaaaaaaaaaaaa', {}), /not in your library/);
  // Any git can read the records, without the files.
  const copy = join(dir, 'copy');
  execFileSync('git', ['clone', '-q', join(dir, 'library/records.git'), copy]);
  assert.deepEqual(
    (await readdir(copy)).filter((n) => n !== '.git'),
    [`${id}.json`],
  );
});

test('files are kept once, outside git, and move to the removed folder', async () => {
  const [a, b] = [await add({ title: 'A' }), await add({ title: 'B' })];
  const data = Buffer.from('%PDF-1.4 pretend');
  await store.library.attach(a, '../../Süß: paper.pdf', data);
  await store.library.attach(b, 'same.pdf', data);
  const [file] = (await one(a)).files;
  assert.equal(file!.name, '.. .. Süß paper.pdf');
  assert.deepEqual((await store.library.file(a, file!.hash)).data, data);
  assert.equal((await readdir(join(dir, 'library/files'))).length, 1);
  await store.library.remove(a);
  assert.equal((await readdir(join(dir, 'library/files'))).length, 1);
  await store.library.detach(b, file!.hash);
  assert.equal((await readdir(join(dir, 'library/files'))).length, 0);
  assert.deepEqual(await readdir(join(dir, 'removed')), [`file-${file!.hash}`]);
  await assert.rejects(store.library.file(b, file!.hash), /not here/);
});

test('a paper gets its own copy of a reference, which can be brought up to date', async () => {
  const project = await store.createProject('Flasks');
  const paper = await store.createPaper(project, 'Filling a flask', 'md');
  const id = await add({ note: 'PRIVATE remark about somebody' });
  const { key } = await store.library.cite(id, paper);
  let bib = await bibOf(paper);
  assert.match(bib, /Details to be completed/);
  assert.doesNotMatch(bib, /PRIVATE/);
  assert.deepEqual((await one(id)).uses, [{ project, papers: [paper] }]);

  await store.library.edit(id, { ...YEAST, doi: '10.1000/other' });
  assert.equal((await store.library.cite(id, paper)).key, key);
  bib = await bibOf(paper);
  assert.equal(entries(bib).length, 1);
  assert.match(bib, /title = \{\{Yeast \\& growth : 50\\% faster\}\}/);
  assert.match(bib, /author = \{Carlson, Tor and \{The Flask Group\}\}/);

  await store.library.choose(id, project, false);
  assert.deepEqual((await one(id)).uses, []);
  await store.library.remove(id);
  assert.equal(await bibOf(paper), bib);
  await assert.rejects(store.library.cite(id, paper), /not in your library/);
});

test("an entry the author typed is never overwritten by someone else's", () => {
  const item = { ...YEAST, doi: '10.1000/abc.1', id: 'ref-aaaaaaaaaaaaaaaa', key: 'carlson1913', files: [], added: '2026-01-01' } as unknown as Reference;
  for (const f of ['arxiv', 'url', 'volume', 'issue', 'pages', 'publisher', 'note', 'quote']) (item as any)[f] ??= '';
  const before = '% my list\n@book{other, title={One {nested} thing}}\n\n';
  assert.equal(place(before + '@misc{carlson1913, title={Something else}}\n', item), null);
  const same = place(before + '@article{carlson1913, doi={10.1000/ABC.1}}\n\n@misc{z, title={Z}}\n', item)!;
  assert.deepEqual(
    entries(same).map((e) => e.key),
    ['other', 'carlson1913', 'z'],
  );
  assert.ok(same.startsWith(before));
  assert.equal(entries(same)[1]!.text + '\n', toBib(item));
  assert.equal(place('', item), toBib(item));
});
