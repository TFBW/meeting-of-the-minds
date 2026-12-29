// Reads a .bib file into the library. It is apart from the library page because it brings the maths and LaTeX readers with it.
// @ts-ignore
import { parseBib, people, plain } from '../shared/render.js';
import { identify, isbnIn, type Details, type Type } from '../shared/reference.ts';

const KINDS: Record<string, Type> = {
  article: 'article',
  inproceedings: 'conference',
  conference: 'conference',
  book: 'book',
  incollection: 'chapter',
  inbook: 'chapter',
  techreport: 'report',
  report: 'report',
  phdthesis: 'thesis',
  mastersthesis: 'thesis',
  thesis: 'thesis',
  online: 'webpage',
  unpublished: 'other',
};
export function fromBib(source: string): (Partial<Details> & { key: string })[] {
  return Object.values(parseBib(source) as Record<string, { type: string; key: string; fields: Record<string, string> }>).map(({ type, key, fields: f }) => {
    const get = (...names: string[]) => plain((names.map((n) => f[n]).find(Boolean) ?? '').replace(/\\((?:La)?TeX)(?![a-zA-Z])/g, '$1')).trim();
    const doi = identify(f.doi ?? '');
    const eprint = /arxiv/i.test(`${f.archiveprefix} ${f.eprinttype} ${f.journal} ${f.howpublished}`) ? identify('arXiv:' + (f.eprint ?? '')) : null;
    return {
      key,
      type: KINDS[type] ?? 'other',
      title: get('title'),
      authors: people(f.author ?? f.editor)
        .filter((p: any) => !p.others)
        .map((p: any) => [p.last, p.first].filter(Boolean).join(', '))
        .join('\n'),
      year: get('year') || (/\d{4}/.exec(f.date ?? '')?.[0] ?? ''),
      container: get('journal', 'journaltitle', 'booktitle'),
      volume: get('volume'),
      issue: get('number', 'issue'),
      pages: get('pages'),
      publisher: get('publisher', 'school', 'institution'),
      doi: doi && 'doi' in doi ? doi.doi : '',
      arxiv: eprint && 'arxiv' in eprint ? eprint.arxiv : '',
      isbn: isbnIn(f.isbn ?? ''),
      url: /^https?:\/\/\S+$/.test(f.url ?? '') ? f.url!.replace(/\\/g, '') : '',
      note: get('annote'),
    };
  });
}
