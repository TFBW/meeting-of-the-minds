// Fills in a reference from its DOI, arXiv number or ISBN, and finds those in a PDF. It all runs in the browser.
import { isbnIn, tidyDoi, type Details, type Identifier, type Type } from '../shared/reference.ts';

export type Found = Partial<Details>;

const KINDS: Record<string, Type> = {
  'journal-article': 'article',
  'proceedings-article': 'conference',
  'posted-content': 'preprint',
  book: 'book',
  monograph: 'book',
  'edited-book': 'book',
  'reference-book': 'book',
  'book-chapter': 'chapter',
  report: 'report',
  dissertation: 'thesis',
  // The names that DataCite uses.
  JournalArticle: 'article',
  ConferencePaper: 'conference',
  Preprint: 'preprint',
  Book: 'book',
  BookChapter: 'chapter',
  Report: 'report',
  Dissertation: 'thesis',
};

const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const failedAt = new Map<string, number>();
let last: Promise<unknown> = Promise.resolve();

/**
 * One question at a time, with a gap, because the registries refuse anyone who asks faster. Crossref's refusal cannot be told
 * from a lost connection here, since it lacks the header that lets a page read it. So every failure is tried again.
 */
function ask(url: string, once = false): Promise<any> {
  const answer = last.then(async () => {
    const { host } = new URL(url);
    const troubled = Date.now() - (failedAt.get(host) ?? 0) < 60000; // do not hold up a pile of files for a registry that is down
    for (const pause of troubled || once ? [0] : [1500, 4000, 0]) {
      const res = await fetch(url, { signal: AbortSignal.timeout(10000), referrerPolicy: 'no-referrer' }).catch(() => null);
      if (res?.ok || res?.status === 404) {
        failedAt.delete(host);
        return res.ok ? res.json() : null;
      }
      await wait(pause);
    }
    if (!once) failedAt.set(host, Date.now());
    throw new Error('The registry of references is busy or cannot be reached.');
  });
  last = answer.catch(() => null).then(() => wait(700));
  return answer;
}
/** Titles arrive with bits of HTML in them. */
const plain = (s: unknown) => (new DOMParser().parseFromString(String(s ?? ''), 'text/html').body.textContent ?? '').replace(/\s+/g, ' ').trim();
const text = (v: unknown) => (v === undefined || v === null ? '' : String(v));
const person = (family?: string, given?: string, name?: string) => (family ? [family, given].filter(Boolean).join(', ') : (name ?? '')).trim();

/** Gives null if the registries do not know it. */
export async function lookUp(id: Identifier): Promise<Found | null> {
  if ('isbn' in id) return book(id.isbn);
  if ('arxiv' in id) return fromDataCite(`10.48550/arxiv.${id.arxiv}`, id.arxiv);
  const arxiv = /^10\.48550\/arxiv\.(.+)$/.exec(id.doi);
  if (arxiv) return fromDataCite(id.doi, arxiv[1]);
  const m = (await ask(`https://api.crossref.org/works/${encodeURIComponent(id.doi)}`))?.message;
  return m ? { ...fromCrossref(m), doi: id.doi } : fromDataCite(id.doi);
}
function fromCrossref(m: any): Found {
  return {
    type: KINDS[m.type] ?? 'other',
    title: plain([m.title?.[0], m.subtitle?.[0]].filter(Boolean).join(': ')),
    authors: (m.author ?? m.editor ?? [])
      .map((a: any) => person(a.family, a.given, a.name))
      .filter(Boolean)
      .join('\n'),
    year: text(m.issued?.['date-parts']?.[0]?.[0]),
    container: plain(m['container-title']?.[0]),
    volume: text(m.volume),
    issue: text(m.issue),
    pages: text(m.page ?? m['article-number']),
    publisher: text(m.publisher),
    doi: tidyDoi(text(m.DOI)),
  };
}
/** Crossref knows books that have a DOI, and has its names in order. Open Library knows most of the others. */
async function book(isbn: string): Promise<Found | null> {
  let trouble: unknown;
  const kinds = ['book', 'monograph', 'edited-book', 'reference-book'].map((k) => `,type:${k}`).join('');
  try {
    const known = (await ask(`https://api.crossref.org/works?filter=isbn:${isbn}${kinds}&rows=1`, true))?.message?.items?.[0];
    if (known) return { ...fromCrossref(known), type: 'book', isbn };
  } catch (e) {
    trouble = e;
  }
  const b = (await ask(`https://openlibrary.org/api/books?bibkeys=ISBN:${isbn}&jscmd=data&format=json`))?.[`ISBN:${isbn}`];
  if (!b && trouble) throw trouble;
  if (!b) return null;
  return {
    type: 'book',
    title: plain([b.title, b.subtitle].filter(Boolean).join(': ')),
    authors: (b.authors ?? [])
      .map((a: any) => familyFirst(plain(a.name)))
      .filter(Boolean)
      .join('\n'),
    year: /\b\d{4}\b/.exec(text(b.publish_date))?.[0] ?? '',
    publisher: plain(b.publishers?.[0]?.name),
    isbn,
  };
}
/** "Jan van der Berg" as "van der Berg, Jan". A name that looks like a group's is left alone. */
function familyFirst(name: string): string {
  if (name.includes(',') || /\b(of|and|for|the|group|society|association|institute|university|committee|press|staff|inc)\b/i.test(name)) return name;
  const [, given, family] = /^(.+?)\s+((?:\p{Ll}[\p{L}']*\s+)*\S+(?:\s+(?:Jr|Sr|II|III|IV)\.?)?)$/u.exec(name) ?? [];
  return family ? `${family}, ${given}` : name;
}
async function fromDataCite(doi: string, arxiv?: string): Promise<Found | null> {
  const a = (await ask(`https://api.datacite.org/dois/${encodeURIComponent(doi)}`))?.data?.attributes;
  if (!a) return null;
  return {
    type: arxiv ? 'preprint' : (KINDS[a.types?.resourceTypeGeneral] ?? 'other'),
    title: plain(a.titles?.[0]?.title),
    authors: (a.creators ?? [])
      .map((c: any) => person(c.familyName, c.givenName, c.name))
      .filter(Boolean)
      .join('\n'),
    year: text(a.publicationYear),
    container: plain(a.container?.title),
    volume: text(a.container?.volume),
    issue: text(a.container?.issue),
    pages: [a.container?.firstPage, a.container?.lastPage].filter(Boolean).join('-'),
    publisher: arxiv ? 'arXiv' : text(a.publisher?.name ?? a.publisher),
    ...(arxiv ? { arxiv, url: `https://arxiv.org/abs/${arxiv}` } : { doi }),
  };
}

const DOI = /\b10\.\d{4,9}\/[^\s"<>|{}\\^`]+/;
const ARXIV = /arXiv:\s?(\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?\/\d{7})(?:v\d+)?/i;
const doiIn = (s: string) => {
  const found = DOI.exec(s)?.[0];
  return found ? { doi: tidyDoi(found) } : null;
};
let library: Promise<any> | undefined;

const BOOK = 60; // pages. Something shorter may mention the ISBN of the book it came from.

/** Reads the first pages for an identifier. If there is none, the largest words on page one are probably the title. */
export async function readPdf(file: Blob): Promise<{ id: Identifier | null; title: string; long: boolean }> {
  // @ts-ignore This is a separate file that the build puts beside the page.
  library ??= import('/pdf.js').then((p: any) => ((p.GlobalWorkerOptions.workerSrc = '/pdf.worker.js'), p));
  const pdf = await library;
  const task = pdf.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false });
  try {
    const doc = await task.promise;
    const about = await doc.getMetadata().catch(() => null);
    const pages: string[] = [];
    const runs: { size: number; text: string }[] = [];
    for (let n = 1; n <= Math.min(2, doc.numPages); n++) {
      const { items } = await (await doc.getPage(n)).getTextContent();
      pages.push(items.map((i: any) => (i.str ?? '') + (i.hasEOL ? '\n' : '')).join(''));
      if (n > 1) continue;
      for (const i of items) {
        if (!i.str?.trim() || Math.abs(i.transform[1]) > 0.1 * Math.abs(i.transform[0])) continue; // set sideways
        const size = Math.hypot(i.transform[2], i.transform[3]);
        const last = runs.at(-1);
        if (last && Math.abs(last.size - size) < 0.5) last.text += ' ' + i.str;
        else runs.push({ size, text: i.str });
      }
    }
    const stamp = ARXIV.exec(pages[0] ?? '');
    const hidden = JSON.stringify([about?.info ?? {}, about?.metadata ? [...about.metadata] : []]);
    let id: Identifier | null = doiIn(hidden) ?? (stamp ? { arxiv: stamp[1]! } : (doiIn(pages[0] ?? '') ?? doiIn(pages[1] ?? '') ?? null));
    const long = doc.numPages >= BOOK;
    for (let n = 1; long && !id && n <= 12; n++) {
      const { items } = await (await doc.getPage(n)).getTextContent();
      const isbn = isbnIn(items.map((i: any) => (i.str ?? '') + (i.hasEOL ? '\n' : '')).join(''), true);
      if (isbn) id = { isbn };
    }
    const largest = runs.filter((r) => (r.text.match(/\p{L}/gu)?.length ?? 0) >= 15).sort((a, b) => b.size - a.size)[0];
    return { id, long, title: (largest?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) };
  } finally {
    void task.destroy();
  }
}
