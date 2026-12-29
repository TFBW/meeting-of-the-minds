// The questions asked when two people changed the same passage.
import { el, type Clash, type Passage } from './api.ts';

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
