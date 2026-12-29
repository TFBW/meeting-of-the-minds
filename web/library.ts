// The library: everything the author has saved to read or cite, with one item open beside the list at /library#ref-...
import { base64, call, el, type ProjectCard } from './api.ts';
import { lookUp, readPdf, type Found } from './lookup.ts';
import {
  heading,
  identify,
  isbnIn,
  isNote,
  lacking,
  short,
  state,
  toBib,
  TYPES,
  type Details,
  type Identifier,
  type Reference,
  type Type,
} from '../shared/reference.ts';

type Item = Reference & { uses: { project: string; papers: string[] }[] };
type New = Partial<Details> & { unchecked?: boolean; key?: string };

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
let items: Item[] = [],
  projects: ProjectCard[] = [];

let fading = 0;
/** Says how something went. Progress, which ends in an ellipsis, stays until there is a result. */
const tell = (words: string) => {
  clearTimeout(fading);
  $('state').textContent = words;
  if (!words.endsWith('…')) fading = window.setTimeout(() => ($('state').textContent = ''), 8000);
};
/** Runs something the author asked for, and shows the reason if it fails. */
const attempt = (job: () => Promise<unknown>) => {
  $('problem').hidden = true;
  return job().catch((e) => {
    tell('');
    $('problem').hidden = false;
    $('problem').textContent = (e as Error).message;
    $('problem').scrollIntoView({ block: 'nearest' });
  });
};
const button = (label: string, run: () => Promise<unknown>, className = '') =>
  el('button', { type: 'button', textContent: label, className, onclick: () => void attempt(run) });
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

async function load() {
  const [all, theirs] = await Promise.all([call<{ items: Item[] }>('GET', '/library'), call<ProjectCard[]>('GET', '/projects')]);
  items = all.items;
  projects = theirs;
}
const opened = () => items.find((i) => i.id === location.hash.slice(1));

/* ---------- the list ---------- */

function drawList() {
  const show = $<HTMLSelectElement>('show');
  const chosen = show.value;
  const states = ['Ready to cite', 'Needs details', 'Note'];
  const used = projects.filter((p) => items.some((i) => i.uses.some((u) => u.project === p.id)));
  show.replaceChildren(
    new Option('Everything', ''),
    ...states.map((s) => new Option(s === 'Note' ? 'Notes' : s, s)),
    ...used.map((p) => new Option(`In ${p.title}`, p.id)),
  );
  show.value = chosen;
  if (show.selectedIndex < 0) show.value = '';

  const asked = $<HTMLInputElement>('search').value;
  const number = identify(asked);
  const words = number && 'isbn' in number ? [number.isbn] : asked.toLowerCase().split(/\s+/).filter(Boolean);
  const found = items.filter((i) => {
    if (show.value && state(i) !== show.value && !i.uses.some((u) => u.project === show.value)) return false;
    const text = [i.title, i.authors, i.year, i.container, i.publisher, i.note, i.quote, i.doi, i.arxiv, i.isbn, i.url, i.key, ...i.files.map((f) => f.name)]
      .join('\n')
      .toLowerCase();
    return words.every((w) => text.includes(w));
  });
  $('find').hidden = !items.length;
  $('none').hidden = found.length > 0;
  $('none').textContent = items.length
    ? 'Nothing here matches that.'
    : 'Nothing is saved yet. Your library is private, and every project can use what is in it.';
  const some = unfinished();
  $('unfinished').hidden = !some.length;
  $('unfinished').replaceChildren(
    el('span', { textContent: `${count(some.length, 'item')} still ${some.length === 1 ? 'needs its' : 'need their'} details from the registries.` }),
    button('Look them up', completeAll),
  );
  const current = opened();
  $('list').replaceChildren(
    ...found.map((i) => {
      const about = [
        short(i),
        i.type === 'webpage' && i.url ? new URL(i.url).hostname : i.container,
        i.files.length ? count(i.files.length, 'file') : '',
        i.uses.length ? `in ${count(i.uses.length, 'project')}` : '',
      ];
      const link = el(
        'a',
        { href: '#' + i.id },
        el('span', {}, el('strong', { textContent: heading(i) }), el('span', { className: 'about', textContent: about.filter(Boolean).join(' · ') })),
        el('span', { className: 'about', textContent: state(i) }),
      );
      if (i === current) link.setAttribute('aria-current', 'true');
      return el('li', {}, link);
    }),
  );
}

/* ---------- one item ---------- */

const NAMES: Record<string, string> = {
  title: 'Title',
  authors: 'Authors, one on each line as Family, Given',
  year: 'Year',
  volume: 'Volume',
  issue: 'Issue',
  pages: 'Pages',
  publisher: 'Publisher',
  doi: 'DOI',
  arxiv: 'arXiv number',
  isbn: 'ISBN',
  url: 'Web address',
  note: 'Your private note',
  quote: 'Quotation',
};
const WIDTHS: Record<string, string> = {
  year: 'third',
  volume: 'third',
  issue: 'third',
  pages: 'half',
  publisher: 'half',
  doi: 'half',
  arxiv: 'half',
  isbn: 'half',
};
const WITHIN: Partial<Record<Type, string>> = { article: 'Journal', conference: 'Conference', chapter: 'Book', webpage: 'Site' };
/** What to ask for. Anything else that is already known is shown as well. */
const ASK: Partial<Record<Type, string[]>> = {
  article: ['container', 'volume', 'issue', 'pages', 'doi'],
  conference: ['container', 'pages', 'publisher', 'doi'],
  chapter: ['container', 'pages', 'publisher', 'doi'],
  preprint: ['arxiv', 'doi'],
  book: ['publisher', 'isbn', 'doi'],
  webpage: [],
  other: ['container', 'publisher', 'isbn', 'doi'],
};
const ORDER = ['title', 'authors', 'year', 'container', 'volume', 'issue', 'pages', 'publisher', 'isbn', 'doi', 'arxiv', 'url', 'quote'] as const;

async function change(item: Item, details: New) {
  await call('PUT', `/library/${item.id}`, details);
  Object.assign(item, details);
}
function field(item: Item, name: keyof Details) {
  const long = name === 'authors' || name === 'note' || name === 'quote' || name === 'title';
  const box = long ? el('textarea', { value: item[name], rows: name === 'title' ? 1 : 2 }) : el('input', { value: item[name] });
  box.id = 'field-' + name;
  box.onchange = () =>
    void attempt(async () => {
      const was = item[name];
      let value = box.value.trim();
      if (name === 'doi') {
        const id = identify(value);
        if (id && 'doi' in id) value = id.doi;
      }
      if (name === 'isbn') value = isbnIn(value) || value;
      try {
        // A title the author wrote is no longer a guess that a look-up may replace.
        await change(item, { [name]: value, ...(name === 'title' && item.unchecked && !item.authors ? { unchecked: false } : {}) });
        box.value = value;
      } catch (e) {
        box.value = was;
        throw e;
      }
      tell('Saved.');
      if ((name === 'doi' || name === 'arxiv' || name === 'isbn') && value && lacking(item).length) await complete(item);
      if (opened() === item) drawSummary(item);
      drawList();
    });
  return el('label', { className: WIDTHS[name] ?? '' }, name === 'container' ? (WITHIN[item.type as Type] ?? 'Published in') : NAMES[name]!, box);
}
/** The ISBN on anything but a book belongs to the book it is in. */
const identifier = (d: New): Identifier | null =>
  d.doi ? { doi: d.doi } : d.arxiv ? { arxiv: d.arxiv } : d.isbn && (d.type === 'book' || d.type === 'other') ? { isbn: d.isbn } : null;

/** Those a registry should know, but that were saved while it could not be reached. */
const unfinished = () => items.filter((i) => identifier(i) && lacking(i).length);
async function completeAll() {
  const all = unfinished();
  let done = 0;
  for (const [n, item] of all.entries()) {
    tell(`Looking up ${n + 1} of ${all.length}…`);
    done += Number(
      await fill(item).then(
        (found) => !!found,
        () => false,
      ),
    );
  }
  await refresh();
  const left = all.length - done;
  tell(`Filled in ${count(done, 'item')}.${left ? ` ${left} could not be found just now. Try again later, or fill in the details by hand.` : ''}`);
}
/** Fills in what is empty, and leaves what the author wrote. Gives the number of fields filled in, or null if no registry knows it. */
async function fill(item: Item): Promise<number | null> {
  const id = identifier(item)!;
  const found = await lookUp(id);
  if (!found) return null;
  const guessed = item.unchecked && !item.authors && !!found.title && !('isbn' in id); // the title was only the largest words on the first page
  const wanted = Object.fromEntries(
    Object.entries(found).filter(
      ([name, value]) =>
        value && (name === 'type' ? guessed || (item.type === 'other' && !item.title) : (name === 'title' && guessed) || !item[name as keyof Details]),
    ),
  );
  if (Object.keys(wanted).length) await change(item, { ...wanted, unchecked: true });
  return Object.keys(wanted).length;
}
async function complete(item: Item) {
  if (!identifier(item)) return;
  tell('Looking up the details…');
  const filled = await fill(item);
  if (filled === null) throw new Error('The registries do not know that number. Check it, or fill in the details by hand.');
  tell(filled ? 'Filled in the details that were empty.' : 'There was nothing to add.');
  if (opened() === item) drawItem();
  drawList();
}

function drawSummary(item: Item) {
  const missing = lacking(item);
  const says = isNote(item, item.files.length)
    ? 'A note. Add a DOI or a title below when you find the source.'
    : missing.length
      ? `Needs ${missing.join(', ').replace(/, ([^,]*)$/, ' and $1')} before it is ready to cite.`
      : 'Ready to cite.';
  $('summary').replaceChildren(
    el('h2', { textContent: heading(item) }),
    el('p', { className: 'about', textContent: [short(item), says].filter(Boolean).join('. ') }),
  );
}

function drawItem() {
  const item = opened();
  const pane = $('item');
  document.body.classList.toggle('open', !!item);
  pane.hidden = !item;
  if (!item) return pane.replaceChildren();

  const type = el(
    'select',
    {
      id: 'field-type',
      onchange: () =>
        void attempt(async () => {
          await change(item, { type: type.value });
          drawItem();
          drawList();
        }),
    },
    ...Object.entries(TYPES).map(([value, label]) => new Option(label, value, false, value === item.type)),
  );
  const ask = ['title', 'authors', 'year', 'url', ...(ASK[item.type as Type] ?? ['publisher', 'doi'])];
  const check = el(
    'div',
    { className: 'check' },
    el('p', { textContent: 'These details were filled in automatically. Check them against the source.' }),
    button('They are right', async () => {
      await change(item, { unchecked: false });
      drawItem();
    }),
  );
  const more = el('input', { type: 'file', hidden: true, multiple: true });
  more.onchange = () =>
    void attempt(async () => {
      for (const f of more.files!) await attach(item.id, f);
      await refresh();
    });
  const address = item.doi ? `https://doi.org/${encodeURI(item.doi)}` : item.arxiv ? `https://arxiv.org/abs/${item.arxiv}` : item.url;

  pane.replaceChildren(
    el('a', { id: 'back', href: '#', textContent: 'Back to the library' }),
    el('div', { id: 'summary' }),
    el(
      'div',
      { className: 'row' },
      ...item.files
        .slice(0, 1)
        .map((f) => el('a', { className: 'go', href: fileAt(item, f.hash), target: '_blank', textContent: /\.pdf$/i.test(f.name) ? 'Open PDF' : 'Open file' })),
      ...(address ? [el('a', { className: 'button', href: address, target: '_blank', rel: 'noopener noreferrer', textContent: 'Open source' })] : []),
      ...(identifier(item) && lacking(item).length ? [button('Look up details', () => complete(item))] : []),
      button('Copy BibTeX', async () => {
        await navigator.clipboard.writeText(toBib({ ...item, key: item.key || 'reference' }));
        tell('Copied.');
      }),
    ),
    ...(item.unchecked ? [check] : []),
    el('h3', { textContent: 'Projects' }),
    ...drawUses(item),
    el('h3', { textContent: 'Details' }),
    field(item, 'note'),
    el('div', { id: 'fields' }, el('label', {}, 'Kind', type), ...ORDER.filter((n) => ask.includes(n) || item[n]).map((n) => field(item, n))),
    el('h3', { textContent: 'Files' }),
    ...(item.files.length
      ? [
          el(
            'ul',
            {},
            ...item.files.map((f) => {
              const remove = button('Remove', async () => {
                if (!(await sure(`Remove ${f.name}?`, 'The item stays in your library. The file moves to the “removed” folder beside your other work.')))
                  return;
                await call('POST', `/library/${item.id}/files/${f.hash}/remove`);
                await refresh();
              });
              remove.setAttribute('aria-label', `Remove ${f.name}`);
              return el('li', {}, el('div', {}, el('a', { href: fileAt(item, f.hash), target: '_blank', textContent: f.name })), remove);
            }),
          ),
        ]
      : []),
    el(
      'div',
      { className: 'row' },
      button('Add a file', async () => more.click()),
      more,
    ),
    el(
      'div',
      { className: 'row last' },
      button('Remove from library', async () => {
        const kept = item.uses.some((u) => u.papers.length) ? ' Papers that cite it keep their own copy of the reference.' : '';
        if (!(await sure(`Remove “${heading(item)}”?`, `It leaves your library and every project.${kept}`))) return;
        await call('POST', `/library/${item.id}/remove`);
        location.hash = '';
        await refresh();
        tell('Removed.');
      }),
    ),
  );
  drawSummary(item);
}
const fileAt = (item: Item, hash: string) => `/api/library/${item.id}/files/${hash}`;

/** The projects that have chosen this item, and which of their papers have it in their reference list. */
function drawUses(item: Item) {
  const rows = item.uses.flatMap((use) => {
    const project = projects.find((p) => p.id === use.project);
    if (!project) return [];
    const drop = button('Take off', async () => {
      await call('POST', `/library/${item.id}/projects`, { project: project.id, wanted: false });
      await refresh();
    });
    drop.setAttribute('aria-label', `Take off the list for ${project.title}`);
    return [
      el('li', {}, el('div', {}, el('a', { href: '/projects#' + project.id, textContent: project.title })), drop),
      ...project.papers.map((paper) => {
        const listed = use.papers.includes(paper.id);
        const put = button(listed ? 'Update' : 'Add reference', async () => {
          const { key } = await call('POST', `/library/${item.id}/cite`, { paper: paper.id });
          await refresh();
          tell(`“${paper.title}” can now cite this as ${key}. In the paper, choose it from the list of references or type @${key}.`);
        });
        put.setAttribute('aria-label', `${put.textContent} in ${paper.title}`);
        return el(
          'li',
          { className: 'paper' },
          el(
            'div',
            {},
            el('a', { href: '/' + paper.id, textContent: paper.title }),
            el('span', { className: 'about', textContent: listed ? 'Has this reference' : 'Paper' }),
          ),
          put,
        );
      }),
    ];
  });
  const others = projects.filter((p) => !item.uses.some((u) => u.project === p.id));
  const add = el('select', { ariaLabel: 'Add to a project' }, new Option('Add to a project…', ''), ...others.map((p) => new Option(p.title, p.id)));
  add.onchange = () =>
    void attempt(async () => {
      await call('POST', `/library/${item.id}/projects`, { project: add.value, wanted: true });
      await refresh();
    });
  return [
    ...(rows.length ? [el('ul', {}, ...rows)] : []),
    ...(others.length
      ? [add]
      : rows.length
        ? []
        : [el('p', { className: 'about', textContent: 'You have no projects yet. Start one on the Projects screen.' })]),
  ];
}

function sure(question: string, about: string, action = 'Remove'): Promise<boolean> {
  const cancel = el('button', { type: 'button', textContent: 'Cancel' });
  const form = el('form', { method: 'dialog' }, el('div', { className: 'actions' }, cancel, el('button', { className: 'go', textContent: action })));
  const dialog = el('dialog', {}, el('h2', { textContent: question }), el('p', { textContent: about }), form);
  document.body.append(dialog);
  dialog.showModal();
  return new Promise((ok) => {
    let yes = false;
    cancel.onclick = () => dialog.close();
    form.onsubmit = () => void (yes = true);
    dialog.onclose = () => (dialog.remove(), ok(yes));
  });
}

/* ---------- saving things ---------- */

async function save(details: New): Promise<{ id: string; already: boolean }> {
  const { ids, already } = await call<{ ids: string[]; already: string[] }>('POST', '/library', { items: [details] });
  return { id: ids[0]!, already: already.length > 0 };
}
/** Looks something up, if the registries can be reached and know it. Otherwise it is still saved, with the reason. */
async function details(id: Identifier): Promise<{ found: Found; trouble: string }> {
  try {
    const found = await lookUp(id);
    return { found: { ...id, ...found }, trouble: found ? '' : 'The registries do not know that number.' };
  } catch (e) {
    return { found: id, trouble: (e as Error).message };
  }
}
async function saveWords(words: string, more: New = {}) {
  const id = identify(words);
  if (!id) return finish(await save({ ...more, note: [words, more.note].filter(Boolean).join('\n') }));
  if ('url' in id) return finish(await save({ type: 'webpage', ...more, url: id.url }));
  tell('Looking up the details…');
  const { found, trouble } = await details(id);
  return finish(await save({ ...found, quote: more.quote ?? '', unchecked: !trouble }), trouble);
}
async function finish({ id, already }: { id: string; already: boolean }, trouble = '') {
  location.hash = id;
  await refresh();
  tell(already ? 'That was already in your library.' : `Saved.${trouble ? ` ${trouble} You can fill in the details by hand.` : ''}`);
}

const hashOf = async (file: Blob) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer())), (b) => b.toString(16).padStart(2, '0')).join('');
const attach = async (id: string, file: File) => call('POST', `/library/${id}/files`, { name: file.name, data: await base64(file) });

async function saveFile(file: File): Promise<{ id: string; already: boolean }> {
  const hash = await hashOf(file);
  const same = items.find((i) => i.files.some((f) => f.hash === hash));
  if (same) return { id: same.id, already: true };
  const name = file.name.replace(/\.[^.]+$/, '').replace(/_/g, ' ');
  let wanted: New = { type: 'other', title: name };
  if (/\.pdf$/i.test(file.name)) {
    const { id, title, long } = await readPdf(file).catch(() => ({ id: null, title: '', long: false }));
    wanted = { type: long ? 'book' : 'article', title: title || name, unchecked: true };
    if (id) {
      const { found, trouble } = await details(id);
      wanted = trouble ? { ...wanted, ...id, ...('isbn' in id ? { type: 'book' } : {}) } : { ...found, unchecked: true };
    }
  }
  const saved = await save(wanted);
  await attach(saved.id, file);
  return saved;
}
async function saveFiles(files: File[]) {
  let made = 0,
    had = 0,
    last = '';
  const failed: string[] = [];
  for (const [n, file] of files.entries()) {
    tell(`Reading ${files.length > 1 ? `${n + 1} of ${files.length}: ` : ''}${file.name}…`);
    try {
      if (/\.bib$/i.test(file.name)) {
        // @ts-ignore This is a separate file that the build puts beside the page.
        const { fromBib } = (await import('/bibtex.js')) as typeof import('./bibtex.ts');
        const wanted = fromBib(await file.text());
        if (!wanted.length) throw new Error('there are no references in it.');
        const { ids, already } = await call('POST', '/library', { items: wanted });
        made += ids.length - already.length;
        had += already.length;
      } else {
        const { id, already } = await saveFile(file);
        already ? had++ : made++;
        last = id;
      }
      await load();
      drawList();
    } catch (e) {
      failed.push(`${file.name}: ${(e as Error).message}`);
    }
  }
  if (files.length === 1 && last) location.hash = last;
  await refresh();
  tell([made && `Saved ${count(made, 'item')}.`, had && `${had} ${had === 1 ? 'was' : 'were'} already here.`].filter(Boolean).join(' '));
  if (failed.length) throw new Error(`Not saved. ${failed.join(' ')}`);
}

/** The bookmark opens this page with what the author was reading. Nothing is saved until they agree, since any site could open such a link. */
async function fromBookmark(): Promise<void> {
  const sent = /^#save=(.*)$/.exec(location.hash)?.[1];
  if (!sent) return;
  history.replaceState(null, '', '/library');
  const { url = '', title = '', quote = '' } = JSON.parse(decodeURIComponent(sent));
  const id = identify(String(url));
  if (!id) throw new Error('That page has no address that can be saved.');
  if (await sure('Save this page?', [title, url, quote && `“${quote}”`].filter(Boolean).join('\n\n'), 'Save'))
    await saveWords(String(url), { title: String(title), quote: String(quote) });
}

/* ---------- the page ---------- */

async function refresh() {
  await load();
  drawList();
  drawItem();
}
$<HTMLFormElement>('add').onsubmit = (e) => {
  e.preventDefault();
  const box = $<HTMLInputElement>('new');
  const words = box.value.trim();
  if (words)
    void attempt(async () => {
      box.value = '';
      await saveWords(words).catch((e) => {
        box.value ||= words;
        throw e;
      });
    });
};
$('choose').onclick = () => $('pick').click();
$<HTMLInputElement>('pick').onchange = (e) => {
  const input = e.target as HTMLInputElement;
  const files = [...input.files!];
  input.value = '';
  void attempt(() => saveFiles(files));
};
const holdsFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
addEventListener('dragover', (e) => {
  if (!holdsFiles(e)) return;
  e.preventDefault();
  document.body.classList.add('dropping');
});
addEventListener('dragleave', (e) => !e.relatedTarget && document.body.classList.remove('dropping'));
addEventListener('drop', (e) => {
  document.body.classList.remove('dropping');
  if (!holdsFiles(e)) return;
  e.preventDefault();
  const files = [...e.dataTransfer!.files];
  void attempt(() => saveFiles(files));
});
$('search').oninput = $('show').onchange = drawList;
$<HTMLAnchorElement>('mark').href =
  `javascript:void open(${JSON.stringify(location.origin + '/library#save=')}+encodeURIComponent(JSON.stringify({url:location.href,title:document.title,quote:String(getSelection()).slice(0,2000)})))`;
$('mark').onclick = (e) => {
  e.preventDefault();
  tell('Drag the button to your bookmarks bar, and click it there.');
};
addEventListener('hashchange', () =>
  attempt(async () => {
    if (location.hash.startsWith('#save=')) return fromBookmark();
    drawList();
    drawItem();
    if (opened() && document.body.clientWidth <= 960) scrollTo(0, 0);
  }),
);
addEventListener('pageshow', (e) => e.persisted && void attempt(refresh));
void attempt(async () => {
  await refresh();
  document.body.dataset.ready = '';
  await fromBookmark();
});
