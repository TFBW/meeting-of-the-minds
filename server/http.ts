// The JSON calls that the browser makes, and the files that make up the page itself.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import * as git from './git.ts';
import { checkName, kindOf, Problem, Store } from './store.ts';

const MAX_BODY = 80 * 1024 * 1024;
const MAX_FILE = 25 * 1024 * 1024;
/** The library page may also ask the registries of DOIs, preprints and books for the details of a reference. */
const REGISTRIES = 'https://api.crossref.org https://api.datacite.org https://openlibrary.org';
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
};
// Styles are allowed inline because KaTeX and Mermaid position things that way. Scripts never are.
const PAGE_POLICY =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self'; connect-src 'self' blob:; worker-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

/** The addresses of the screens in the top bar. */
const SCREENS: Record<string, string> = { '/': 'home.html', '/projects': 'projects.html', '/library': 'library.html' };
const LIBRARY_PAGE = PAGE_POLICY.replace("connect-src 'self'", `connect-src 'self' ${REGISTRIES}`);

type Call = { store: Store; params: string[]; body: () => Promise<any>; query: URLSearchParams; res: ServerResponse };
type Route = [method: string, path: RegExp, run: (call: Call) => Promise<unknown>];
const ONE = '/api/items/([a-z0-9-]+)';
const SAVED = '/api/library/([a-z0-9-]+)';

async function item(store: Store, id: string, version?: string) {
  const repo = await store.repo(id);
  const at = version ?? (await git.head(repo));
  if (version && !(await git.hasVersion(repo, version))) throw new Problem(404, 'That version is not here.');
  const meta = await store.meta(id);
  const entries = (await git.list(repo, at)).filter((e) => e.name !== `${kindOf(id)}.json`);
  const texts = entries.filter((e) => git.isText(e.name));
  const contents = await git.read(
    repo,
    texts.map((e) => e.oid),
  );
  return {
    id,
    kind: kindOf(id),
    title: meta.title,
    project: meta.project,
    head: at,
    saved: await git.savedAt(repo),
    unrecorded: (await store.unrecorded(id)).length > 0,
    earlier: await git.earlier(repo),
    files: entries.map((e) =>
      git.isText(e.name) ? { name: e.name, text: contents[texts.indexOf(e)]!.toString() } : { name: e.name, size: e.size, oid: e.oid },
    ),
  };
}

function readChange(f: any): git.Change {
  const name = checkName(f?.name);
  const data =
    typeof f.text === 'string'
      ? Buffer.from(f.text.replace(/\r\n?/g, '\n'))
      : typeof f.data === 'string'
        ? Buffer.from(f.data, 'base64')
        : f.removed === true
          ? null
          : undefined;
  if (data === undefined) throw new Problem(400, `${name} has no content.`);
  if (data && data.length > MAX_FILE) throw new Problem(413, `${name} is larger than 25 MB.`);
  return { name, data };
}

const ROUTES: Route[] = [
  ['GET', /^\/api\/me$/, ({ store }) => store.author()],
  ['PUT', /^\/api\/me$/, async ({ store, body }) => store.rename((await body()).name)],
  ['GET', /^\/api\/projects$/, ({ store }) => store.projects()],
  ['POST', /^\/api\/projects$/, async ({ store, body }) => ({ id: await store.createProject((await body()).title) })],
  [
    'POST',
    /^\/api\/projects\/([a-z0-9-]+)\/papers$/,
    async ({ store, params, body }) => {
      const { title, format } = await body();
      return { id: await store.createPaper(params[0]!, title, format) };
    },
  ],
  ['GET', new RegExp(`^${ONE}$`), ({ store, params, query }) => item(store, params[0]!, query.get('version') ?? undefined)],
  ['PUT', new RegExp(`^${ONE}/title$`), async ({ store, params, body }) => (await store.retitle(params[0]!, (await body()).title), {})],
  ['POST', new RegExp(`^${ONE}/remove$`), async ({ store, params }) => (await store.remove(params[0]!), {})],
  [
    'POST',
    new RegExp(`^${ONE}/save$`),
    async ({ store, params, body }) => {
      const { base, files, settled } = await body();
      if (typeof base !== 'string' || !Array.isArray(files) || (settled && !Array.isArray(settled.files))) throw new Problem(400, 'That save was incomplete.');
      return store.save(
        params[0]!,
        base,
        files.map(readChange),
        settled && {
          against: String(settled.against),
          files: settled.files.map((f: any) => (f?.theirs === true ? { name: checkName(f.name), theirs: true } : readChange(f))),
        },
      );
    },
  ],
  [
    'POST',
    new RegExp(`^${ONE}/checkpoint$`),
    async ({ store, params, body }) => {
      const note = String((await body()).note ?? '');
      return { made: await store.checkpoint(params[0]!, note.trim().slice(0, 2000)) };
    },
  ],
  ['GET', new RegExp(`^${ONE}/history$`), ({ store, params }) => store.history(params[0]!)],
  [
    'GET',
    new RegExp(`^${ONE}/changes/([0-9a-f]+|working)$`),
    async ({ store, params }) => {
      const repo = await store.repo(params[0]!);
      const working = params[1] === 'working';
      if (!working && !(await git.hasVersion(repo, params[1]!))) throw new Problem(404, 'That version is not here.');
      const found = working ? git.changes(repo, await git.head(repo), await git.checkpointed(repo)) : git.changes(repo, params[1]!);
      return (await found).filter((c) => !/^(project|paper)\.json$/.test(c.name));
    },
  ],
  [
    'POST',
    new RegExp(`^${ONE}/switch$`),
    async ({ store, params, body }) => {
      const { base, to, discard, note } = await body();
      const leaving = discard === true ? 'discard' : typeof note === 'string' ? { note: note.trim().slice(0, 2000) } : null;
      return { head: await store.switch(params[0]!, String(base), String(to), leaving) };
    },
  ],
  [
    'GET',
    new RegExp(`^${ONE}/file/([^/]+)$`),
    async ({ store, params, query, res }) => {
      const repo = await store.repo(params[0]!);
      const version = query.get('version') ?? (await git.head(repo));
      if (!(await git.hasVersion(repo, version))) throw new Problem(404, 'That version is not here.');
      const entry = (await git.list(repo, version)).find((e) => e.name === params[1]);
      if (!entry) throw new Problem(404, 'That file is not here.');
      const [data] = await git.read(repo, [entry.oid]);
      // An uploaded file is never allowed to act as part of this site.
      send(res, 200, TYPES[extname(entry.name).toLowerCase()]?.replace(/^text\/.*/, '') || 'application/octet-stream', data!, {
        'content-security-policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'",
      });
    },
  ],
  [
    'GET',
    new RegExp(`^${ONE}/download$`),
    async ({ store, params, res }) => {
      const { title } = await store.meta(params[0]!);
      const name =
        title
          .normalize('NFKD')
          .replace(/[^\w -]/g, '')
          .trim()
          .replace(/\s+/g, '-')
          .slice(0, 60) || 'project';
      send(res, 200, 'application/zip', await store.zip(params[0]!), { 'content-disposition': `attachment; filename="${name}.zip"` });
    },
  ],
  ['GET', /^\/api\/library$/, ({ store }) => store.library.show()],
  ['POST', /^\/api\/library$/, async ({ store, body }) => store.library.add((await body()).items)],
  ['PUT', new RegExp(`^${SAVED}$`), async ({ store, params, body }) => (await store.library.edit(params[0]!, await body()), {})],
  ['POST', new RegExp(`^${SAVED}/remove$`), async ({ store, params }) => (await store.library.remove(params[0]!), {})],
  [
    'POST',
    new RegExp(`^${SAVED}/files$`),
    async ({ store, params, body }) => {
      const { name, data } = await body();
      await store.library.attach(params[0]!, name, Buffer.from(String(data ?? ''), 'base64'));
      return {};
    },
  ],
  ['POST', new RegExp(`^${SAVED}/files/([0-9a-f]{64})/remove$`), async ({ store, params }) => (await store.library.detach(params[0]!, params[1]!), {})],
  [
    'GET',
    new RegExp(`^${SAVED}/files/([0-9a-f]{64})$`),
    async ({ store, params, res }) => {
      const { name, data } = await store.library.file(params[0]!, params[1]!);
      // A PDF opens in the browser's own viewer, which a sandbox would stop. Anything else is only ever downloaded.
      const pdf = data.subarray(0, 1024).includes('%PDF-');
      send(res, 200, pdf ? 'application/pdf' : 'application/octet-stream', data, {
        'content-disposition': `${pdf ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16))}`,
        'content-security-policy': pdf ? "frame-ancestors 'none'" : "sandbox; default-src 'none'",
      });
    },
  ],
  [
    'POST',
    new RegExp(`^${SAVED}/projects$`),
    async ({ store, params, body }) => {
      const { project, wanted } = await body();
      await store.library.choose(params[0]!, String(project), wanted === true);
      return {};
    },
  ],
  ['POST', new RegExp(`^${SAVED}/cite$`), async ({ store, params, body }) => store.library.cite(params[0]!, String((await body()).paper))],
];

function send(res: ServerResponse, status: number, type: string, data: Buffer | string, extra: Record<string, string> = {}) {
  res.writeHead(status, {
    'content-type': type,
    'content-length': Buffer.byteLength(data),
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'cache-control': 'no-store',
    ...extra,
  });
  res.end(data);
}

async function readBody(req: IncomingMessage): Promise<any> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > MAX_BODY) throw new Problem(413, 'That is too much to save at once.');
    parts.push(part);
  }
  try {
    const value = JSON.parse(Buffer.concat(parts).toString() || '{}');
    if (value && typeof value === 'object') return value;
  } catch {}
  throw new Problem(400, 'That request could not be read.');
}

/**
 * This version has no sign-in, so it answers only to this computer. Checking the address and
 * the origin stops other websites open in the same browser from reaching it.
 */
function checkCaller(req: IncomingMessage) {
  const host = req.headers.host ?? '';
  if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) throw new Problem(403, 'This copy only answers on localhost.');
  const { origin } = req.headers;
  if (origin && origin !== `http://${host}`) throw new Problem(403, 'Requests from other sites are refused.');
  if (req.method !== 'GET' && !/^application\/json\b/.test(req.headers['content-type'] ?? '')) throw new Problem(415, 'Only JSON is accepted.');
}

export function serve(store: Store, pages: string): Server {
  return createServer(async (req, res) => {
    try {
      checkCaller(req);
      const url = new URL(req.url ?? '/', 'http://localhost');
      let path: string;
      try {
        path = decodeURIComponent(url.pathname);
      } catch {
        throw new Problem(400, 'That address could not be read.');
      }
      if (path.startsWith('/api/')) {
        const known = ROUTES.filter(([, pattern]) => pattern.test(path));
        const route = known.find(([method]) => method === req.method);
        if (!route) throw new Problem(known.length ? 405 : 404, 'There is nothing at this address.');
        const result = await route[2]({ store, params: route[1].exec(path)!.slice(1), body: () => readBody(req), query: url.searchParams, res });
        if (!res.headersSent) send(res, 200, 'application/json', JSON.stringify(result));
        return;
      }
      if (req.method !== 'GET') throw new Problem(405, 'There is nothing at this address.');
      const file = SCREENS[path] ?? (/^\/(project|paper)-[a-z2-7]{16}$/.test(path) ? 'write.html' : normalize(path).replace(/^[/\\]+/, ''));
      const type = TYPES[extname(file)];
      const data = type && !file.startsWith('..') && !file.includes('\0') ? await readFile(join(pages, file)).catch(() => null) : null;
      if (!data) throw new Problem(404, 'There is nothing at this address.');
      send(res, 200, type!, data, { 'content-security-policy': file === 'library.html' ? LIBRARY_PAGE : PAGE_POLICY, 'cache-control': 'no-cache' });
    } catch (e) {
      const status = e instanceof Problem ? e.status : 500;
      if (status === 500) console.error(e);
      if (!res.headersSent)
        send(res, status, 'application/json', JSON.stringify({ error: status === 500 ? 'Something went wrong on the server.' : (e as Error).message }));
      else res.destroy();
    }
  });
}
