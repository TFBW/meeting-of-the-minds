import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toggle, type Style } from '../web/emphasis.ts';

/** Applies the action to text in which « and » mark the selection, or | marks the cursor. */
function press(marked: string, style: Style, md: boolean): string {
  const cursor = marked.indexOf('|'),
    text = marked.replace(/[«»|]/g, ''),
    from = cursor < 0 ? marked.indexOf('«') : cursor,
    to = cursor < 0 ? marked.indexOf('»') - 1 : cursor;
  const e = toggle(text, from, to, style, md);
  if (e === null || e === 'insert') return String(e);
  const out = text.slice(0, e.from) + e.insert + text.slice(e.to);
  return e.anchor === e.head
    ? out.slice(0, e.head) + '|' + out.slice(e.head)
    : out.slice(0, e.anchor) + '«' + out.slice(e.anchor, e.head) + '»' + out.slice(e.head);
}
const cases = (md: boolean, list: [Style, string, string][]) => {
  for (const [style, before, after] of list) assert.equal(press(before, style, md), after, `${style}: ${before}`);
};
/** Pressing twice gives back the text. */
const twice = (md: boolean, style: Style, marked: string) => assert.equal(press(press(marked, style, md), style, md), marked);

test('LaTeX: on and off', () => {
  cases(false, [
    ['bold', 'a «b c» d', 'a \\textbf{«b c»} d'],
    ['bold', 'a \\textbf{«b c»} d', 'a «b c» d'],
    ['bold', 'a «\\textbf{b c}» d', 'a «b c» d'],
    ['bold', 'a« \\textbf{b c} »d', 'a «b c» d'],
    ['bold', 'a \\text«bf{b c»} d', 'a «b c» d'],
    ['italic', 'a \\emph{«b»} \\textit{c}', 'a «b» \\textit{c}'],
    ['italic', 'a \\textit{«b»}', 'a «b»'],
    ['italic', '\\textbf{«b»}', '\\textbf{\\emph{«b»}}'],
    ['bold', '\\textbf{\\emph{«b»}}', '\\emph{«b»}'],
    ['italic', '\\textbf{\\emph{«b»}}', '\\textbf{«b»}'],
  ]);
});

test('LaTeX: part of the text, or more than it', () => {
  cases(false, [
    ['bold', '\\textbf{a «b» c}', '\\textbf{a} «b» \\textbf{c}'],
    ['bold', '\\textbf{«a» b}', '«a» \\textbf{b}'],
    ['italic', '\\textit{a «b» c}', '\\textit{a} «b» \\textit{c}'],
    ['italic', '\\textbf{\\emph{«a» b}}', '\\textbf{«a» \\emph{b}}'],
    ['bold', '«a \\textbf{b} c»', '\\textbf{«a b c»}'],
    ['bold', '\\textbf{a «b} c»', '\\textbf{a «b c»}'],
    ['bold', '«\\textbf{a} \\textbf{b}»', '«a b»'],
    ['bold', '\\textbf{a \\href{u}{«b»} c}', '\\textbf{a} «\\href{u}{b}» \\textbf{c}'],
    ['bold', '\\textbf{a \\footnote{«b» d} c}', 'null'],
    ['bold', '\\footnote{\\textbf{«b»} d}', '\\footnote{«b» d}'],
  ]);
});

test('LaTeX: braces, comments and code are read correctly', () => {
  cases(false, [
    ['bold', '\\textbf{«a \\} {b} c»}', '«a \\} {b} c»'],
    ['bold', '% \\textbf{\n«a» }', '% \\textbf{\n\\textbf{«a»} }'],
    ['bold', '\\verb|\\textbf{| «a» }'.replaceAll('|', '+'), '\\verb+\\textbf{+ \\textbf{«a»} }'],
    ['bold', '\\textbf{«$x_{1}$ cells»}', '«$x_{1}$ cells»'],
    ['bold', '\\textbf{a «b» c', '\\textbf{a \\textbf{«b»} c'],
  ]);
});

test('Markdown: on and off', () => {
  cases(true, [
    ['bold', 'a «b c» d', 'a **«b c»** d'],
    ['bold', 'a **«b c»** d', 'a «b c» d'],
    ['bold', 'a «**b c**» d', 'a «b c» d'],
    ['bold', 'a __«b»__', 'a «b»'],
    ['italic', 'a _«b»_', 'a «b»'],
    ['italic', '**«b»**', '***«b»***'],
    ['italic', '***«b»***', '**«b»**'],
    ['bold', '***«b»***', '*«b»*'],
    ['bold', '**a «b» c**', '**a** «b» **c**'],
    ['italic', '***«a» b***', '**«a» *b***'],
    ['bold', '«a **b** c»', '**«a b c»**'],
    ['bold', '**a**«b»', '**a«b»**'],
    ['bold', '**a [«b»](u) c**', '**a** «[b](u)» **c**'],
    ['italic', '$a*b$ «c» $d*e$', '$a*b$ *«c»* $d*e$'],
  ]);
});

test('Markdown: stars that it does not read as bold still come off', () => twice(true, 'bold', 'f«(x)»y'));

test('a selection of several paragraphs or list items', () => {
  cases(false, [['bold', '«a\n\nb»', '\\textbf{«a}\n\n\\textbf{b»}']]);
  cases(true, [
    ['bold', '«- a\n- b»', '- **«a**\n- **b»**'],
    ['italic', '«# A\n\nb\nc»', '# *«A*\n\n*b\nc»*'],
  ]);
  twice(false, 'bold', '\\item «a\n  \\item b»');
  twice(true, 'italic', '1. «a\n2. b\n\nc»');
});

test('with only a cursor', () => {
  for (const md of [true, false]) cases(md, [['bold', 'a | b', 'insert']]);
  cases(false, [
    ['bold', 'a \\textbf{b|c} d', 'a b|c d'],
    ['bold', 'a \\textbf{bc|} d', 'a \\textbf{bc}| d'],
    ['bold', 'a \\textbf{|} d', 'a | d'],
    ['italic', 'a \\textbf{b|c} d', 'insert'],
  ]);
  cases(true, [
    ['bold', 'a **b|c** d', 'a b|c d'],
    ['italic', 'a *bc|* d', 'a *bc*| d'],
  ]);
});

test('pressing twice changes nothing, for every selection of whole words', () => {
  for (const md of [true, false])
    for (const style of ['bold', 'italic'] as const)
      for (const other of ['bold', 'italic'] as const) {
        const words = ['one', 'two', 'three', 'four'];
        for (let i = 0; i < 4; i++)
          for (let j = i; j < 4; j++) {
            const w = [...words];
            w[i] = '«' + w[i];
            w[j] += '»';
            const first = press(w.join(' '), other, md);
            if (style !== other) twice(md, style, first);
            else assert.equal(press(first, style, md), w.join(' '));
          }
      }
});
