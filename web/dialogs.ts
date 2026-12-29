// The checkpoints, and the questions asked when two people changed the same passage.
import { call, el, when, type Clash, type FileChange, type Passage, type Version } from './api.ts';

/** Shows the checkpoints of an item, after any changes that are not in one yet. Calls `restore` with the one the author wants back. */
export async function showHistory(id: string, unrecorded: boolean, restore: (version: Version) => Promise<void>) {
  const versions = await call<Version[]>('GET', `/items/${id}/history`);
  if (unrecorded) versions.unshift({ id: 'working', when: '', author: '', note: 'Since the last checkpoint', files: [] });
  const list = el('ol', { className: 'versions' });
  const detail = el('div', { className: 'detail', tabIndex: 0 });
  const dialog = el(
    'dialog',
    { className: 'wide' },
    el('header', {}, el('h2', { textContent: 'Checkpoints' }), el('button', { textContent: 'Close', onclick: () => dialog.close() })),
    el('div', { className: 'split' }, list, detail),
  );
  dialog.setAttribute('aria-label', 'Checkpoints');
  dialog.onclose = () => dialog.remove();
  let wanted = '';
  const show = async (version: Version, button: HTMLButtonElement) => {
    wanted = version.id;
    for (const b of list.querySelectorAll('button')) b.setAttribute('aria-current', String(b === button));
    detail.replaceChildren(el('p', { textContent: 'Loading' }));
    let parts: Node[];
    try {
      parts = (await call<FileChange[]>('GET', `/items/${id}/changes/${version.id}`)).map(drawChange);
    } catch (e) {
      parts = [el('p', { className: 'bad', textContent: (e as Error).message })];
    }
    if (wanted !== version.id) return;
    const back = el('button', { textContent: 'Go back to this checkpoint' });
    back.onclick = async () => {
      back.disabled = true;
      try {
        await restore(version);
        dialog.close();
      } catch (e) {
        back.disabled = false;
        detail.prepend(el('p', { className: 'bad', role: 'alert', textContent: (e as Error).message }));
      }
    };
    detail.replaceChildren(
      el(
        'div',
        { className: 'about' },
        el('p', {
          textContent: version.when ? `${version.author || 'You'}, ${when(version.when)}` : 'These changes are saved, but are not in a checkpoint yet.',
        }),
        ...(version !== versions[0] ? [back] : version.when ? [el('p', { textContent: 'Nothing has changed since this checkpoint.' })] : []),
      ),
      ...(parts.length ? parts : [el('p', { textContent: 'No files changed. Only the title or the list of papers did.' })]),
    );
    detail.scrollTop = 0;
  };
  versions.forEach((version, i) => {
    const button = el(
      'button',
      { onclick: () => void show(version, button) },
      el('strong', { textContent: version.note }),
      el('span', { textContent: version.when ? when(version.when) : 'Not in a checkpoint yet' }),
    );
    list.append(el('li', {}, button));
    if (!i) void show(version, button);
  });
  document.body.append(dialog);
  dialog.showModal();
}

const STATUS = { added: 'added', removed: 'removed', changed: 'changed' };
function drawChange(change: FileChange): HTMLElement {
  const box = el('section', {}, el('h3', { textContent: `${change.name} (${STATUS[change.status]})` }));
  if (!change.pieces) return box;
  const pre = el('pre');
  for (const { kind, text } of change.pieces) pre.append(kind === 'same' ? text : el(kind === 'added' ? 'ins' : 'del', { textContent: text }));
  box.append(pre);
  return box;
}

export type Answer = { name: string; text: string } | { name: string; theirs: true } | { name: string; mine: true };

/** Asks which words to keep. Gives null if the author decides later. */
export function settle(clashes: Clash[]): Promise<Answer[] | null> {
  const form = el('form', { method: 'dialog' });
  const picks: (() => Answer)[] = [];
  let group = 0;
  const choices = (options: [value: string, label: string, preview?: string][]) => {
    const name = `clash${group++}`;
    const box = el('fieldset');
    for (const [value, label, preview] of options)
      box.append(
        el(
          'label',
          {},
          el('input', { type: 'radio', name, value, required: true }),
          el('span', { textContent: label }),
          ...(preview === undefined ? [] : [el('pre', { textContent: preview.trim() || '(removed)' })]),
        ),
      );
    return { box, value: () => (box.querySelector('input:checked') as HTMLInputElement).value };
  };
  for (const clash of clashes) {
    form.append(el('h3', { textContent: clash.name }));
    if (!clash.passages) {
      const says = (side?: string) => (side === 'removed' ? 'removes the file' : 'keeps the file, with its changes');
      const pick = choices([
        ['mine', `Yours, which ${says(clash.mine)}`],
        ['theirs', `The saved version, which ${says(clash.theirs)}`],
      ]);
      form.append(pick.box);
      picks.push(() => (pick.value() === 'mine' ? { name: clash.name, mine: true } : { name: clash.name, theirs: true }));
      continue;
    }
    const parts = clash.passages.map((passage: Passage) => {
      if (typeof passage === 'string') return () => passage;
      const pick = choices([
        ['mine', 'Yours', passage.mine],
        ['theirs', 'The saved version', passage.theirs],
        ['both', 'Keep both, yours first'],
      ]);
      form.append(pick.box);
      return () => ({ mine: passage.mine, theirs: passage.theirs, both: passage.mine.replace(/([^\n])$/, '$1\n') + '\n' + passage.theirs })[pick.value()]!;
    });
    picks.push(() => ({ name: clash.name, text: parts.map((part) => part()).join('') }));
  }
  const later = el('button', { type: 'button', textContent: 'Decide later' });
  form.append(el('div', { className: 'actions' }, later, el('button', { className: 'go', textContent: 'Save with these choices' })));
  const dialog = el(
    'dialog',
    { className: 'wide clashes' },
    el('header', {}, el('h2', { textContent: 'The same passage was changed twice' })),
    el('p', { textContent: 'It was also changed in another browser. Everything else fits together. Choose what to keep here.' }),
    form,
  );
  document.body.append(dialog);
  dialog.showModal();
  return new Promise((ok) => {
    let answer: Answer[] | null = null;
    later.onclick = () => dialog.close();
    form.onsubmit = () => void (answer = picks.map((pick) => pick()));
    dialog.onclose = () => (dialog.remove(), ok(answer));
  });
}
