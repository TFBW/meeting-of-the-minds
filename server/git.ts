// Everything the platform does with git. Each project and each paper is one bare
// repository, and nothing here needs a working directory.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export type Change = { name: string; data: Buffer | null }; // null removes the file
/** The author's answers to clashes with version `against`. `theirs` takes that version's file. */
export type Settled = { against: string; files: (Change | { name: string; theirs: true })[] };
export type Author = { id: string; name: string };
export type Entry = { name: string; oid: string; size: number };
export type Version = { id: string; parents: string[]; when: string; author: string; note: string; files: string[] };
/** A stretch both sides agree on, or a passage that both sides changed. */
export type Passage = string | { mine: string; theirs: string };
export type Clash = { name: string; passages: Passage[] } | { name: string; mine: 'changed' | 'removed'; theirs: 'changed' | 'removed' };
export type SaveResult = { head: string; merged: boolean } | { head: string; clashes: Clash[] };

export class GitError extends Error {}

const ENV = { PATH: process.env.PATH, HOME: '/nonexistent', LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' };
/** The checkpoint that the working files are based on. When a switch leaves later checkpoints
 *  behind, their last one gets a branch of its own under LINES, so none is ever lost. */
const BASE = 'refs/heads/main';
const LINES = 'refs/heads/line-';
/** The files as they are now. It moves with every automatic save, and is apart from the
 *  checkpoints so that an ordinary clone holds only what the author chose to record. */
const WORKING = 'refs/working/copy';

type Options = { input?: Buffer | string; env?: Record<string, string>; ok?: number[] };

function run(repo: string, args: string[], { input, env, ok = [0] }: Options = {}): Promise<{ code: number; out: Buffer }> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['--git-dir', repo, ...args], { env: { ...ENV, ...env } });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on('data', (b) => out.push(b));
    child.stderr.on('data', (b) => err.push(b));
    child.on('error', reject);
    child.stdin.on('error', () => {}); // git may finish without reading everything
    child.on('close', (code) => {
      if (code !== null && ok.includes(code)) resolve({ code, out: Buffer.concat(out) });
      else reject(new GitError(`git ${args[0]} failed (${code}): ${Buffer.concat(err).toString().trim()}`));
    });
    child.stdin.end(input);
  });
}
const text = async (repo: string, args: string[], options?: Options) => (await run(repo, args, options)).out.toString().trim();

/** Saves to one repository happen one at a time. */
const queues = new Map<string, Promise<unknown>>();
export function inTurn<T>(repo: string, job: () => Promise<T>): Promise<T> {
  const next = (queues.get(repo) ?? Promise.resolve()).then(job, job);
  const settled = next.catch(() => {});
  queues.set(repo, settled);
  void settled.then(() => queues.get(repo) === settled && queues.delete(repo));
  return next;
}

export async function checkGit(): Promise<void> {
  const version = await new Promise<string>((resolve) => {
    const child = spawn('git', ['--version'], { env: ENV });
    let out = '';
    child.stdout.on('data', (b) => (out += b));
    child.on('error', () => resolve(''));
    child.on('close', () => resolve(out));
  });
  const [, major, minor] = /(\d+)\.(\d+)/.exec(version) ?? [];
  if (!major || +major < 2 || (+major === 2 && +minor! < 40)) throw new GitError(`Git 2.40 or newer is needed. ${version.trim() || 'No git was found.'}`);
}

export async function create(repo: string, author: Author, files: Change[], note: string): Promise<string> {
  await run(repo, ['init', '--quiet', '--bare', '--object-format=sha256', '--initial-branch=main', '--template=', repo]);
  const tree = await writeTree(repo, null, files);
  const id = await writeCommit(repo, tree, [], author, note);
  await run(repo, ['update-ref', BASE, id, '']);
  return id;
}

/** The checkpoint that the working files are based on. */
export const checkpointed = (repo: string) => text(repo, ['rev-parse', '--verify', BASE]);
const workingRef = (repo: string) => text(repo, ['for-each-ref', '--format=%(objectname)', WORKING]);
/** The latest save, which is the checkpoint until something has been saved after it. */
export const head = async (repo: string) => (await workingRef(repo)) || (await checkpointed(repo));

export async function hasVersion(repo: string, id: string): Promise<boolean> {
  if (!/^[0-9a-f]{64}$/.test(id)) return false;
  // Only versions the author can reach count, not leftovers from saves that clashed.
  const { out } = await run(repo, ['for-each-ref', '--count=1', `--contains=${id}`, 'refs/heads', WORKING], { ok: [0, 128, 129] });
  return out.length > 0;
}

export async function list(repo: string, version: string): Promise<Entry[]> {
  const { out } = await run(repo, ['ls-tree', '-z', '-l', version]);
  return out
    .toString()
    .split('\0')
    .filter(Boolean)
    .map((line) => {
      const [, , oid, size, name] = /^(\d+) blob ([0-9a-f]+) +(\d+)\t([\s\S]+)$/.exec(line) ?? [];
      if (!oid) throw new GitError(`Unexpected entry in ${version}: ${line}`);
      return { name: name!, oid, size: +size! };
    });
}

export async function read(repo: string, oids: string[]): Promise<Buffer[]> {
  if (!oids.length) return [];
  const { out } = await run(repo, ['cat-file', '--batch'], { input: oids.join('\n') + '\n' });
  const found: Buffer[] = [];
  let at = 0;
  for (const oid of oids) {
    const end = out.indexOf(10, at);
    const [, , size] = out.toString('utf8', at, end).split(' ');
    if (!/^\d+$/.test(size ?? '')) throw new GitError(`Missing content ${oid}`);
    found.push(out.subarray(end + 1, end + 1 + +size!));
    at = end + 1 + +size! + 1;
  }
  return found;
}

async function writeTree(repo: string, from: string | null, changes: Change[]): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'motm-'));
  const env = { GIT_INDEX_FILE: join(dir, 'index') };
  try {
    if (from) await run(repo, ['read-tree', from], { env });
    const lines: string[] = [];
    for (const { name, data } of changes) {
      if (data) lines.push(`100644 ${await text(repo, ['hash-object', '-w', '--stdin'], { input: data })}\t${name}\0`);
      else lines.push(`0 ${'0'.repeat(64)}\t${name}\0`);
    }
    if (lines.length) await run(repo, ['update-index', '-z', '--index-info'], { env, input: lines.join('') });
    return await text(repo, ['write-tree'], { env });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function writeCommit(repo: string, tree: string, parents: string[], author: Author, note: string): Promise<string> {
  const name = author.name.replace(/[<>\0-\x1f]/g, ' ').trim() || 'Author';
  const email = `${author.id}@localhost`;
  const env = { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email };
  return text(repo, ['commit-tree', tree, ...parents.flatMap((p) => ['-p', p]), '-F', '-'], { env, input: note });
}

const treeOf = (repo: string, version: string) => text(repo, ['rev-parse', `${version}^{tree}`]);

/**
 * Saves changes that were made to version `base`. If someone saved in the meantime, separate
 * passages are merged. If both changed the same passage, nothing is saved and the clashes are
 * returned for the author to settle.
 */
export async function save(repo: string, base: string, changes: Change[], author: Author, settled?: Settled): Promise<SaveResult> {
  const note = 'Saved';
  const current = await head(repo);
  let tree = await writeTree(repo, base, changes);
  if (current !== base) {
    const mine = await writeCommit(repo, tree, [base], author, note);
    const { code, out } = await run(
      repo,
      ['-c', 'merge.renames=false', 'merge-tree', '--write-tree', '-z', '--name-only', '--no-messages', `--merge-base=${base}`, current, mine],
      { ok: [0, 1] },
    );
    const [merged, ...clashing] = out.toString().split('\0').filter(Boolean);
    tree = merged!;
    if (code === 1) {
      const names = [...new Set(clashing)];
      if (settled?.against !== current || !names.every((n) => settled.files.some((f) => f.name === n)))
        return { head: current, clashes: await Promise.all(names.map((name) => clash(repo, name, base, current, mine))) };
      const theirs = await list(repo, current);
      tree = await writeTree(
        repo,
        tree,
        await Promise.all(
          settled.files
            .filter((f) => names.includes(f.name))
            .map(async (f) => {
              if ('data' in f) return f;
              const entry = theirs.find((e) => e.name === f.name);
              return { name: f.name, data: entry ? (await read(repo, [entry.oid]))[0]! : null };
            }),
        ),
      );
    }
  }
  if (tree === (await treeOf(repo, current))) return { head: current, merged: current !== base };
  const id = await writeCommit(repo, tree, [current], author, note);
  await run(repo, ['update-ref', WORKING, id, await workingRef(repo)]);
  return { head: id, merged: current !== base };
}

/** Records the working files as a checkpoint, which becomes the one they are based on. */
export async function checkpoint(repo: string, author: Author, note: string): Promise<string> {
  const last = await checkpointed(repo);
  const id = await writeCommit(repo, await treeOf(repo, await head(repo)), [last], author, note);
  await run(repo, ['update-ref', BASE, id, last]); // refuses if it moved
  return id;
}

/** Records changes straight away, for a repository that has no working files apart from its checkpoints. */
export async function record(repo: string, author: Author, changes: Change[], note: string): Promise<void> {
  const last = await checkpointed(repo);
  const id = await writeCommit(repo, await writeTree(repo, last, changes), [last], author, note);
  await run(repo, ['update-ref', BASE, id, last]);
}

/** Makes another checkpoint the one that the working files are based on. */
export async function rebase(repo: string, to: string): Promise<void> {
  const last = await checkpointed(repo);
  const lines = (await text(repo, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads']))
    .split('\n')
    .map((l) => l.split(' ') as [string, string]);
  const tips = (await text(repo, ['merge-base', '--independent', to, ...lines.map(([, id]) => id)])).split('\n');
  const wanted = new Map(tips.filter((t) => t !== to).map((t) => [LINES + t.slice(0, 12), t]));
  const steps = [`update ${BASE} ${to} ${last}`];
  for (const [ref, id] of lines) if (ref !== BASE && !wanted.delete(ref)) steps.push(`delete ${ref} ${id}`);
  for (const [ref, id] of wanted) steps.push(`create ${ref} ${id}`);
  await run(repo, ['update-ref', '--stdin'], { input: ['start', ...steps, 'commit', ''].join('\n') }); // all of it or none
}

/** Packs the many small objects that automatic saves leave, once there are enough of them. */
export const tidy = (repo: string) => run(repo, ['-c', 'gc.auto=2000', '-c', 'gc.autoDetach=false', 'gc', '--auto', '--quiet']);

async function clash(repo: string, name: string, base: string, theirs: string, mine: string): Promise<Clash> {
  const at = async (version: string) => {
    const entry = (await list(repo, version)).find((e) => e.name === name);
    return entry ? (await read(repo, [entry.oid]))[0]! : null;
  };
  const [b, t, m] = await Promise.all([at(base), at(theirs), at(mine)]);
  if (!t || !m || !isText(name)) return { name, mine: m ? 'changed' : 'removed', theirs: t ? 'changed' : 'removed' };
  const dir = await mkdtemp(join(tmpdir(), 'motm-'));
  try {
    const paths = ['mine', 'base', 'theirs'].map((n) => join(dir, n));
    await Promise.all([m, b ?? Buffer.alloc(0), t].map((data, i) => writeFile(paths[i]!, data)));
    // The label is random, so nothing an author writes can be mistaken for a marker.
    const tag = randomBytes(12).toString('hex');
    const { out } = await run(repo, ['merge-file', '-p', '--marker-size=20', '-L', tag, '-L', tag, '-L', tag, ...paths], {
      ok: Array.from({ length: 128 }, (_, i) => i),
    });
    return { name, passages: passages(out.toString(), tag) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function passages(marked: string, tag: string): Passage[] {
  const found: Passage[] = [];
  const open = `${'<'.repeat(20)} ${tag}\n`,
    middle = `${'='.repeat(20)}\n`,
    close = `${'>'.repeat(20)} ${tag}`;
  let rest = marked;
  for (;;) {
    const start = rest.indexOf(open);
    if (start < 0) break;
    if (start) found.push(rest.slice(0, start));
    const end = rest.indexOf(close, start);
    const inside = rest.slice(start + open.length, end);
    const split = inside.startsWith(middle) ? 0 : inside.indexOf('\n' + middle) + 1;
    found.push({ mine: inside.slice(0, split), theirs: inside.slice(split + middle.length) });
    rest = rest.slice(end + close.length).replace(/^\n/, '');
  }
  if (rest) found.push(rest);
  return found;
}

/** If checkpoints follow the one that the working files are based on, says what that one is and which is the newest of them. */
export async function earlier(repo: string): Promise<{ note: string; when: string; latest: string } | null> {
  const base = await checkpointed(repo);
  const latest = await text(repo, ['for-each-ref', '--count=1', '--sort=-committerdate', `--contains=${base}`, '--format=%(objectname)', `${LINES}*`]);
  if (!latest) return null;
  const [when, note] = (await text(repo, ['log', '-1', '--format=%aI%x00%B', base])).split('\0');
  return { note: note!.trim().split('\n')[0]!, when: when!, latest };
}

export const savedAt = async (repo: string) => text(repo, ['log', '-1', '--format=%aI', await head(repo)]);

/** The first line of the note on the checkpoint that the working files are based on. */
export const note = (repo: string) => text(repo, ['log', '-1', '--format=%B', BASE]).then((all) => all.split('\n')[0]!);

/** Every checkpoint, each after the ones it came from. */
export async function history(repo: string): Promise<Version[]> {
  const { out } = await run(repo, [
    'log',
    '-z',
    '--topo-order',
    '--reverse',
    '--branches',
    '--name-only',
    '--no-renames',
    '--format=%x01%H%x02%P%x02%aI%x02%an%x02%B%x02',
  ]);
  return out
    .toString()
    .split('\x01')
    .slice(1)
    .map((part) => {
      const [id, parents, when, author, note, files] = part.split('\x02');
      return {
        id: id!,
        parents: parents!.split(' ').filter(Boolean),
        when: when!,
        author: author!,
        note: note!.trim(),
        files: files!
          .split('\0')
          .map((f) => f.trim())
          .filter(Boolean),
      };
    });
}

export type Piece = { kind: 'same' | 'added' | 'removed'; text: string };
export type FileChange = { name: string; status: 'added' | 'removed' | 'changed'; pieces?: Piece[] };

/** What one version changed, word by word, compared with `since` or else the one before it. */
export async function changes(repo: string, version: string, since?: string): Promise<FileChange[]> {
  const parent = since ?? (await text(repo, ['rev-list', '--parents', '-n1', version])).split(' ')[1];
  const from = parent ?? (await text(repo, ['hash-object', '-t', 'tree', '--stdin'], { input: '' }));
  const { out } = await run(repo, ['diff-tree', '-r', '-z', '--no-renames', '--name-status', from, version]);
  const parts = out.toString().split('\0').filter(Boolean);
  const found: FileChange[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const name = parts[i + 1]!;
    const status = parts[i] === 'A' ? 'added' : parts[i] === 'D' ? 'removed' : 'changed';
    found.push(isText(name) ? { name, status, pieces: await words(repo, from, version, name) } : { name, status });
  }
  return found;
}

async function words(repo: string, from: string, to: string, name: string): Promise<Piece[]> {
  const { out } = await run(repo, [
    '--literal-pathspecs',
    'diff',
    '--no-ext-diff',
    '--no-renames',
    '--text',
    '--word-diff=porcelain',
    '--word-diff-regex=[[:alnum:]_]+|[^[:space:]]',
    '--unified=2',
    from,
    to,
    '--',
    name,
  ]);
  const pieces: Piece[] = [];
  const add = (kind: Piece['kind'], t: string) => {
    const last = pieces.at(-1);
    if (last?.kind === kind) last.text += t;
    else pieces.push({ kind, text: t });
  };
  const lines = out.toString().split('\n');
  let started = false;
  let kind: Piece['kind'] = 'same';
  for (const line of lines) {
    if (line.startsWith('@@')) {
      if (started) add('same', '\n…\n\n');
      started = true;
    } else if (!started || line.startsWith('\\')) continue;
    else if (line === '~') add(kind, '\n');
    else if (line) {
      kind = line[0] === '+' ? 'added' : line[0] === '-' ? 'removed' : 'same';
      add(kind, line.slice(1));
    }
  }
  return pieces;
}

export async function zip(repo: string, version: string): Promise<Buffer> {
  return (await run(repo, ['archive', '--format=zip', version])).out;
}

export const isText = (name: string) => /\.(tex|md|bib|mmd|sty|cls|bst|txt|csv|json|yml|svg)$/i.test(name);
