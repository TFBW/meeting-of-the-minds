// Turns bold or italic on for the selected text, or off if the text already has it.
import { commonmarkLanguage } from '@codemirror/lang-markdown';

export type Style = 'bold' | 'italic';
type Range = [from: number, to: number];
/** A command with its arguments, or a piece of Markdown such as a link. `parts` are the insides, where text can be selected. */
type Group = { from: number; to: number; parts: Range[]; style?: Style };
export type Edit = { from: number; to: number; insert: string; anchor: number; head: number };

const OPEN = { tex: { bold: '\\textbf{', italic: '\\emph{' }, md: { bold: '**', italic: '*' } };
const STYLES: Style[] = ['bold', 'italic'];
const COMMANDS: Record<string, Style> = { '\\textbf': 'bold', '\\emph': 'italic', '\\textit': 'italic' };
const within = (a: number, b: number, [from, to]: Range) => a >= from && b <= to;
const blank = (s: string) => !s.trim();

/* ---------- reading the markup ---------- */
const VERBATIM = /\\begin\{(verbatim|lstlisting|minted|comment)(\*?)\}[^]*?\\end\{\1\2\}|\\verb\*?([^\w\s*]).*?\3/y;
const TEX_MATH = /\$\$[^$]+\$\$|\$(?:\\[^]|[^$\\\n]|\n(?!\s*\n))+\$/y;
function readTex(text: string, at = 0, end = text.length): Group[] {
  const out: Group[] = [],
    stack: { group: Group; open: number }[] = [];
  let command: Group | null = null; // the command that a following { or [ belongs to
  const match = (re: RegExp) => ((re.lastIndex = at), re.exec(text)?.[0]);
  while (at < end) {
    const c = text[at];
    let m;
    if (c === '%') {
      at += match(/.*/y)!.length;
    } else if (c === '\\') {
      if ((m = match(VERBATIM))) {
        out.push({ from: at, to: at + m.length, parts: [] });
        command = null;
      } else if ((m = match(/\\[a-zA-Z]+/y))) {
        command = { from: at, to: at + m.length, parts: [], style: COMMANDS[m] };
        out.push(command);
      } else {
        m = text.slice(at, at + 2);
        command = null;
      }
      at += m.length;
    } else if (c === '$' && (m = match(TEX_MATH))) {
      const mark = m.startsWith('$$') ? 2 : 1,
        to = at + m.length;
      out.push({ from: at, to, parts: [[at + mark, to - mark]] }, ...readTex(text, at + mark, to - mark));
      command = null;
      at = to;
    } else if (c === '{') {
      if (!command) out.push((command = { from: at, to: at, parts: [] }));
      stack.push({ group: command, open: ++at });
      command = null;
    } else if (c === '}') {
      const top = stack.pop();
      at++;
      if (top) {
        top.group.parts.push([top.open, at - 1]);
        top.group.to = at;
      }
      command = top && !top.group.style ? top.group : null;
    } else if (c === '[' && command && !command.style && (m = match(/\[[^\]\n]*\]/y))) {
      at += m.length;
      command.to = at;
    } else {
      if (!/[ \t*]/.test(c) || command?.parts.length) command = null;
      at++;
    }
  }
  const unclosed = new Set(stack.map((s) => s.group));
  return out.filter((g) => !unclosed.has(g)).map((g) => (g.style && !g.parts.length ? { ...g, style: undefined } : g));
}

const MD_MATH = /(?<![\\$])(\$\$?)(?!\s)((?:\\[^]|[^$\\\n]|\n(?!\s*\n))+?)(?<!\s)\1(?![\d$])|(?<!\\)(\$\$)([^$]+)\$\$/g;
const MD_KINDS = /^(Emphasis|StrongEmphasis|Link|Image|InlineCode|Autolink|HTMLTag)$/;
function readMarkdown(text: string): Group[] {
  const out: Group[] = [];
  // Stars and underscores in a formula are not emphasis.
  const plain = text.replace(MD_MATH, (all, m1, _in, m2, _in2, at: number) => {
    const mark = (m1 ?? m2).length;
    out.push({ from: at, to: at + all.length, parts: [[at + mark, at + all.length - mark]] });
    return all.replace(/[*_]/g, 'x');
  });
  commonmarkLanguage.parser.parse(plain).iterate({
    enter: ({ name, from, to, node }) => {
      if (!MD_KINDS.test(name)) return;
      const marks = [];
      for (let n = node.firstChild; n; n = n.nextSibling) if (/Mark$/.test(n.name)) marks.push(n);
      const parts: Range[] = marks.length > 1 ? [[marks[0].to, marks[1].from]] : [];
      out.push({ from, to, parts, style: name === 'Emphasis' ? 'italic' : name === 'StrongEmphasis' ? 'bold' : undefined });
    },
  });
  return out;
}

/* ---------- what is selected ---------- */
const PREFIX = {
  md: /^(?:[ \t]*(?:>|[-*+]|\d+[.)]|#{1,6})(?=\s)[ \t]*)+/,
  tex: /^[ \t]*(?:\\item\b[ \t]*(?:\[[^\]\n]*\])?|\\(?:begin|end)\{[^}\n]*\}(?:\[[^\]\n]*\])?)[ \t]*/,
};
/** The selected text in pieces, because markup cannot run across paragraphs, list items or headings. */
function pieces(text: string, from: number, to: number, md: boolean): Range[] {
  const out: Range[] = [];
  let current: Range | null = null,
    start = text.lastIndexOf('\n', from - 1) + 1;
  while (start < to) {
    const stop = text.indexOf('\n', start),
      line = text.slice(start, stop < 0 ? text.length : stop),
      prefix = (md ? PREFIX.md : PREFIX.tex).exec(line)?.[0] ?? '';
    if (prefix || blank(line)) current = null;
    let a = Math.max(from, start + prefix.length),
      b = Math.min(to, start + line.length);
    while (a < b && blank(text[a])) a++;
    while (b > a && blank(text[b - 1])) b--;
    if (a < b) {
      if (current) current[1] = b;
      else out.push((current = [a, b]));
    }
    if (md && /^[ \t>]*#/.test(prefix)) current = null;
    start += line.length + 1;
  }
  return out;
}

/** Works out the change to make, or gives null if there is none that is clearly right.
    With nothing selected, `from` equals `to`, and 'insert' means that the cursor is not in such text. */
export function toggle(text: string, from: number, to: number, style: Style, md: boolean): Edit | null | 'insert' {
  const groups = md ? readMarkdown(text) : readTex(text),
    styled = groups.filter((g) => g.style),
    own = styled.filter((g) => g.style === style),
    solid = groups.filter((g) => !g.style);
  /** Notes which characters are in any of these ranges. */
  const paint = (ranges: Range[]) => {
    const on = new Uint8Array(text.length);
    for (const [a, b] of ranges) on.fill(1, a, b);
    return on;
  };
  const marksOf = (list: Group[]) =>
    paint(
      list.flatMap(({ from, to, parts: [[open, close]] }): Range[] => [
        [from, open],
        [close, to],
      ]),
    );
  const insideOf = (list: Group[]) => paint(list.map((g) => g.parts[0]));
  const marks = marksOf(styled),
    owned = insideOf(own);
  const onlyMarks = (a: number, b: number) => {
    for (let k = a; k < b; k++) if (!blank(text[k]) && !marks[k]) return false;
    return true;
  };

  const cursor = from === to ? from : -1;
  if (cursor >= 0) {
    const g = own.filter((g) => g.from < cursor && cursor < g.to).sort((a, b) => b.from - a.from)[0];
    if (!g) return 'insert';
    const [open, close] = g.parts[0];
    if (onlyMarks(open, close)) return { from: g.from, to: g.to, insert: '', anchor: g.from, head: g.from };
    // At the end of the text, the same key that started it moves on past it.
    if (cursor > open && onlyMarks(cursor, close)) return { from: g.to, to: g.to, insert: '', anchor: g.to, head: g.to };
    [from, to] = [open, close];
  }

  const chosen = pieces(text, from, to, md).filter((p) => !onlyMarks(...p));
  if (!chosen.length) return null;
  const has = ([a, b]: Range) => {
    let some = false;
    for (let k = a; k < b; k++) {
      if (blank(text[k]) || marks[k]) continue;
      if (!owned[k]) return false;
      some = true;
    }
    return some;
  };
  const on = !chosen.every(has);

  if (md && on && chosen.length === 1) {
    // Markdown ignores stars in some places, such as between a letter and a bracket. Take those off too.
    const [a, b] = chosen[0],
      mark = OPEN.md[style],
      n = mark.length;
    if (a >= n && text.slice(a - n, a) === mark && text.slice(b, b + n) === mark && !marks[a - 1] && !marks[b])
      return { from: a - n, to: b + n, insert: text.slice(a, b), anchor: a - n, head: b - n };
  }

  // Take in the whole of any link, formula or command that is only partly selected.
  const holding = ([a, b]: Range) => solid.filter((g) => g.parts.some((p) => within(a, b, p))).sort((x, y) => y.from - x.from)[0];
  for (const piece of chosen)
    for (let again = true; again;) {
      again = false;
      for (const g of solid) {
        const [a, b] = piece;
        if (a >= g.to || b <= g.from || (a <= g.from && b >= g.to) || g.parts.some((p) => within(a, b, p))) continue;
        piece[0] = Math.min(a, g.from);
        piece[1] = Math.max(b, g.to);
        again = true;
      }
      const holder = holding(piece);
      if (!on && holder && own.some((g) => within(holder.from, holder.to, g.parts[0]))) {
        // The style was set outside a link or command, so it can only be taken off all of that.
        const [open, close] = holder.parts.find((p) => within(...piece, p))!;
        if (!onlyMarks(open, piece[0]) || !onlyMarks(piece[1], close)) return null;
        piece[0] = holder.from;
        piece[1] = holder.to;
        again = true;
      }
    }

  // Rewrite the selected text and any bold or italic text that it touches.
  let start = Math.min(...chosen.map((p) => p[0])),
    end = Math.max(...chosen.map((p) => p[1]));
  const holders = chosen.map(holding).filter((h) => h !== undefined);
  const near = styled.filter((g) => !holders.some((h) => g.from <= h.from && g.to >= h.to));
  for (let again = true; again;) {
    again = false;
    for (const g of near)
      if (g.from <= end && g.to >= start && (g.from < start || g.to > end)) {
        start = Math.min(start, g.from);
        end = Math.max(end, g.to);
        again = true;
      }
  }
  const atoms = solid.filter((g) => g.from >= start && g.to <= end),
    inAtom = paint(atoms.map((g) => [g.from, g.to])),
    inChosen = paint(chosen);
  const inside = near.filter((g) => g.from >= start && g.to <= end),
    top = inside.filter((g) => !atoms.some((a) => g.from >= a.from && g.to <= a.to)),
    nested = inside.filter((g) => g.style === style && !top.includes(g));

  const topMarks = marksOf(top),
    nestedMarks = marksOf(nested),
    had = { bold: insideOf(top.filter((g) => g.style === 'bold')), italic: insideOf(top.filter((g) => g.style === 'italic')) };

  type Char = { at: number; space: boolean; bold: boolean; italic: boolean };
  const chars: Char[] = [];
  for (let k = start; k < end; k++) {
    if (topMarks[k] || (inChosen[k] && nestedMarks[k])) continue;
    const c: Char = { at: k, space: blank(text[k]) && !inAtom[k], bold: false, italic: false };
    for (const s of STYLES) c[s] = s === style && inChosen[k] ? on : !!had[s][k];
    chars.push(c);
  }
  // A space takes a style only if the text on both sides has it.
  for (let i = 0; i < chars.length; i++) {
    if (!chars[i].space) continue;
    let j = i;
    while (chars[j]?.space) j++;
    const gap = chars.slice(i, j),
      paragraph = /\n[ \t]*\n/.test(gap.map((c) => text[c.at]).join(''));
    for (const c of gap) for (const s of STYLES) c[s] = !paragraph && !!chars[i - 1]?.[s] && !!chars[j]?.[s];
    i = j - 1;
  }

  let insert = '';
  const active: Style[] = [],
    moved = new Map<number, number>();
  const opener = (s: Style, i: number) => {
    if (!md)
      for (let j = i; chars[j]?.[s]; j++) {
        const was = top.find((g) => g.style === s && within(chars[j].at, chars[j].at + 1, g.parts[0]));
        if (was) return text.slice(was.from, was.parts[0][0]);
      }
    return OPEN[md ? 'md' : 'tex'][s];
  };
  const lasts = (s: Style, i: number) => {
    while (chars[i]?.[s]) i++;
    return i;
  };
  for (let i = 0; i <= chars.length; i++) {
    const c = chars[i];
    while (active.some((s) => !c?.[s])) {
      const s = active.pop()!;
      insert += md ? OPEN.md[s] : '}';
    }
    if (!c) break;
    for (const s of STYLES.filter((s) => c[s] && !active.includes(s)).sort((x, y) => lasts(y, i) - lasts(x, i))) {
      insert += opener(s, i);
      active.push(s);
    }
    moved.set(c.at, start + insert.length);
    insert += text[c.at];
  }

  if (cursor >= 0) {
    let k = cursor;
    while (k < end && !moved.has(k)) k++;
    const at = moved.get(k) ?? start + insert.length;
    return { from: start, to: end, insert, anchor: at, head: at };
  }
  const kept = [...moved.keys()].filter((k) => inChosen[k]);
  return { from: start, to: end, insert, anchor: moved.get(kept[0])!, head: moved.get(kept.at(-1)!)! + 1 };
}
