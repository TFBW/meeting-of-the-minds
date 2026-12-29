// Projects and papers on disk. The folder looks like this:
//
//   data/settings.json              who is writing
//   data/projects/<id>.git          notes and files of one project, plus project.json
//   data/papers/<id>.git            one paper, plus paper.json
//   data/library/                  what the author has saved to read or cite, see library.ts
//   data/removed/                   anything the author removed, kept until deleted by hand
//
// A paper has its own repository so that it can later be shared without its project.
import { randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as git from './git.ts';
import { Library } from './library.ts';

export class Problem extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export type Kind = 'project' | 'paper';
type Meta = { format: 1; id: string; title: string; created: string; project?: string; papers?: string[]; references?: string[] };
export type Card = { id: string; kind: Kind; title: string; saved: string; files: number };
/** `changed` says whether anything differs from the last checkpoint, whose note is `checkpoint`. */
export type PaperCard = Card & { changed: boolean; checkpoint: string };
export type ProjectCard = Card & { papers: PaperCard[] };

const ID = /^(project|paper)-[a-z2-7]{16}$/;
const newId = (kind: string) => `${kind}-${Array.from(randomBytes(16), (b) => 'abcdefghijklmnopqrstuvwxyz234567'[b & 31]).join('')}`;
const json = (value: unknown) => Buffer.from(JSON.stringify(value, null, 2) + '\n');
const escapeTex = (s: string) => s.replace(/\\/g, '\\textbackslash ').replace(/[&%$#_{}]/g, '\\$&');

/** File names are kept simple, so that they work in LaTeX and on every kind of computer. */
export function checkName(name: unknown): string {
  if (typeof name !== 'string' || name.length > 120 || !/^[\p{L}\p{N}_][\p{L}\p{N}_ .()+,=-]*$/u.test(name) || /[. ]$/.test(name))
    throw new Problem(400, `The file name "${String(name).slice(0, 80)}" cannot be used.`);
  if (/^(project|paper)\.json$/i.test(name)) throw new Problem(400, `The name ${name} is reserved.`);
  return name;
}
export function checkTitle(title: unknown): string {
  const t = typeof title === 'string' ? title.replace(/\s+/g, ' ').trim() : '';
  if (!t) throw new Problem(400, 'Please give it a title.');
  if (t.length > 300) throw new Problem(400, 'That title is too long.');
  return t;
}

export class Store {
  #dir: string;
  #saves = 0;
  library: Library;
  constructor(dir: string) {
    this.#dir = dir;
    this.library = new Library(dir, this);
  }

  async open(): Promise<void> {
    await git.checkGit();
    for (const d of ['projects', 'papers', 'removed']) await mkdir(join(this.#dir, d), { recursive: true });
    await this.#upgrade();
  }

  /** In format 1, the description that counted was the one in the last checkpoint. */
  async #upgrade(): Promise<void> {
    const settings = JSON.parse(await readFile(join(this.#dir, 'settings.json'), 'utf8').catch(() => '{"format":2}'));
    if (settings.format !== 1) return;
    for (const kind of ['project', 'paper'])
      for (const name of await readdir(join(this.#dir, kind + 's'))) {
        const repo = join(this.#dir, kind + 's', name);
        const entry = (await git.list(repo, await git.checkpointed(repo))).find((e) => e.name === `${kind}.json`);
        if (entry) await git.save(repo, await git.head(repo), [{ name: entry.name, data: (await git.read(repo, [entry.oid]))[0]! }], settings.author);
      }
    await this.#keepAuthor(settings.author);
  }

  async author(): Promise<git.Author> {
    try {
      return JSON.parse(await readFile(join(this.#dir, 'settings.json'), 'utf8')).author;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      return this.#keepAuthor({ id: newId('author'), name: '' });
    }
  }
  async rename(name: unknown): Promise<git.Author> {
    return this.#keepAuthor({ ...(await this.author()), name: checkTitle(name).slice(0, 100) });
  }
  async #keepAuthor(author: git.Author) {
    const path = join(this.#dir, 'settings.json');
    await writeFile(path + '.new', json({ format: 2, author }));
    await rename(path + '.new', path);
    return author;
  }

  /** The repository for an id. Ids come from the browser, so their form is checked first. */
  async repo(id: string): Promise<string> {
    const kind = ID.exec(id)?.[1];
    const path = kind && join(this.#dir, kind + 's', id + '.git');
    if (!path || !(await stat(path).catch(() => null))) throw new Problem(404, 'This project or paper does not exist here.');
    return path;
  }

  async meta(id: string, version?: string): Promise<Meta> {
    const repo = await this.repo(id);
    const file = `${kindOf(id)}.json`;
    const entry = (await git.list(repo, version ?? (await git.head(repo)))).find((e) => e.name === file);
    if (!entry) throw new Error(`${id} has no ${file}`);
    return JSON.parse((await git.read(repo, [entry.oid]))[0]!.toString());
  }

  async #card(id: string): Promise<Card> {
    const repo = await this.repo(id);
    const [meta, saved, files] = await Promise.all([this.meta(id), git.savedAt(repo), git.list(repo, await git.head(repo))]);
    return { id, kind: kindOf(id), title: meta.title, saved, files: files.length - 1 };
  }

  async #paperCard(id: string): Promise<PaperCard> {
    const repo = await this.repo(id);
    const [card, names, checkpoint] = await Promise.all([this.#card(id), this.unrecorded(id), git.note(repo)]);
    return { ...card, changed: names.length > 0, checkpoint };
  }

  async projects(): Promise<ProjectCard[]> {
    const ids = (await readdir(join(this.#dir, 'projects'))).map((n) => n.replace(/\.git$/, '')).filter((n) => ID.test(n));
    const found = await Promise.all(
      ids.map(async (id) => {
        const papers = await Promise.all(((await this.meta(id)).papers ?? []).map((p) => this.#paperCard(p).catch(ignoreMissing)));
        return { ...(await this.#card(id)), papers: papers.filter((p) => p !== null) };
      }),
    );
    const latest = (p: ProjectCard) => Math.max(...[p, ...p.papers].map((c) => Date.parse(c.saved)));
    return found.sort((a, b) => latest(b) - latest(a));
  }

  async createProject(title: unknown): Promise<string> {
    const id = newId('project');
    const meta: Meta = { format: 1, id, title: checkTitle(title), created: new Date().toISOString(), papers: [] };
    await git.create(join(this.#dir, 'projects', id + '.git'), await this.author(), [{ name: 'project.json', data: json(meta) }], 'Started the project');
    return id;
  }

  async createPaper(project: string, title: unknown, format: unknown): Promise<string> {
    const repo = await this.repo(project);
    if (kindOf(project) !== 'project') throw new Problem(400, 'A paper has to belong to a project.');
    const author = await this.author();
    const id = newId('paper');
    const meta: Meta = { format: 1, id, title: checkTitle(title), created: new Date().toISOString(), project };
    const files: git.Change[] = [
      { name: 'paper.json', data: json(meta) },
      { name: 'refs.bib', data: Buffer.alloc(0) },
      format === 'tex'
        ? {
            name: 'paper.tex',
            data: Buffer.from(
              `\\documentclass{article}\n\\title{${escapeTex(meta.title)}}\n\\author{${escapeTex(author.name)}}\n\\begin{document}\n\\maketitle\n\n\\section{Introduction}\n\n\n\\bibliographystyle{plain}\n\\bibliography{refs}\n\\end{document}\n`,
            ),
          }
        : {
            name: 'paper.md',
            data: Buffer.from(`---\ntitle: ${JSON.stringify(meta.title)}\nauthors: ${JSON.stringify(author.name)}\n---\n\n# Introduction\n\n`),
          },
    ];
    await git.create(join(this.#dir, 'papers', id + '.git'), author, files, 'Started the paper');
    await this.#change(project, repo, (m) => ({ ...m, papers: [...(m.papers ?? []), id] }));
    return id;
  }

  retitle(id: string, title: unknown): Promise<void> {
    const t = checkTitle(title);
    return this.repo(id).then((repo) => this.#change(id, repo, (m) => ({ ...m, title: t })));
  }

  /** Puts an item from the library on a project's own list, or takes it off. */
  async choose(project: string, item: string, wanted: boolean): Promise<void> {
    const repo = await this.repo(project);
    if (kindOf(project) !== 'project') throw new Problem(400, 'Only a project has a list of references.');
    if (((await this.meta(project)).references ?? []).includes(item) === wanted) return;
    await this.#change(project, repo, (m) => ({ ...m, references: [...(m.references ?? []).filter((r) => r !== item), ...(wanted ? [item] : [])] }));
  }

  /** Changes the description file alone. The one among the working files is the one that counts, whichever checkpoint they are based on. */
  #change(id: string, repo: string, edit: (meta: Meta) => Meta): Promise<void> {
    return git.inTurn(repo, async () => {
      const file = { name: `${kindOf(id)}.json`, data: json(edit(await this.meta(id))) };
      await git.save(repo, await git.head(repo), [file], await this.author());
    });
  }

  /** Moves a project with its papers, or one paper, to the removed folder. */
  async remove(id: string): Promise<void> {
    const repo = await this.repo(id);
    const meta = await this.meta(id);
    const move = (path: string, name: string) => rename(path, join(this.#dir, 'removed', `${name}.${Date.now()}.git`));
    if (meta.project) {
      const project = await this.repo(meta.project).catch(ignoreMissing);
      if (project) await this.#change(meta.project, project, (m) => ({ ...m, papers: m.papers?.filter((p) => p !== id) }));
    }
    for (const paper of meta.papers ?? []) {
      const path = await this.repo(paper).catch(ignoreMissing);
      if (path) await move(path, paper);
    }
    await move(repo, id);
  }

  async save(id: string, base: string, changes: git.Change[], settled?: git.Settled): Promise<git.SaveResult> {
    const repo = await this.repo(id);
    const author = await this.author();
    return git.inTurn(repo, async () => {
      if (!(await git.hasVersion(repo, base))) throw new Problem(400, 'The version you started from is not here.');
      const result = await git.save(repo, base, changes, author, settled);
      if (++this.#saves % 100 === 0) await git.tidy(repo).catch(console.error);
      return result;
    });
  }

  /** The names of the files that changed since the last checkpoint. */
  async unrecorded(id: string): Promise<string[]> {
    const repo = await this.repo(id);
    const [then, now] = await Promise.all([git.checkpointed(repo).then((v) => git.list(repo, v)), git.head(repo).then((v) => git.list(repo, v))]);
    const all = new Map([...then, ...now].map((e) => [e.name, e]));
    all.delete(`${kindOf(id)}.json`);
    const oid = (list: git.Entry[], name: string) => list.find((e) => e.name === name)?.oid;
    return [...all.keys()].filter((name) => oid(then, name) !== oid(now, name));
  }

  /** The files as they are now. */
  async zip(id: string): Promise<Buffer> {
    const repo = await this.repo(id);
    return git.zip(repo, await git.head(repo));
  }

  /** All the checkpoints, and the one that the working files are based on. */
  async history(id: string): Promise<{ current: string; checkpoints: git.Version[] }> {
    const repo = await this.repo(id);
    const [current, checkpoints] = await Promise.all([git.checkpointed(repo), git.history(repo)]);
    return { current, checkpoints };
  }

  /** Records the working files as a checkpoint. Gives false if nothing changed since the last one. */
  async checkpoint(id: string, note: string): Promise<boolean> {
    const repo = await this.repo(id);
    return git.inTurn(repo, () => this.#record(id, repo, note));
  }
  async #record(id: string, repo: string, note: string): Promise<boolean> {
    const names = await this.unrecorded(id);
    if (names.length) await git.checkpoint(repo, await this.author(), note || describe(names));
    return names.length > 0;
  }

  /**
   * Replaces the working files with those of a checkpoint, and carries on from there. The title
   * and the list of papers stay as they are. Unrecorded changes have to be recorded or discarded.
   */
  async switch(id: string, base: string, to: string, leaving: { note: string } | 'discard' | null): Promise<string> {
    const repo = await this.repo(id);
    return git.inTurn(repo, async () => {
      if (!(await git.history(repo)).some((v) => v.id === to)) throw new Problem(404, 'That checkpoint is not here.');
      if ((await git.head(repo)) !== base) throw new Problem(409, 'Something newer was saved in another browser. Close this and look at it first.');
      if (leaving !== 'discard' && (await this.unrecorded(id)).length) {
        if (!leaving) throw new Problem(409, 'There are changes that are not in a checkpoint.');
        await this.#record(id, repo, leaving.note);
      }
      const file = `${kindOf(id)}.json`;
      const [now, then] = await Promise.all([git.list(repo, base), git.list(repo, to)]);
      const changed = then.filter((e) => e.name !== file && now.find((n) => n.name === e.name)?.oid !== e.oid);
      const data = await git.read(
        repo,
        changed.map((e) => e.oid),
      );
      const gone = now.filter((e) => !then.some((t) => t.name === e.name));
      const files = [...changed.map((e, i) => ({ name: e.name, data: data[i]! })), ...gone.map((e) => ({ name: e.name, data: null }))];
      const result = await git.save(repo, base, files, await this.author());
      await git.rebase(repo, to);
      return result.head;
    });
  }
}

export const kindOf = (id: string) => ID.exec(id)![1] as Kind;
const ignoreMissing = (e: unknown) => {
  if (e instanceof Problem && e.status === 404) return null;
  throw e;
};
function describe(names: string[]): string {
  return `Edited ${names.length > 3 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more files` : names.join(', ') || 'nothing'}`;
}
