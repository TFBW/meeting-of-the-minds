// The checkpoint view: a diagram of every checkpoint with the working set at the end, and beside
// it what the chosen one changed. New checkpoints are made here, and so are switches.
import { call, el, when, type FileChange, type Version } from './api.ts';
import { arrange } from './graph.ts';

export type Leaving = { note: string } | { discard: true } | Record<string, never>;
export type Actions = {
  /** Records the working set as a checkpoint. */
  record(note: string): Promise<void>;
  /** Replaces the working set with the files of a checkpoint. */
  change(to: string, leaving: Leaving): Promise<void>;
};

const WORKING = 'working';
const WIDTH = 210,
  HEIGHT = 62,
  ACROSS = 24,
  DOWN = 34,
  EDGE = 12;

export async function showCheckpoints(id: string, actions: Actions) {
  const diagram = el('div', { className: 'diagram-pane', tabIndex: -1 });
  const detail = el('section', { className: 'detail', tabIndex: 0 });
  detail.setAttribute('aria-label', 'Details');
  const close = el('button', { textContent: 'Close', onclick: () => dialog.close() });
  const dialog = el(
    'dialog',
    { className: 'checkpoints' },
    el('header', {}, el('h2', { textContent: 'Checkpoints' }), close),
    el('div', { className: 'split' }, diagram, detail),
  );
  dialog.setAttribute('aria-label', 'Checkpoints');
  dialog.onclose = () => dialog.remove();

  let checkpoints: Version[] = [];
  let current = '';
  let working: FileChange[] = [];
  let chosen = WORKING;

  const load = async () => {
    const [history, changes] = await Promise.all([
      call<{ current: string; checkpoints: Version[] }>('GET', `/items/${id}/history`),
      call<FileChange[]>('GET', `/items/${id}/changes/${WORKING}`),
    ]);
    ({ current, checkpoints } = history);
    working = changes;
  };
  const refresh = async () => {
    await load();
    choose(WORKING);
    diagram.querySelector('.working')!.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };

  const choose = (which: string) => {
    chosen = which;
    draw();
    void describe(which);
  };

  function draw() {
    const nodes = [...checkpoints, { id: WORKING, parents: [current] }];
    const spots = arrange(nodes, WORKING);
    const x = (which: string) => EDGE + spots.get(which)!.column * (WIDTH + ACROSS);
    const y = (which: string) => EDGE + spots.get(which)!.row * (HEIGHT + DOWN);
    const all = [...spots.values()];
    const width = 2 * EDGE + (Math.max(...all.map((s) => s.column)) + 1) * (WIDTH + ACROSS) - ACROSS;
    const height = 2 * EDGE + (Math.max(...all.map((s) => s.row)) + 1) * (HEIGHT + DOWN) - DOWN;

    const lines = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    lines.setAttribute('width', String(width));
    lines.setAttribute('height', String(height));
    lines.setAttribute('aria-hidden', 'true');
    for (const node of nodes)
      for (const parent of node.parents) {
        if (!spots.has(parent)) continue;
        const [x1, y1, x2, y2] = [x(parent) + WIDTH / 2, y(parent) + HEIGHT, x(node.id) + WIDTH / 2, y(node.id)];
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', `M${x1} ${y1}C${x1} ${y1 + DOWN} ${x2} ${y2 - DOWN} ${x2} ${y2}`);
        if (node.id === WORKING) path.setAttribute('class', 'loose');
        lines.append(path);
      }

    const box = (which: string, name: string, about: string) => {
      const button = el('button', { onclick: () => choose(which) }, el('strong', { textContent: name }), el('span', { textContent: about }));
      button.style.left = `${x(which)}px`;
      button.style.top = `${y(which)}px`;
      button.classList.toggle('working', which === WORKING);
      button.classList.toggle('current', which === current);
      button.setAttribute('aria-current', String(which === chosen));
      return button;
    };
    const had = diagram.contains(document.activeElement);
    const canvas = el(
      'div',
      { className: 'graph' },
      lines,
      ...checkpoints.map((c) => box(c.id, c.note.split('\n')[0]!, when(c.when))),
      box(WORKING, 'Working set', working.length ? count(working.length, 'file') + ' changed' : 'No changes yet'),
    );
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    const { scrollLeft, scrollTop } = diagram;
    diagram.replaceChildren(canvas);
    diagram.scrollTo(scrollLeft, scrollTop);
    if (had) diagram.querySelector<HTMLElement>('[aria-current=true]')!.focus();
  }

  async function describe(which: string) {
    if (which === WORKING) return showWorking();
    const checkpoint = checkpoints.find((c) => c.id === which)!;
    const [first, ...rest] = checkpoint.note.split('\n');
    const files = el('div', {}, el('p', { textContent: 'Loading' }));
    detail.replaceChildren(
      el('h3', { textContent: first! }),
      ...(rest.join('').trim() ? [el('p', { className: 'comment', textContent: rest.join('\n').trim() })] : []),
      el('p', { className: 'soft', textContent: `${checkpoint.author || 'You'}, ${when(checkpoint.when)}` }),
      ...(which === current ? [el('p', { textContent: 'Your working set is based on this checkpoint.' })] : [switching(checkpoint)]),
      files,
    );
    detail.scrollTop = 0;
    const parts = await call<FileChange[]>('GET', `/items/${id}/changes/${which}`).then(drawChanges, (e: Error) => [problem(e)]);
    files.replaceChildren(...(parts.length ? parts : [el('p', { className: 'soft', textContent: 'No files changed.' })]));
  }

  function showWorking() {
    const base = checkpoints.find((c) => c.id === current)!;
    const based = el('p', { className: 'soft', textContent: `Based on "${base.note.split('\n')[0]}", ${when(base.when)}` });
    detail.scrollTop = 0;
    if (!working.length) {
      detail.replaceChildren(el('h3', { textContent: 'Working set' }), based, el('p', { textContent: 'Nothing has changed since that checkpoint.' }));
      return;
    }
    const note = commentBox('What did you change, and why? (optional)');
    const make = el('button', { className: 'go', textContent: 'Make checkpoint' });
    const form = el('div', { className: 'commit' }, note, el('div', { className: 'actions' }, make));
    make.onclick = () => attempt(form, () => actions.record(note.value));
    note.onkeydown = (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) make.click();
    };
    const forks = checkpoints.some((c) => c.parents.includes(current));
    detail.replaceChildren(
      el('h3', { textContent: 'Working set' }),
      based,
      ...(forks ? [el('p', { textContent: 'Other checkpoints already follow that one, so a new one here starts a branch beside them.' })] : []),
      form,
      ...drawChanges(working),
    );
  }

  /** The button that switches, which first asks what to do with changes that are not in a checkpoint. */
  function switching(to: Version) {
    const box = el('div', { className: 'commit' });
    const go = (leaving: Leaving) => attempt(box, () => actions.change(to.id, leaving));
    const start = el('button', { textContent: 'Switch to this checkpoint' });
    start.onclick = () => {
      if (!working.length) return go({});
      const note = commentBox('What did you change? (optional)');
      const button = (textContent: string, className: string, onclick: () => void) => el('button', { textContent, className, onclick });
      box.replaceChildren(
        el('p', {
          textContent: `Your working set has changes in ${count(working.length, 'file')} that are not in a checkpoint. Keep them in one before you switch?`,
        }),
        note,
        el(
          'div',
          { className: 'actions' },
          button('Cancel', '', () => box.replaceChildren(start)),
          button('Discard them and switch', 'bad', () => void go({ discard: true })),
          button('Make checkpoint and switch', 'go', () => void go({ note: note.value })),
        ),
      );
      note.focus();
    };
    box.append(start);
    return box;
  }

  async function attempt(box: HTMLElement, job: () => Promise<void>) {
    const buttons = [...box.querySelectorAll('button')];
    for (const b of buttons) b.disabled = true;
    box.querySelector('[role=alert]')?.remove();
    try {
      await job();
      await refresh();
      diagram.querySelector<HTMLElement>('.working')!.focus();
    } catch (e) {
      for (const b of buttons) b.disabled = false;
      box.append(problem(e as Error));
    }
  }

  await load();
  document.body.append(dialog);
  dialog.showModal();
  choose(WORKING);
  diagram.querySelector('.working')!.scrollIntoView({ block: 'center', inline: 'nearest' });
  (detail.querySelector('textarea') ?? close).focus();
}

const count = (n: number, thing: string) => `${n} ${thing}${n === 1 ? '' : 's'}`;
const problem = (e: Error) => el('p', { className: 'bad', role: 'alert', textContent: e.message });
function commentBox(placeholder: string) {
  const box = el('textarea', { rows: 2, maxLength: 2000, placeholder });
  box.setAttribute('aria-label', 'Comment');
  return box;
}

function drawChanges(changes: FileChange[]): HTMLElement[] {
  return changes.map(({ name, status, pieces }) => {
    const box = el('section', { className: 'change' }, el('h4', {}, el('span', { className: status, textContent: status }), name));
    if (!pieces?.length) return box;
    const pre = el('pre');
    for (const { kind, text } of pieces) pre.append(kind === 'same' ? text : el(kind === 'added' ? 'ins' : 'del', { textContent: text }));
    box.append(pre);
    return box;
  });
}
