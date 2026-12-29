// The author's private library. The folder looks like this:
//
//   data/library/records.git        one small text file for each thing saved
//   data/library/files/<hash>       the PDFs and other files, which git never sees
//
// Files are kept out of git because git never forgets one. A project remembers which items it uses.
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as git from './git.ts';
import { entryOf, FIELDS, identify, isbnIn, isKey, makeKey, place, TYPES, type Details, type Reference } from '../shared/reference.ts';
import { Problem, type Store } from './store.ts';

const ID = /^ref-[a-z2-7]{16}$/;
const MAX_FILE = 50 * 1024 * 1024;
const LIST = 'refs.bib';
export type Use = { project: string; papers: string[] };

export class Library {
  #dir: string;
  #store: Store;
  #repo: string;
  constructor(dir: string, store: Store) {
    this.#dir = dir;
    this.#store = store;
    this.#repo = join(dir, 'library', 'records.git');
  }

  /** The library is made when something is first saved in it. */
  async #open(): Promise<boolean> {
    return !!(await stat(join(this.#repo, 'HEAD')).catch(() => null));
  }

  async all(): Promise<Reference[]> {
    if (!(await this.#open())) return [];
    const list = (await git.list(this.#repo, await git.checkpointed(this.#repo))).filter((e) => ID.test(e.name.replace(/\.json$/, '')));
    const data = await git.read(
      this.#repo,
      list.map((e) => e.oid),
    );
    return data.map((d) => ({ ...EMPTY, ...JSON.parse(d.toString()) }) as Reference).sort((a, b) => b.added.localeCompare(a.added));
  }

  async #one(id: string): Promise<Reference> {
    const found = (await this.all()).find((r) => r.id === id);
    if (!found) throw new Problem(404, 'That is not in your library. It may have been removed.');
    return found;
  }

  async #write(records: Reference[], note: string, removed: string[] = []): Promise<void> {
    const changes = [
      ...records.map((r) => ({ name: `${r.id}.json`, data: Buffer.from(JSON.stringify(r, null, 2) + '\n') })),
      ...removed.map((id) => ({ name: `${id}.json`, data: null })),
    ];
    const author = await this.#store.author();
    if (await this.#open()) await git.record(this.#repo, author, changes, note);
    else {
      await mkdir(join(this.#dir, 'library'), { recursive: true });
      await git.create(this.#repo, author, changes, note);
    }
  }
  #turn = <T>(job: () => Promise<T>) => git.inTurn(this.#repo, job);

  /** Everything saved, and where each is used. */
  async show(): Promise<{ items: (Reference & { uses: Use[] })[] }> {
    const items = await this.all();
    const uses = new Map<string, Use[]>(items.map((r) => [r.id, []]));
    if (items.length)
      for (const project of await this.#store.projects()) {
        const chosen = (await this.#store.meta(project.id)).references ?? [];
        if (!chosen.length) continue;
        const lists = await Promise.all(project.papers.map(async (p) => ({ id: p.id, bib: await this.#bib(p.id) })));
        for (const id of chosen) uses.get(id)?.push({ project: project.id, papers: lists.filter((l) => entryOf(l.bib, id)).map((l) => l.id) });
      }
    return { items: items.map((r) => ({ ...r, uses: uses.get(r.id)! })) };
  }
  async #bib(paper: string): Promise<string> {
    const repo = await this.#store.repo(paper);
    const entry = (await git.list(repo, await git.head(repo))).find((e) => e.name === LIST);
    return entry ? (await git.read(repo, [entry.oid]))[0]!.toString() : '';
  }

  /** Saves new things. One with an identifier that is already here is not saved again. */
  async add(wanted: unknown): Promise<{ ids: string[]; already: string[] }> {
    if (!Array.isArray(wanted) || !wanted.length || wanted.length > 5000) throw new Problem(400, 'There is nothing to save.');
    const details = wanted.map((w) => ({ ...read(w), unchecked: w?.unchecked === true, key: isKey(w?.key) ? w.key : '' }));
    return this.#turn(async () => {
      const here = await this.all();
      const made: Reference[] = [];
      const already: string[] = [];
      const ids = details.map((d) => {
        const same = [...here, ...made].find(
          (r) =>
            (d.doi && r.doi === d.doi) ||
            (d.arxiv && r.arxiv === d.arxiv) ||
            (d.url && r.url === d.url) ||
            (d.isbn && d.type === 'book' && r.type === 'book' && r.isbn === d.isbn),
        );
        if (same) {
          already.push(same.id);
          return same.id;
        }
        const id = `ref-${Array.from(randomBytes(16), (b) => 'abcdefghijklmnopqrstuvwxyz234567'[b & 31]).join('')}`;
        made.push({
          format: 1,
          id,
          added: new Date(Date.now() - made.length).toISOString(),
          files: [],
          ...EMPTY,
          ...d,
          key: [...here, ...made].some((r) => r.key === d.key) ? '' : d.key,
        });
        return id;
      });
      if (made.length) await this.#write(made, made.length === 1 ? 'Saved an item' : `Saved ${made.length} items`);
      return { ids, already };
    });
  }

  /** Changes the details that are given, and leaves the others. */
  async edit(id: string, given: any): Promise<void> {
    const details = read(given);
    return this.#turn(async () => {
      const now = await this.#one(id);
      const next = { ...now, ...details, ...(typeof given.unchecked === 'boolean' ? { unchecked: given.unchecked } : {}) };
      if (JSON.stringify(next) !== JSON.stringify(now)) await this.#write([next], 'Edited an item');
    });
  }

  /** Takes an item out of the library and off every project's list. Papers keep the entries they have. */
  async remove(id: string): Promise<void> {
    for (const project of await this.#store.projects()) await this.#store.choose(project.id, id, false);
    await this.#turn(async () => {
      const gone = await this.#one(id);
      await this.#write([], 'Removed an item', [id]);
      for (const f of gone.files) await this.#discard(f.hash);
    });
  }

  async attach(id: string, name: unknown, data: Buffer): Promise<void> {
    const plain = String(name ?? '')
      .replace(/[\s\0-\x1f\x7f/\\:*?"<>|]+/g, ' ')
      .trim()
      .slice(-200);
    if (!plain || !data.length) throw new Problem(400, 'That file is empty or has no name.');
    if (data.length > MAX_FILE) throw new Problem(413, `${plain} is larger than 50 MB.`);
    const hash = createHash('sha256').update(data).digest('hex');
    return this.#turn(async () => {
      const now = await this.#one(id);
      if (now.files.some((f) => f.hash === hash)) return;
      const path = this.#file(hash);
      await mkdir(join(this.#dir, 'library', 'files'), { recursive: true });
      await writeFile(path + '.new', data);
      await rename(path + '.new', path);
      await this.#write([{ ...now, files: [...now.files, { name: plain, size: data.length, hash }] }], 'Added a file');
    });
  }
  detach(id: string, hash: string): Promise<void> {
    return this.#turn(async () => {
      const now = await this.#one(id);
      await this.#write([{ ...now, files: now.files.filter((f) => f.hash !== hash) }], 'Removed a file');
      await this.#discard(hash);
    });
  }
  async file(id: string, hash: string): Promise<{ name: string; data: Buffer }> {
    const file = (await this.#one(id)).files.find((f) => f.hash === hash);
    const data = file && (await readFile(this.#file(hash)).catch(() => null));
    if (!data) throw new Problem(404, 'That file is not here.');
    return { name: file.name, data };
  }
  #file = (hash: string) => join(this.#dir, 'library', 'files', hash);
  /** Moves a file to the removed folder, unless something else in the library has the same one. */
  async #discard(hash: string): Promise<void> {
    if ((await this.all()).some((r) => r.files.some((f) => f.hash === hash))) return;
    await rename(this.#file(hash), join(this.#dir, 'removed', `file-${hash}`)).catch((e) => {
      if (e.code !== 'ENOENT') throw e;
    });
  }

  async choose(id: string, project: string, wanted: boolean): Promise<void> {
    await this.#one(id);
    await this.#store.choose(project, id, wanted);
  }

  /** Puts the reference in a paper's list, so that the paper can cite it. Gives the name to cite it by. */
  async cite(id: string, paper: string): Promise<{ key: string }> {
    const project = (await this.#store.meta(paper)).project;
    if (!project) throw new Problem(400, 'References go in papers.');
    const item = await this.#turn(async () => {
      const now = await this.#one(id);
      if (now.key) return now;
      const named = { ...now, key: makeKey(now, new Set((await this.all()).map((r) => r.key))) };
      await this.#write([named], 'Named an item for citing');
      return named;
    });
    const base = await git.head(await this.#store.repo(paper));
    const next = place(await this.#bib(paper), item);
    if (next === null) throw new Problem(409, `This paper already has a different reference called ${item.key}. Rename that one in ${LIST} first.`);
    const result = await this.#store.save(paper, base, [{ name: LIST, data: Buffer.from(next) }]);
    if ('clashes' in result) throw new Problem(409, 'The paper was being saved at the same moment. Please try again.');
    await this.#store.choose(project, id, true);
    return { key: entryOf(next, id)!.key };
  }
}

const EMPTY = Object.fromEntries(FIELDS.map((f) => [f, f === 'type' ? 'other' : ''])) as Details;

/** Takes the known details from what the browser sent. */
function read(given: any): Partial<Details> {
  const found: Partial<Details> = {};
  for (const field of FIELDS) {
    const value = given?.[field];
    if (value === undefined) continue;
    if (typeof value !== 'string' || value.length > 20000) throw new Problem(400, `The ${field} could not be read.`);
    const lines = field === 'authors' || field === 'note' || field === 'quote';
    found[field] = lines ? value.replace(/\r\n?/g, '\n').trim() : value.replace(/\s+/g, ' ').trim();
  }
  if (found.type !== undefined && !Object.hasOwn(TYPES, found.type)) throw new Problem(400, 'That kind of reference is not known.');
  if (found.doi) {
    const id = identify(found.doi);
    if (!id || !('doi' in id)) throw new Problem(400, 'That does not look like a DOI. One starts with 10. and has a slash in it.');
    found.doi = id.doi;
  }
  if (found.isbn) {
    const isbn = isbnIn(found.isbn);
    if (!isbn) throw new Problem(400, 'That does not look like an ISBN. One has 10 or 13 digits, and the last one has to fit the others.');
    found.isbn = isbn;
  }
  if (found.url && !/^https?:\/\//i.test(found.url)) throw new Problem(400, 'A web address has to start with http:// or https://.');
  return found;
}
