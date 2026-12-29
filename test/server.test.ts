import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { serve } from '../server/http.ts';
import { Store } from '../server/store.ts';
import { arrange } from '../web/graph.ts';

let dir: string, url: string, server: ReturnType<typeof serve>;
before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'motm-test-'));
  const store = new Store(dir);
  await store.open();
  server = serve(store, join(dir, 'nothing')).listen(0, '127.0.0.1');
  await new Promise((ok) => server.once('listening', ok));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  server.close();
  await rm(dir, { recursive: true, force: true });
});

async function call(method: string, path: string, body?: unknown, status = 200): Promise<any> {
  const res = await fetch(url + '/api' + path, {
    method,
    ...(method === 'GET' ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) }),
  });
  const text = await res.text();
  assert.equal(res.status, status, text);
  return JSON.parse(text);
}
const fileOf = (item: any, name: string) => item.files.find((f: any) => f.name === name);
async function paper(files?: object[]) {
  const project = (await call('POST', '/projects', { title: 'Test project' })).id;
  const { id } = await call('POST', `/projects/${project}/papers`, { title: 'A paper', format: 'md' });
  let { head } = await call('GET', `/items/${id}`);
  if (files) head = (await call('POST', `/items/${id}/save`, { base: head, files })).head;
  return { project, id, head };
}

test('a project holds papers, and both start with a version', async () => {
  await call('PUT', '/me', { name: 'Ada Example' });
  const { project, id } = await paper();
  const mine = (await call('GET', '/projects')).find((p: any) => p.id === project);
  assert.deepEqual(
    mine.papers.map((p: any) => [p.id, p.title]),
    [[id, 'A paper']],
  );
  const [first] = (await call('GET', `/items/${id}/history`)).checkpoints;
  assert.equal(first.author, 'Ada Example');
  assert.match(fileOf(await call('GET', `/items/${id}`), 'paper.md').text, /Ada Example/);
});

test('titles with special characters make valid starting files', async () => {
  const { project } = await paper();
  const { id } = await call('POST', `/projects/${project}/papers`, { title: 'Cost: 50% of "R&D" \\ {x}', format: 'tex' });
  assert.match(fileOf(await call('GET', `/items/${id}`), 'paper.tex').text, /\\title\{Cost: 50\\% of "R\\&D" \\textbackslash  \\\{x\\\}\}/);
});

test('saving records text, binary files and removals', async () => {
  const { id, head } = await paper();
  const bytes = Buffer.from([0, 255, 10, 13, 10, 7]);
  const one = await call('POST', `/items/${id}/save`, {
    base: head,
    files: [
      { name: 'fig 1.png', data: bytes.toString('base64') },
      { name: 'notes.md', text: 'one\r\ntwo\n' },
    ],
  });
  let item = await call('GET', `/items/${id}`);
  assert.equal(item.head, one.head);
  assert.equal(fileOf(item, 'notes.md').text, 'one\ntwo\n');
  const got = await fetch(`${url}/api/items/${id}/file/fig%201.png`);
  assert.deepEqual(Buffer.from(await got.arrayBuffer()), bytes);
  assert.match(got.headers.get('content-security-policy')!, /sandbox/);
  await call('POST', `/items/${id}/save`, { base: one.head, files: [{ name: 'notes.md', removed: true }] });
  item = await call('GET', `/items/${id}`);
  assert.equal(fileOf(item, 'notes.md'), undefined);
});

test('saving nothing new makes no version', async () => {
  const { id, head } = await paper([{ name: 'a.md', text: 'x\n' }]);
  assert.equal((await call('POST', `/items/${id}/save`, { base: head, files: [{ name: 'a.md', text: 'x\n' }] })).head, head);
});

test('repeating a save after a lost reply does no harm', async () => {
  const { id, head } = await paper([{ name: 'a.md', text: 'x\n' }]);
  const body = { base: head, files: [{ name: 'a.md', text: 'y\n' }] };
  const first = await call('POST', `/items/${id}/save`, body);
  assert.equal((await call('POST', `/items/${id}/save`, body)).head, first.head);
});

const PARTS = 'First.\n\nSecond.\n\nThird.\n';
test('edits to separate passages are merged', async () => {
  const { id, head } = await paper([{ name: 'a.md', text: PARTS }]);
  await call('POST', `/items/${id}/save`, { base: head, files: [{ name: 'a.md', text: PARTS.replace('First', 'FIRST') }] });
  const second = await call('POST', `/items/${id}/save`, { base: head, files: [{ name: 'a.md', text: PARTS.replace('Third', 'THIRD') }] });
  assert.equal(second.merged, true);
  assert.equal(fileOf(await call('GET', `/items/${id}`), 'a.md').text, 'FIRST.\n\nSecond.\n\nTHIRD.\n');
});

test('edits to the same passage are returned for the author to settle, and nothing is saved', async () => {
  const { id, head } = await paper([{ name: 'a.md', text: PARTS }]);
  const theirs = await call('POST', `/items/${id}/save`, { base: head, files: [{ name: 'a.md', text: PARTS.replace('Second', 'Theirs') }] });
  const mine = await call('POST', `/items/${id}/save`, { base: head, files: [{ name: 'a.md', text: PARTS.replace('Second', 'Mine') }] });
  assert.deepEqual(mine, { head: theirs.head, clashes: [{ name: 'a.md', passages: ['First.\n\n', { mine: 'Mine.\n', theirs: 'Theirs.\n' }, '\nThird.\n'] }] });
  assert.equal((await call('GET', `/items/${id}`)).head, theirs.head);
});

test('settling a clash keeps the chosen words and everything else both sides did', async () => {
  const { id, head } = await paper([
    { name: 'a.md', text: PARTS },
    { name: 'b.md', text: 'b\n' },
  ]);
  await call('POST', `/items/${id}/save`, {
    base: head,
    files: [
      { name: 'a.md', text: 'Top.\n\n' + PARTS.replace('Second', 'Theirs') },
      { name: 'b.md', text: 'theirs\n' },
    ],
  });
  const mine = {
    base: head,
    files: [
      { name: 'a.md', text: PARTS.replace('Second', 'Mine') },
      { name: 'b.md', text: 'mine\n' },
      { name: 'c.md', text: 'c\n' },
    ],
  };
  const { head: against, clashes } = await call('POST', `/items/${id}/save`, mine);
  assert.equal(clashes.length, 2);
  const answer = [
    { name: 'a.md', text: 'Top.\n\nFirst.\n\nMine and theirs.\n\nThird.\n' },
    { name: 'b.md', theirs: true },
  ];
  assert.equal(
    (await call('POST', `/items/${id}/save`, { ...mine, settled: { against: head, files: answer } })).clashes.length,
    2,
    'answers to an older version do not count',
  );
  assert.equal((await call('POST', `/items/${id}/save`, { ...mine, settled: { against, files: answer } })).merged, true);
  const item = await call('GET', `/items/${id}`);
  assert.deepEqual(
    ['a.md', 'b.md', 'c.md'].map((n) => fileOf(item, n).text),
    [answer[0]!.text, 'theirs\n', 'c\n'],
  );
});

test('text that looks like a conflict marker is left alone', async () => {
  const tricky = `${'<'.repeat(20)} x\n${'='.repeat(20)}\n${'>'.repeat(20)} x\n\nLast\n`;
  const { id, head } = await paper([{ name: 'a.md', text: tricky }]);
  await call('POST', `/items/${id}/save`, { base: head, files: [{ name: 'a.md', text: tricky.replace('Last', 'Theirs') }] });
  const { clashes } = await call('POST', `/items/${id}/save`, { base: head, files: [{ name: 'a.md', text: tricky.replace('Last', '') }] });
  assert.deepEqual(clashes[0].passages.at(-1), { mine: '\n', theirs: 'Theirs\n' });
  assert.equal(clashes[0].passages[0], tricky.replace('Last\n', ''));
});

test('a file one side removed and the other changed is a clash', async () => {
  const { id, head } = await paper([{ name: 'a.md', text: 'x\n' }]);
  await call('POST', `/items/${id}/save`, { base: head, files: [{ name: 'a.md', text: 'y\n' }] });
  const { clashes } = await call('POST', `/items/${id}/save`, { base: head, files: [{ name: 'a.md', removed: true }] });
  assert.deepEqual(clashes, [{ name: 'a.md', mine: 'removed', theirs: 'changed' }]);
});

test('twenty saves at once all land', async () => {
  const { id, head } = await paper();
  await Promise.all(Array.from({ length: 20 }, (_, i) => call('POST', `/items/${id}/save`, { base: head, files: [{ name: `n${i}.md`, text: `${i}\n` }] })));
  assert.equal((await call('GET', `/items/${id}`)).files.filter((f: any) => /^n\d/.test(f.name)).length, 20);
});

test('a version shows its changes by word and can be brought back', async () => {
  const { id, head } = await paper([{ name: 'a.md', text: 'The cat sat.\n' }]);
  assert.deepEqual(await call('POST', `/items/${id}/checkpoint`, { note: 'Cat' }), { made: true });
  const { current: cat } = await call('GET', `/items/${id}/history`);
  const next = await call('POST', `/items/${id}/save`, {
    base: head,
    files: [
      { name: 'a.md', text: 'The dog sat.\n' },
      { name: 'b.md', text: 'new\n' },
    ],
  });
  const changes = await call('GET', `/items/${id}/changes/working`);
  assert.deepEqual(changes[0].pieces, [
    { kind: 'same', text: 'The ' },
    { kind: 'removed', text: 'cat' },
    { kind: 'added', text: 'dog' },
    { kind: 'same', text: ' sat.\n' },
  ]);
  assert.equal(changes[1].status, 'added');
  await call('PUT', `/items/${id}/title`, { title: 'New title' });
  const { head: now } = await call('GET', `/items/${id}`);
  await call('POST', `/items/${id}/switch`, { base: next.head, to: cat, note: '' }, 409);
  await call('POST', `/items/${id}/switch`, { base: now, to: cat }, 409);
  await call('POST', `/items/${id}/switch`, { base: now, to: now, note: '' }, 404);
  await call('POST', `/items/${id}/switch`, { base: now, to: cat, note: '' });
  const item = await call('GET', `/items/${id}`);
  assert.equal(fileOf(item, 'a.md').text, 'The cat sat.\n');
  assert.equal(fileOf(item, 'b.md'), undefined);
  assert.equal(item.title, 'New title');
  assert.equal(item.unrecorded, false);
  const { current, checkpoints } = await call('GET', `/items/${id}/history`);
  assert.equal(current, cat);
  assert.deepEqual(
    checkpoints.map((v: any) => v.note),
    ['Started the paper', 'Cat', 'Edited a.md, b.md'],
  );
});

test('saving makes no checkpoint until one is asked for', async () => {
  const { id, head } = await paper([{ name: 'a.md', text: 'x\n' }]);
  const later = await call('POST', `/items/${id}/save`, { base: head, files: [{ name: 'a.md', text: 'y\n' }] });
  assert.equal((await call('GET', `/items/${id}/history`)).checkpoints.length, 1);
  assert.equal((await call('GET', `/items/${id}`)).unrecorded, true);
  assert.deepEqual(await call('POST', `/items/${id}/checkpoint`, {}), { made: true });
  assert.deepEqual(await call('POST', `/items/${id}/checkpoint`, {}), { made: false });
  assert.equal((await call('GET', `/items/${id}/history`)).checkpoints[1].note, 'Edited a.md');
  // A browser that last saved before the checkpoint can carry on.
  const next = await call('POST', `/items/${id}/save`, { base: later.head, files: [{ name: 'b.md', text: 'z\n' }] });
  assert.equal(next.merged, false);
});

test('the first version shows its changes too', async () => {
  const { id } = await paper();
  const { current } = await call('GET', `/items/${id}/history`);
  assert.equal((await call('GET', `/items/${id}/changes/${current}`)).find((c: any) => c.name === 'paper.md').status, 'added');
});

test('removing a paper takes it off the project but keeps its files', async () => {
  const { project, id } = await paper();
  await call('POST', `/items/${id}/remove`);
  assert.deepEqual((await call('GET', '/projects')).find((p: any) => p.id === project).papers, []);
  await call('GET', `/items/${id}`, undefined, 404);
  assert.ok((await readdir(join(dir, 'removed'))).some((n) => n.startsWith(id)));
});

test('ordinary git can copy a paper with its history', async () => {
  const { id } = await paper([{ name: 'a.md', text: 'x\n' }]);
  await call('POST', `/items/${id}/checkpoint`, { note: 'One' });
  const copy = join(dir, 'copy');
  execFileSync('git', ['clone', '-q', join(dir, 'papers', id + '.git'), copy]);
  assert.equal(execFileSync('git', ['-C', copy, 'log', '--oneline']).toString().trim().split('\n').length, 2);
  execFileSync('git', ['-C', copy, 'fsck', '--strict']);
});

test('unsafe names, ids and callers are refused', async () => {
  const { id, head } = await paper();
  for (const name of ['../x.md', '.git', 'a/b.md', 'paper.json', 'x\ny.md', 'x\0.md', ' x.md', '-x.md', ''])
    await call('POST', `/items/${id}/save`, { base: head, files: [{ name, text: '' }] }, 400);
  await call('POST', `/items/${id}/save`, { base: '--help', files: [] }, 400);
  await call('GET', '/items/paper-..', undefined, 404);
  const raw = (headers: Record<string, string>, method = 'GET') =>
    new Promise<number>((ok) => request(url + '/api/me', { method, headers }, (r) => (r.resume(), ok(r.statusCode!))).end());
  assert.equal(await raw({ host: 'evil.example' }), 403);
  assert.equal(await raw({ origin: 'https://evil.example' }), 403);
  assert.equal(await raw({ 'content-type': 'text/plain' }, 'PUT'), 415);
  assert.equal((await fetch(url + '/..%2fsettings.json')).status, 404);
});

test('every branch stays, and an ordinary clone brings them all', async () => {
  const { project, id } = await paper();
  const record = async (text: string) => {
    const { head } = await call('GET', `/items/${id}`);
    await call('POST', `/items/${id}/save`, { base: head, files: [{ name: 'a.md', text }] });
    await call('POST', `/items/${id}/checkpoint`, { note: text });
    return (await call('GET', `/items/${id}/history`)).current;
  };
  const go = async (to: string) => call('POST', `/items/${id}/switch`, { base: (await call('GET', `/items/${id}`)).head, to });
  const one = await record('one');
  const two = await record('two');
  await go(one);
  assert.equal(fileOf(await call('GET', `/items/${id}`), 'a.md').text, 'one');
  const three = await record('three');
  await go(one);
  await record('four');
  await go(two);
  const five = await record('five');
  const { current, checkpoints } = await call('GET', `/items/${id}/history`);
  assert.equal(current, five);
  const parent = (note: string) => checkpoints.find((c: any) => c.note === note).parents[0];
  assert.deepEqual([parent('two'), parent('three'), parent('four'), parent('five')], [one, one, one, two]);
  const copy = join(dir, 'branches');
  execFileSync('git', ['clone', '-q', join(dir, 'papers', id + '.git'), copy]);
  const branches = execFileSync('git', ['-C', copy, 'branch', '-r', '--format=%(refname:short)']).toString().trim().split('\n');
  assert.equal(branches.filter((b) => b.includes('line-')).length, 2, 'one branch for each line left behind');
  assert.ok(branches.includes(`origin/line-${three.slice(0, 12)}`));
  assert.ok((await call('GET', '/projects')).find((p: any) => p.id === project).papers.some((p: any) => p.id === id));
});

test('data from the first format keeps its newest title', async () => {
  const old = join(dir, 'old');
  const store = new Store(old);
  await store.open();
  const id = await store.createProject('Old title');
  const repo = join(old, 'projects', id + '.git');
  const { current } = await store.history(id);
  await store.save(id, current, [{ name: 'a.md', data: Buffer.from('kept') }]);
  // The first format recorded a new title as a checkpoint, and left the working files as they were.
  const copy = join(dir, 'edit');
  const git = (...args: string[]) => execFileSync('git', ['-C', copy, '-c', 'user.name=x', '-c', 'user.email=x@localhost', ...args]);
  execFileSync('git', ['clone', '-q', repo, copy]);
  await writeFile(join(copy, 'project.json'), (await readFile(join(copy, 'project.json'), 'utf8')).replace('Old title', 'New title'));
  git('commit', '-qam', 'Renamed');
  git('push', '-q', 'origin', 'main');
  const settings = join(old, 'settings.json');
  await writeFile(settings, (await readFile(settings, 'utf8')).replace('"format": 2', '"format": 1'));
  assert.equal((await store.meta(id)).title, 'Old title');
  await store.open();
  assert.equal((await store.meta(id)).title, 'New title');
  assert.deepEqual(await store.unrecorded(id), ['a.md']);
  assert.match(await readFile(settings, 'utf8'), /"format": 2/);
});

test('the diagram keeps the current line straight, and nothing overlaps', () => {
  const node = (id: string, ...parents: string[]) => ({ id, parents });
  const spots = arrange([node('a'), node('b', 'a'), node('c', 'b'), node('d', 'a'), node('e', 'd'), node('f', 'c'), node('g', 'a')], 'e');
  assert.deepEqual(
    ['a', 'd', 'e'].map((n) => spots.get(n)),
    [0, 1, 2].map((row) => ({ row, column: 0 })),
  );
  assert.deepEqual(
    ['b', 'c', 'f'].map((n) => spots.get(n)),
    [1, 2, 3].map((row) => ({ row, column: 1 })),
  );
  assert.deepEqual(spots.get('g'), { row: 1, column: 2 });
});
