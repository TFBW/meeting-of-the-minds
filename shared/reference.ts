// What the library knows about one thing the author saved, and how that becomes a BibTeX entry.
// Both the browser and the server use this.

export const TYPES = {
  article: 'Journal article',
  preprint: 'Preprint',
  conference: 'Conference paper',
  book: 'Book',
  chapter: 'Book chapter',
  report: 'Report',
  thesis: 'Thesis',
  webpage: 'Web page',
  other: 'Something else',
} as const;
export type Type = keyof typeof TYPES;

/** The details that the author can change. All are text, and an empty one is not known. */
export const FIELDS = [
  'type',
  'title',
  'authors', // one on each line, as "Family, Given", or a group's name alone
  'year',
  'container', // the journal, book or conference it appeared in
  'volume',
  'issue',
  'pages',
  'publisher',
  'doi',
  'arxiv',
  'isbn', // always as 13 digits
  'url',
  'note', // the author's own words, which never leave the library
  'quote',
] as const;
export type Details = Record<(typeof FIELDS)[number], string>;
export type Saved = { name: string; size: number; hash: string };
export type Reference = Details & {
  format: 1;
  id: string;
  added: string;
  /** The name that papers cite it by. It is given when first needed, and then stays. */
  key: string;
  /** Details were filled in by a look-up, and the author has not yet said they are right. */
  unchecked: boolean;
  files: Saved[];
};

const IN_SOMETHING = ['article', 'conference', 'chapter'];

/** What a proper citation still lacks. */
export function lacking(r: Details): string[] {
  const missing: string[] = [];
  if (!r.title) missing.push('title');
  if (r.type !== 'webpage') {
    if (!r.authors) missing.push('authors');
    if (!r.year) missing.push('year');
  }
  if (IN_SOMETHING.includes(r.type) && !r.container) missing.push(r.type === 'article' ? 'journal' : r.type === 'chapter' ? 'book' : 'conference');
  if (r.type === 'webpage' && !r.url) missing.push('address');
  return missing;
}
/** A note is something whose source is not known yet. */
export const isNote = (r: Details, files = 0) => !files && !r.title && !r.authors && !r.doi && !r.arxiv && !r.isbn && !r.url;
export const state = (r: Reference) => (isNote(r, r.files.length) ? 'Note' : lacking(r).length ? 'Needs details' : 'Ready to cite');

export const people = (r: Details) =>
  r.authors
    .split('\n')
    .map((a) => a.trim())
    .filter(Boolean);
const family = (author: string) => author.split(',')[0]!.trim();
/** "Carlson, 1913", or as much of it as is known. */
export function short(r: Details): string {
  const names = people(r).map(family);
  const who = names.length > 2 ? `${names[0]} et al.` : names.join(' and ');
  return [who, r.year].filter(Boolean).join(', ');
}
export const heading = (r: Reference) =>
  r.title ||
  (r.note && `“${r.note.split('\n')[0]!.slice(0, 120)}”`) ||
  r.doi ||
  (r.arxiv && `arXiv:${r.arxiv}`) ||
  (r.isbn && `ISBN ${r.isbn}`) ||
  r.url ||
  r.files[0]?.name ||
  'Untitled';

export function makeKey(r: Reference, taken: Set<string>): string {
  const simple = (s: string) =>
    s
      .normalize('NFKD')
      .replace(/[^a-zA-Z0-9]/g, '')
      .toLowerCase();
  const word = heading(r)
    .split(/\s+/)
    .map(simple)
    .find((w) => w.length > 3);
  const stem = (simple(family(people(r)[0] ?? '')).slice(0, 30) || word?.slice(0, 30) || 'ref') + simple(r.year);
  if (!taken.has(stem)) return stem;
  for (let n = 2; ; n++) if (!taken.has(`${stem}-${n}`)) return `${stem}-${n}`;
}

const BIB = { article: 'article', conference: 'inproceedings', book: 'book', chapter: 'incollection', report: 'techreport', thesis: 'phdthesis' } as Record<
  string,
  string
>;
const braced = (s: string) =>
  s
    .replace(/[{}\\]/g, ' ')
    .replace(/[&%$#_]/g, '\\$&')
    .replace(/\s+/g, ' ')
    .trim();
const plainly = (s: string) => s.replace(/[{}\\\s]/g, '');
export const isKey = (s: unknown): s is string => typeof s === 'string' && /^[^\s,{}"#%\\~]{1,100}$/.test(s);

export function toBib(r: Reference): string {
  const title = r.title || 'Details to be completed'; // the author's own note stays private
  const kind = BIB[r.type] ?? 'misc';
  const fields: [string, string][] = [
    ['title', `{${braced(title)}}`], // the second pair of braces keeps the capitals as they are
    [
      'author',
      people(r)
        .map((a) => (a.includes(',') ? braced(a) : `{${braced(a)}}`))
        .join(' and '),
    ],
    [r.type === 'article' ? 'journal' : BIB[r.type] === 'inproceedings' || r.type === 'chapter' ? 'booktitle' : 'howpublished', braced(r.container)],
    ['year', braced(r.year)],
    ['volume', braced(r.volume)],
    ['number', braced(r.issue)],
    ['pages', braced(r.pages).replace(/\s*[-–—]+\s*/, '--')],
    [r.type === 'thesis' ? 'school' : r.type === 'report' ? 'institution' : 'publisher', braced(r.publisher)],
    ['doi', plainly(r.doi)],
    ['isbn', plainly(r.isbn)],
    ['eprint', plainly(r.arxiv)],
    ['url', r.doi ? '' : plainly(r.url || (r.arxiv && `https://arxiv.org/abs/${r.arxiv}`))],
    ['note', r.type === 'webpage' ? `Accessed ${r.added.slice(0, 10)}` : ''],
    ['libraryid', r.id],
  ];
  if (r.arxiv && !r.container) fields[2] = ['howpublished', `arXiv:${plainly(r.arxiv)}`];
  const lines = fields.filter(([, v]) => v && v !== '{}').map(([k, v]) => `  ${k} = {${v}},\n`);
  return `@${kind}{${r.key},\n${lines.join('')}}\n`;
}

type Entry = { key: string; start: number; end: number; text: string };
export function entries(bib: string): Entry[] {
  const found: Entry[] = [];
  const open = /@(\w+)\s*\{\s*([^,\s{}]*)\s*,/g;
  for (let m; (m = open.exec(bib));) {
    if (/^(comment|preamble|string)$/i.test(m[1]!)) continue;
    let depth = 1;
    let at = open.lastIndex;
    for (; at < bib.length && depth; at++) {
      if (bib[at] === '\\') at++;
      else if (bib[at] === '{') depth++;
      else if (bib[at] === '}') depth--;
    }
    if (depth) break; // the author is in the middle of writing it
    found.push({ key: m[2]!, start: m.index, end: at, text: bib.slice(m.index, at) });
    open.lastIndex = at;
  }
  return found;
}
/** The entry in a paper's reference list that came from this item. */
export const entryOf = (bib: string, id: string) => entries(bib).find((e) => new RegExp(`\\blibraryid\\s*=\\s*[{"]${id}[}"]`).test(e.text));

/** Puts a reference in a paper's list, or brings the one already there up to date. Gives null if another has its key. */
export function place(bib: string, r: Reference): string | null {
  const mine = entryOf(bib, r.id);
  const entry = toBib(mine ? { ...r, key: mine.key } : r); // the paper may cite it by a name the author chose there
  if (mine) return bib.slice(0, mine.start) + entry.trimEnd() + bib.slice(mine.end);
  const other = entries(bib).find((e) => e.key === r.key);
  if (other && !(r.doi && plainly(other.text).toLowerCase().includes(plainly(r.doi)))) return null;
  if (other) return bib.slice(0, other.start) + entry.trimEnd() + bib.slice(other.end); // the author typed the same one in by hand
  return bib.trim() ? `${bib.trimEnd()}\n\n${entry}` : entry;
}

export type Identifier = { doi: string } | { arxiv: string } | { isbn: string };

/** The first ISBN in some text whose last digit checks, as 13 digits. Outside a book, only one that is all of the text will do. */
export function isbnIn(text: string, labelled = false): string {
  const number = String.raw`((?:97[89][-\s\u2010-\u2015]{0,3})?(?:\d[-\s\u2010-\u2015]{0,3}){9}[\dXx])(?!\d)`;
  const all = new RegExp(labelled ? String.raw`ISBN\D{0,30}?(?:1[03]\D{1,20}?)?` + number : String.raw`^\s*(?:ISBN(?:-?1[03])?[:\s]*)?` + number, 'gi');
  for (const [, found] of text.matchAll(all)) {
    const d = found!.replace(/[^\dXx]/g, '').toUpperCase();
    const sum = (weight: (i: number) => number) => [...d].reduce((t, c, i) => t + (c === 'X' ? 10 : Number(c)) * weight(i), 0);
    if (d.length === 13 && sum((i) => (i % 2 ? 3 : 1)) % 10 === 0) return d;
    if (d.length === 10 && sum((i) => 10 - i) % 11 === 0) {
      const stem = '978' + d.slice(0, 9);
      return stem + ((10 - ([...stem].reduce((t, c, i) => t + Number(c) * (i % 2 ? 3 : 1), 0) % 10)) % 10);
    }
  }
  return '';
}

/** Finds the identifier in something typed or pasted. */
export function identify(s: string): Identifier | { url: string } | null {
  const text = s.trim();
  const isbn = /^(ISBN\b)?[-:\s\dXx\u2010-\u2015]+$/i.test(text) && isbnIn(text);
  if (isbn) return { isbn };
  const arxiv = /^(?:arxiv:\s*|https?:\/\/(?:www\.)?arxiv\.org\/(?:abs|pdf)\/)([a-z-]+(?:\.[a-z]{2})?\/\d{7}|\d{4}\.\d{4,5})(v\d+)?(?:\.pdf)?\/?$/i.exec(text);
  if (arxiv) return { arxiv: arxiv[1]! };
  const doi = /^(?:doi:\s*|https?:\/\/(?:dx\.)?doi\.org\/)?(10\.\d{4,9}\/\S+)$/i.exec(text);
  if (doi) return { doi: tidyDoi(doi[1]!) };
  if (/^https?:\/\/[^\s]+$/i.test(text) && URL.canParse(text)) return { url: text };
  return null;
}
export function tidyDoi(doi: string): string {
  let d = doi.replace(/[\u2010-\u2015]/g, '-').replace(/[.,;:'\u2019\u201d\]]+$/, '');
  while (d.endsWith(')') && d.split(')').length > d.split('(').length) d = d.slice(0, -1);
  return d.replace(/[.,;:]+$/, '').toLowerCase();
}
