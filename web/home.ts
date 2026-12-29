// The desk, with panes that each sum up one part of your work, and the projects screen. One project is at /projects#project-...
import { base64, call, el, when, type Card, type PaperCard, type ProjectCard } from './api.ts';
import { SAMPLES } from './samples.js';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const fail = (e: unknown) => {
  $('problem').hidden = false;
  $('problem').textContent = (e as Error).message;
};
/** Runs something the author asked for, and shows the reason if it fails. */
const attempt = (job: () => Promise<unknown>) => {
  $('problem').hidden = true;
  return job().catch(fail);
};

function askFor(heading: string, action: string, fields: (Node | string)[]): Promise<FormData | null> {
  const form = el('form', { method: 'dialog' }, ...fields);
  const cancel = el('button', { type: 'button', textContent: 'Cancel' });
  form.append(el('div', { className: 'actions' }, cancel, el('button', { className: 'go', textContent: action })));
  const dialog = el('dialog', {}, el('h2', { textContent: heading }), form);
  document.body.append(dialog);
  dialog.showModal();
  dialog.querySelector('input')?.select();
  return new Promise((ok) => {
    let answer: FormData | null = null;
    cancel.onclick = () => dialog.close();
    form.onsubmit = () => void (answer = new FormData(form));
    dialog.onclose = () => (dialog.remove(), ok(answer));
  });
}
const textField = (label: string, value = '') => [
  el('label', { htmlFor: 'field', textContent: label }),
  el('input', { type: 'text', id: 'field', name: 'title', required: true, maxLength: 300, value }),
];

async function newProject() {
  const answer = await askFor('New project', 'Create', textField('What are you working on?'));
  if (answer) location.href = '/projects#' + (await call('POST', '/projects', Object.fromEntries(answer))).id;
}
async function newPaper(project: string) {
  const choice = (value: string, label: string, checked: boolean) =>
    el('label', {}, el('input', { type: 'radio', name: 'format', value, defaultChecked: checked }), label);
  const answer = await askFor('New paper', 'Create', [
    ...textField('Title'),
    el('fieldset', {}, choice('md', 'Markdown, which is easier to start with', true), choice('tex', 'LaTeX', false)),
  ]);
  if (answer) location.href = '/' + (await call('POST', `/projects/${project}/papers`, Object.fromEntries(answer))).id;
}
async function rename(card: Card) {
  const answer = await askFor('Rename', 'Rename', textField('Title', card.title));
  if (!answer) return;
  await call('PUT', `/items/${card.id}/title`, { title: answer.get('title') });
  await show();
}
async function remove(card: Card, what: string) {
  if (
    !(await askFor(`Remove "${card.title}"?`, 'Remove', [
      el('p', { textContent: `${what} It moves to the "removed" folder beside your other work, and nothing is erased.` }),
    ]))
  )
    return;
  await call('POST', `/items/${card.id}/remove`);
  if (location.hash === '#' + card.id) location.hash = '';
  else await show();
}
function menu(card: Card, what: string) {
  const button = (label: string, run: () => Promise<unknown>) => {
    const b = el('button', { textContent: label, onclick: () => void attempt(run) });
    b.setAttribute('aria-label', `${label} ${card.title}`);
    return b;
  };
  return el(
    'span',
    { className: 'menu' },
    button('Rename', () => rename(card)),
    button('Remove', () => remove(card, what)),
  );
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const action = (label: string, run: () => Promise<unknown>, className = '') =>
  el('button', { textContent: label, className, onclick: () => void attempt(run) });
const pane = (id: string, title: string, ...inside: (Node | string)[]) => el('section', { id, className: 'pane' }, el('h2', { textContent: title }), ...inside);
const row = (link: string, title: string, about: string, ...more: Node[]) =>
  el('li', {}, el('div', {}, el('a', { href: link, textContent: title }), el('span', { className: 'about', textContent: about })), ...more);

type Recent = PaperCard & { project: ProjectCard };
function drawWriting(papers: Recent[]) {
  const [last, ...others] = papers;
  if (!last) return pane('writing', 'Carry on writing', el('p', { textContent: 'The papers you work on will appear here. To start one, open a project.' }));
  const changes = last.changed
    ? `Changed since the last checkpoint, “${last.checkpoint}”.`
    : `Nothing has changed since the last checkpoint, “${last.checkpoint}”.`;
  return pane(
    'writing',
    'Carry on writing',
    el(
      'div',
      { className: 'last' },
      el(
        'div',
        {},
        el('a', { href: '/' + last.id, textContent: last.title }),
        el('p', { textContent: `${last.project.title}, saved ${when(last.saved)}` }),
        el('p', { className: 'about', textContent: changes }),
      ),
      el('a', { href: '/' + last.id, className: 'go', textContent: 'Continue' }),
    ),
    el(
      'ul',
      {},
      ...others
        .slice(0, 4)
        .map((p) =>
          row(
            '/' + p.id,
            p.title,
            `${p.project.title}, saved ${when(p.saved)}`,
            el('span', { className: 'about', textContent: p.changed ? 'Changed' : 'No changes' }),
          ),
        ),
    ),
  );
}
function drawProjects(projects: ProjectCard[], title = 'Projects') {
  const about = (p: ProjectCard) => [count(p.papers.length, 'paper'), ...(p.files ? [count(p.files, 'file')] : [])].join(', ');
  return pane(
    'projects',
    title,
    el('ul', {}, ...projects.map((p) => row('/projects#' + p.id, p.title, about(p)))),
    el('div', {}, action('New project', newProject)),
  );
}
function drawWelcome() {
  const sample = el('button', { id: 'sample', className: 'link', textContent: 'open a sample project', onclick: () => void attempt(openSample) });
  return pane(
    'projects',
    'Start your first project',
    el('p', {}, 'A project keeps your notes, files and papers on one subject together. To look around first, ', sample, '.'),
    el('div', {}, action('New project', newProject, 'go')),
  );
}
function drawProject(project: ProjectCard) {
  const papers = project.papers.map((p) => row('/' + p.id, p.title, `Saved ${when(p.saved)}`, menu(p, 'This paper leaves the project.')));
  return [
    el('div', { className: 'heading' }, el('h1', { textContent: project.title }), menu(project, 'The project goes, with all its papers.')),
    el(
      'div',
      { className: 'panes' },
      pane(
        'papers',
        'Papers',
        papers.length ? el('ul', {}, ...papers) : el('p', { textContent: 'There are no papers here yet.' }),
        el(
          'div',
          {},
          action('New paper', () => newPaper(project.id), 'go'),
        ),
      ),
      pane(
        'notes',
        'Notes and files',
        el('p', { textContent: project.files ? count(project.files, 'file') : 'There are none yet.' }),
        el('div', {}, el('a', { href: '/' + project.id, className: 'button', textContent: 'Open notes and files' })),
      ),
    ),
  ];
}

const heading = (title: string) => el('div', { className: 'heading' }, el('h1', { textContent: title }));
const inProjects = location.pathname === '/projects';
let turn = 0;
async function show() {
  const mine = ++turn;
  const [me, projects] = await Promise.all([call('GET', '/me'), call<ProjectCard[]>('GET', '/projects')]);
  if (mine !== turn) return; // another page was asked for in the meantime
  $('who').hidden = !!me.name;
  $('screens').hidden = !me.name;
  $('content').hidden = !me.name;
  $('me').hidden = !me.name;
  $('me').textContent = `Writing as ${me.name}`;
  $<HTMLInputElement>('name').value = me.name;
  const wanted = location.hash.slice(1);
  const project = projects.find((p) => p.id === wanted);
  document.title = project?.title ?? (inProjects ? 'Projects' : 'Your desk');
  if (project) return $('content').replaceChildren(...drawProject(project));
  if (inProjects) {
    $('content').replaceChildren(heading('Projects'), projects.length ? drawProjects(projects, 'Your projects') : drawWelcome());
    if (wanted) throw new Error('That project is not here. It may have been removed.');
    return;
  }
  const papers = projects.flatMap((project) => project.papers.map((p) => ({ ...p, project }))).sort((a, b) => Date.parse(b.saved) - Date.parse(a.saved));
  const panes = projects.length ? [drawWriting(papers), drawProjects(projects)] : [drawWelcome()];
  $('content').replaceChildren(heading('Your desk'), el('div', { className: 'panes' }, ...panes));
}

$('me').onclick = () => {
  $('who').hidden = false;
  $('name').focus();
};
$('who').onsubmit = (e) => {
  e.preventDefault();
  void attempt(async () => {
    await call('PUT', '/me', { name: $<HTMLInputElement>('name').value });
    await show();
  });
};
async function openSample() {
  const project = await call('POST', '/projects', { title: 'Sample project' });
  const { id } = await call('POST', `/projects/${project.id}/papers`, { title: 'Sample paper', format: 'tex' });
  const files = await Promise.all(
    (SAMPLES as { name: string; text?: string; from?: string }[]).map(async ({ name, text, from }) =>
      from ? { name, data: await base64(await (await fetch('/' + from)).blob()) } : { name, text },
    ),
  );
  await call('POST', `/items/${id}/save`, { base: (await call('GET', `/items/${id}`)).head, files });
  await call('POST', `/items/${id}/checkpoint`, { note: 'Added the sample text' });
  location.href = '/' + id;
}
// Coming back with the browser's Back button should show fresh dates.
addEventListener('hashchange', () => {
  scrollTo(0, 0);
  void attempt(show);
});
addEventListener('pageshow', (e) => e.persisted && void attempt(show));
void attempt(show);
