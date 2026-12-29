// The first page: your projects and the papers in them.
import { base64, call, el, when, type Card } from './api.ts';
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
  await show();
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

function drawProject(project: Card) {
  const papers = project.papers.map((p) =>
    el(
      'li',
      {},
      el('a', { href: '/' + p.id, textContent: p.title }),
      el('span', { className: 'when', textContent: `Saved ${when(p.saved)}` }),
      menu(p, 'This paper leaves the project.'),
    ),
  );
  const files = project.files === 0 ? 'Notes and files (none yet)' : `Notes and files (${project.files})`;
  return el(
    'section',
    { className: 'project' },
    el('header', {}, el('h2', { textContent: project.title }), menu(project, 'The project goes, with all its papers.')),
    el('ul', {}, ...papers, el('li', {}, el('a', { href: '/' + project.id, textContent: files }))),
    el('div', { className: 'add' }, el('button', { textContent: 'New paper', onclick: () => void attempt(() => newPaper(project.id)) })),
  );
}

async function show() {
  const [me, projects] = await Promise.all([call('GET', '/me'), call<Card[]>('GET', '/projects')]);
  $('who').hidden = !!me.name;
  $('content').hidden = !me.name;
  $('me').hidden = !me.name;
  $('me').textContent = `Writing as ${me.name}`;
  $<HTMLInputElement>('name').value = me.name;
  $('empty').hidden = projects.length > 0;
  $('projects').replaceChildren(...projects.map(drawProject));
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
$('new').onsubmit = (e) => {
  e.preventDefault();
  void attempt(async () => {
    const field = $<HTMLInputElement>('title');
    await call('POST', '/projects', { title: field.value });
    field.value = '';
    await show();
  });
};
$('sample').onclick = () =>
  void attempt(async () => {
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
  });
// Coming back with the browser's Back button should show fresh dates.
addEventListener('pageshow', (e) => e.persisted && void attempt(show));
void attempt(show);
