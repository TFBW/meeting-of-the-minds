// Turns LaTeX or Markdown into numbered HTML blocks.
// Both formats become the same tree (MyST), so numbering, citations and drawing are shared.
import { TexParser, DEFAULT_HANDLERS, mystParse, VFile, katex, yaml } from './lib.js';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const base = (s) => s.split('/').pop();

/* ---------- small LaTeX text helpers ---------- */

// Text inside the brace that opens at s[i]; returns [inside, indexAfter].
function braces(s, i, open = '{', close = '}') {
  if (s[i] !== open) return null;
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    if (s[j] === '\\') {
      j++;
      continue;
    }
    if (s[j] === open) depth++;
    else if (s[j] === close && --depth === 0) return [s.slice(i + 1, j), j + 1];
  }
  return null;
}
const skipSpace = (s, i) => {
  while (i < s.length && /\s/.test(s[i])) i++;
  return i;
};

const MARKS = {
  '"': '\u0308',
  "'": '\u0301',
  '`': '\u0300',
  '^': '\u0302',
  '~': '\u0303',
  '=': '\u0304',
  '.': '\u0307',
  u: '\u0306',
  v: '\u030c',
  H: '\u030b',
  c: '\u0327',
  k: '\u0328',
  r: '\u030a',
  d: '\u0323',
  b: '\u0331',
};
function accents(s) {
  const put = (all, m, x) => (x.replace(/^\\([ij])$/, '$1') + MARKS[m]).normalize('NFC');
  return s
    .replace(/\\(["'`^~=.])\s*\{(\\?[a-zA-Z])\}/g, put)
    .replace(/\\(["'`^~=.])(\\[ij](?![a-zA-Z])|[a-zA-Z])/g, put)
    .replace(/\\([uvHckrdb])\s*\{(\\?[a-zA-Z])\}/g, put);
}

// Commands that only affect layout: removed together with this many arguments.
const DROP = {
  setlength: 2,
  addtolength: 2,
  setcounter: 2,
  addtocounter: 2,
  vspace: 1,
  hspace: 1,
  vskip: 0,
  pagestyle: 1,
  thispagestyle: 1,
  pagenumbering: 1,
  bibliographystyle: 1,
  bibliography: 1,
  addbibresource: 1,
  nocite: 1,
  title: 1,
  author: 1,
  date: 1,
  affiliation: 1,
  affil: 1,
  address: 1,
  email: 1,
  orcid: 1,
  institute: 1,
  institution: 1,
  keywords: 1,
  subjclass: 1,
  copyrightyear: 1,
  copyrightclause: 1,
  conference: 1,
  titlerunning: 1,
  authorrunning: 1,
  cormark: 0,
  cortext: 1,
  corref: 1,
  ead: 1,
  newcommand: 2,
  renewcommand: 2,
  providecommand: 2,
  newtheorem: 2,
  theoremstyle: 1,
  DeclareMathOperator: 2,
  definecolor: 3,
  lstset: 1,
  hypersetup: 1,
  graphicspath: 1,
  captionsetup: 1,
  enlargethispage: 1,
  linespread: 1,
  fontsize: 2,
  selectlanguage: 1,
  addcontentsline: 3,
  markboth: 2,
  markright: 1,
  numberwithin: 2,
  allowdisplaybreaks: 0,
  arrayrulecolor: 1,
  makeatletter: 0,
  makeatother: 0,
  begingroup: 0,
  endgroup: 0,
  makelabel: 1,
};
function dropCommands(s) {
  const re = /\\([a-zA-Z]+)\*?/g;
  let out = '',
    at = 0,
    m;
  while ((m = re.exec(s))) {
    if (!Object.hasOwn(DROP, m[1])) continue;
    let j = re.lastIndex,
      ok = true;
    for (let k = 0; k < DROP[m[1]];) {
      const q = skipSpace(s, j);
      if (s[q] === '[') {
        const b = braces(s, q, '[', ']');
        if (!b) {
          ok = false;
          break;
        }
        j = b[1];
        continue;
      }
      if (s[q] === '\\' && k === 0) {
        const c = /^\\[a-zA-Z]+/.exec(s.slice(q));
        if (c) {
          j = q + c[0].length;
          k++;
          continue;
        }
      }
      const b = braces(s, q);
      if (!b) {
        ok = false;
        break;
      }
      j = b[1];
      k++;
    }
    if (!ok) continue;
    out += s.slice(at, m.index);
    at = re.lastIndex = j;
  }
  return out + s.slice(at);
}

const ALIAS = [
  [/\\(Cref|autocref)(?![a-zA-Z])/g, '\\cref'],
  [/\\footref(?![a-zA-Z])/g, '\\ref'],
  [/\\(textcite|Textcite)(?![a-zA-Z])/g, '\\citet'],
  [/\\(parencite|autocite|footcite|Parencite|Autocite|supercite)(?![a-zA-Z])/g, '\\citep'],
  [/\\citealt(?![a-zA-Z])/g, '\\citealp'],
  [/\\cite\*/g, '\\cite'],
  [/\\num\s*\{([^{}]*)\}/g, '$1'],
  [/\\enquote\s*\{([^{}]*)\}/g, '“$1”'],
  [/\\texorpdfstring\s*\{((?:[^{}]|\{[^{}]*\})*)\}\s*\{(?:[^{}]|\{[^{}]*\})*\}/g, '$1'],
];

// \subfloat[caption]{content} becomes a subfigure, which the reader understands.
function subfloats(s) {
  const re = /\\(?:subfloat|subfigure)\s*(?=[\[{])/g;
  let out = '',
    at = 0,
    m;
  while ((m = re.exec(s))) {
    let j = re.lastIndex,
      c = '';
    const o = braces(s, j, '[', ']');
    if (o) {
      c = o[0];
      j = skipSpace(s, o[1]);
    }
    const b = braces(s, j);
    if (!b) continue;
    out += s.slice(at, m.index) + `\\begin{subfigure}${b[0]}\\caption{${c}}\\end{subfigure}`;
    at = re.lastIndex = b[1];
  }
  return out + s.slice(at);
}

// Definitions the author made: \newcommand, \def, \newtheorem.
function definitions(src) {
  const macros = {},
    theorems = {};
  let m;
  let re =
    /\\(?:(?:re)?newcommand|providecommand|DeclareRobustCommand|DeclareMathOperator)\*?\s*(?:\{\s*\\([a-zA-Z]+)\s*\}|\\([a-zA-Z]+))\s*(?:\[(\d)\])?\s*(?:\[([^\]]*)\])?\s*/g;
  while ((m = re.exec(src))) {
    const b = braces(src, re.lastIndex);
    if (!b) continue;
    const op = /^\\DeclareMath/.test(m[0]);
    macros[m[1] || m[2]] = { n: +(m[3] || 0), opt: m[4], body: op ? `\\operatorname${/Operator\*/.test(m[0]) ? '*' : ''}{${b[0]}}` : b[0] };
  }
  re = /\\def\s*\\([a-zA-Z]+)\s*((?:#\d)*)\s*(?=\{)/g;
  while ((m = re.exec(src))) {
    const b = braces(src, re.lastIndex);
    if (b) macros[m[1]] = { n: m[2].length / 2, body: b[0] };
  }
  re = /\\(?:newtheorem|spnewtheorem)(\*?)\s*\{([^}]*)\}\s*(?:\[([^\]]*)\])?\s*\{([^}]*)\}\s*(?:\[([^\]]*)\])?/g;
  while ((m = re.exec(src))) theorems[m[2]] = { star: !!m[1], shared: m[3], title: m[4], within: m[5] };
  for (const [n, d] of Object.entries(macros)) if (d.body.includes('@') || new RegExp('\\\\' + n + '(?![a-zA-Z])').test(d.body)) delete macros[n];
  return { macros, theorems };
}
function expand(s, macros) {
  const names = Object.keys(macros).filter((n) => !Object.hasOwn(DROP, n));
  if (!names.length) return s;
  const re = new RegExp('\\\\(' + names.sort((a, b) => b.length - a.length).join('|') + ')(?![a-zA-Z@])', 'g');
  for (let pass = 0; pass < 5; pass++) {
    let out = '',
      at = 0,
      m,
      changed = false;
    re.lastIndex = 0;
    while ((m = re.exec(s))) {
      const d = macros[m[1]],
        args = [];
      let j = re.lastIndex,
        ok = true;
      for (let k = 0; k < d.n; k++) {
        const q = skipSpace(s, j);
        if (k === 0 && d.opt !== undefined) {
          const b = braces(s, q, '[', ']');
          args.push(b ? b[0] : d.opt);
          if (b) j = b[1];
          continue;
        }
        const b = braces(s, q);
        if (b) {
          args.push(b[0]);
          j = b[1];
        } else if (s[q] === '\\') {
          const c = /^\\([a-zA-Z]+|.)/.exec(s.slice(q));
          args.push(c[0]);
          j = q + c[0].length;
        } else if (s[q]) {
          args.push(s[q]);
          j = q + 1;
        } else {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      const body = d.body.replace(/#(\d)/g, (_, x) => args[x - 1] ?? '');
      out += s.slice(at, m.index) + body + (/\\[a-zA-Z]+$/.test(body) && /[a-zA-Z]/.test(s[j] || '') ? ' ' : '');
      at = re.lastIndex = j;
      changed = true;
    }
    s = out + s.slice(at);
    if (!changed || s.length > 3e5) break;
  }
  return s;
}

/* ---------- LaTeX to tree ---------- */

const FILL = '\u0001'; // stands in for a comment so that positions stay true
function maskComments(s) {
  const re =
    /\\begin\{(verbatim|lstlisting|Verbatim|minted)\*?\}[\s\S]*?(?:\\end\{\1\*?\}|$)|\\verb\*?([^a-zA-Z\s*]).*?\2|\\[\s\S]|%[^\n]*(?:\n[ \t]*(?=\S))?/g;
  return s.replace(re, (x) => (x[0] === '%' ? FILL.repeat(x.length) : x));
}
const unfill = (s) => s.replace(/(\\[a-zA-Z]+)\u0001+/g, '$1 ').replaceAll(FILL, '');

const THROUGH =
  /^(center|flushleft|flushright|document|small|footnotesize|sloppypar|acknowledgments|acknowledgements|appendices|frontmatter|spacing|doublespace)$/;
const FLOAT = /^(figure|table|algorithm|wrapfigure|sidewaystable|thebibliography|abstract)/;
function splitLatex(body, offset) {
  const out = [];
  let depth = 0,
    cur = '',
    start = -1,
    at = 0,
    m;
  const add = (t, pos) => {
    if (start < 0 && t.replaceAll(FILL, '').trim()) start = pos + t.search(/[^\s\u0001]/);
    cur += t;
  };
  const push = () => {
    const t = unfill(cur).trim();
    if (t) out.push({ src: t, start: offset + start, end: offset + start + cur.trimEnd().length - (cur.length - cur.trimStart().length) });
    cur = '';
    start = -1;
  };
  const re = /\\(begin|end)\s*\{([^}]*)\}|\n[ \t\u0001]*\n\s*|(?=\\(?:chapter|(?:sub)*section|paragraph|appendix|maketitle|input|include)(?![a-zA-Z]))/g;
  while ((m = re.exec(body))) {
    add(body.slice(at, m.index), at);
    at = re.lastIndex;
    if (m[1] && THROUGH.test(m[2])) {
      if (depth === 0) push();
    } else if (m[1] === 'begin') {
      if (depth === 0 && FLOAT.test(m[2])) push();
      depth++;
      add(m[0], m.index);
    } else if (m[1] === 'end') {
      depth = Math.max(0, depth - 1);
      add(m[0], m.index);
      if (depth === 0 && FLOAT.test(m[2])) push();
    } else {
      if (depth === 0) push();
      else cur += m[0];
      if (m[0] === '') re.lastIndex++;
    }
  }
  add(body.slice(at), at);
  push();
  return out;
}

const noop = () => {},
  say = (t) => (n, s) => {
    s.openParagraph();
    s.text(t, false);
  };
const rawOf = (n, s) => s.tex.slice(n.position.start.offset, n.position.end.offset);
const argText = (n, s) => {
  const c = n.args?.find((a) => a.openMark === '{')?.content;
  return c?.length ? s.tex.slice(c[0].position.start.offset, c.at(-1).position.end.offset) : '';
};
const SILENT =
  `vfill hfill smallskip medskip bigskip noindent indent centering raggedright raggedleft clearpage cleardoublepage newpage pagebreak nopagebreak nolinebreak linebreak onecolumn twocolumn sloppy allowbreak
  phantomsection protect relax normalsize small footnotesize scriptsize tiny large Large LARGE huge Huge itshape bfseries upshape mdseries scshape ttfamily rmfamily sffamily em it bf tt rm sc sf normalfont par maketitle
  FloatBarrier leavevmode ignorespaces unskip parskip parindent tableofcontents listoffigures listoftables linewidth textwidth doublespacing singlespacing onehalfspacing frenchspacing null strut appendix qedhere qed selectfont
  baselineskip printbibliography textup textmd textnormal mbox hbox balance frontmatter mainmatter backmatter flushbottom raggedbottom xspace arraybackslash hphantom setlength addlinespace boldmath hrule noalign`.split(
    /\s+/,
  );
function handlers(theorems) {
  const h = { ...DEFAULT_HANDLERS };
  for (const n of SILENT) h['macro_' + n] ??= noop;
  h.macro_centering = noop;
  h.macro_cite = DEFAULT_HANDLERS.macro_citep;
  Object.assign(h, {
    macro_quad: say('\u2003'),
    macro_qquad: say('\u2003\u2003'),
    macro_enspace: say('\u2002'),
    macro_thinspace: say('\u2009'),
    macro_slash: say('/'),
    macro_LaTeX: say('LaTeX'),
    macro_TeX: say('TeX'),
    macro_checkmark: say('✓'),
    macro_textquotesingle: say("'"),
    macro_textcopyright: say('©'),
    macro_ding: say('✓'),
    'macro_-': noop,
    macro_percent: say('%'),
    macro_textbullet: say('•'),
    macro_textperiodcentered: say('·'),
    macro_textregistered: say('®'),
  });
  h.macro_underline = (n, s) => {
    const a = n.args?.find((x) => x.openMark === '{');
    if (a) s.renderInline(a.content, 'underline');
  };
  h.macro_chapter = (n, s) => {
    s.closeParagraph();
    s.openNode('heading', { depth: 1, ...(n.args?.[0]?.content?.[0]?.content === '*' ? { enumerated: false } : {}) });
    const a = n.args?.filter((x) => x.openMark === '{').pop();
    if (a) s.renderChildren(a);
    s.closeNode();
  };
  h.macro_eqref = (n, s) => {
    s.openParagraph();
    s.pushNode({ type: 'crossReference', style: 'eq', label: argText(n, s), children: [] });
  };
  h.inlinemath = (n, s) => {
    s.openParagraph();
    s.pushNode({
      type: 'inlineMath',
      value: rawOf(n, s)
        .replace(/^(\$|\\\()/, '')
        .replace(/(\$|\\\))$/, ''),
    });
  };
  const math = (n, s) => {
    s.closeParagraph();
    s.pushNode({
      type: 'math',
      value: rawOf(n, s)
        .trim()
        .replace(/^(\$\$|\\\[)|(\$\$|\\\])$/g, '')
        .trim(),
    });
  };
  for (const e of ['equation', 'align', 'gather', 'multline', 'eqnarray', 'alignat', 'flalign', 'displaymath', 'IEEEeqnarray'])
    h['env_' + e] = h[`env_${e}*`] = math;
  h.displaymath = h.mathenv = math;
  const theorem = (kind) => (n, s) => {
    let name,
      content = n.content ?? [];
    const given = n.args?.find((a) => a.openMark === '[' && a.content?.length);
    if (given) name = s.tex.slice(given.content[0].position.start.offset, given.content.at(-1).position.end.offset);
    else {
      const i = content.findIndex((c) => c.type !== 'whitespace' && c.type !== 'comment');
      if (content[i]?.content === '[') {
        const j = content.findIndex((c, k) => k > i && c.content === ']');
        if (j > 0) {
          name = s.tex.slice(content[i].position.end.offset, content[j].position.start.offset);
          content = content.slice(j + 1);
        }
      }
    }
    s.closeParagraph();
    s.openNode('proof', { kind, name });
    s.renderChildren({ ...n, content });
    s.closeParagraph();
    s.closeNode();
  };
  for (const e of [...Object.keys(theorems), 'proof', 'theorem', 'lemma', 'proposition', 'corollary', 'definition', 'remark', 'example', 'conjecture', 'claim'])
    h['env_' + e] = theorem(e);
  for (const e of ['minipage', 'subequations'])
    h['env_' + e] = (n, s) => {
      s.closeParagraph();
      s.renderChildren(n);
      s.closeParagraph();
    };
  return h;
}
const readable = (k) =>
  k === 'env_tikzpicture' ? 'a TikZ diagram' : k.startsWith('env_') ? `\\begin{${k.slice(4)}}` : k.startsWith('macro_') ? '\\' + k.slice(6) : k;

function parseTex(src, ctx) {
  let s = src;
  if (!/^\\begin\{(verbatim|lstlisting|minted)/.test(s)) {
    s = subfloats(expand(accents(dropCommands(s)), ctx.macros));
    for (const [a, b] of ALIAS) s = s.replace(a, b);
  }
  if (!s.trim()) return { nodes: [] };
  const p = new TexParser(s, new VFile(), { handlers: ctx.handlers });
  return { nodes: p.ast.children, unknown: [...new Set(p.unhandled)].map(readable) };
}

function frontLatex(all, ctx) {
  const get = (c, src = all) => {
    const m = new RegExp('\\\\' + c + '\\*?\\s*(?:\\[[^\\]]*\\]\\s*)*(?=\\{)').exec(src);
    return m && braces(src, m.index + m[0].length)?.[0];
  };
  const many = (c) => {
    const out = [],
      re = new RegExp('\\\\' + c + '\\*?\\s*(?:\\[[^\\]]*\\]\\s*)*(?=\\{)', 'g');
    let m;
    while ((m = re.exec(all))) {
      const b = braces(all, re.lastIndex);
      if (b) out.push(b[0]);
    }
    return out;
  };
  const tidy = (s) => s && s.replace(/\\(thanks|footnote|orcidlink|inst|textsuperscript|email|fnm|corref)\s*(?:\[[^\]]*\])?\{(?:[^{}]|\{[^{}]*\})*\}/g, '');
  const author = many('author')
    .map(tidy)
    .flatMap((a) => a.split(/\\and(?![a-zA-Z])|\\AND/))
    .map((a) => a.split(/\\\\/)[0].trim())
    .filter(Boolean);
  const parse = (s) => {
    try {
      const r = parseTex(s, ctx);
      return r.nodes;
    } catch {
      return [{ type: 'text', value: s }];
    }
  };
  const title = tidy(get('title')),
    date = get('date');
  return { title: title && parse(title.replace(/\\\\/g, ' ')), authors: author.map(parse), date: date && !/\\today/.test(date) ? parse(date) : null };
}

const cache = new Map(); // block source -> tree, so an edit re-reads one block only
function cached(key, make) {
  let v = cache.get(key);
  if (!v) {
    try {
      v = make();
    } catch (e) {
      v = { nodes: [], unknown: ['this passage'], crash: String(e?.message || e) };
    }
    cache.set(key, v);
    if (cache.size > 6000) cache.delete(cache.keys().next().value);
  }
  return v;
}

function readLatex(text, files) {
  const masked = maskComments(text),
    i = masked.indexOf('\\begin{document}');
  const from = i < 0 ? 0 : i + 16;
  let to = masked.lastIndexOf('\\end{document}');
  if (to < from) to = masked.length;
  const clean = unfill(masked);
  // Shortcuts may also live in the author's own style files or in files read before the text begins.
  const own = [
    ...clean
      .slice(0, i < 0 ? 0 : clean.indexOf('\\begin{document}'))
      .matchAll(/\\(?:usepackage|RequirePackage|input|include)\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g),
  ]
    .flatMap((m) => m[1].split(','))
    .map((n) => findFile(files, n, ['.sty', '.tex'])?.text ?? '')
    .map((t) => unfill(maskComments(t)))
    .join('\n');
  const { macros, theorems } = definitions(own + '\n' + clean);
  const key = JSON.stringify([macros, theorems]);
  if (readLatex.key !== key) {
    readLatex.key = key;
    readLatex.ctx = { macros, theorems, handlers: handlers(theorems) };
  }
  const ctx = readLatex.ctx,
    blocks = [];
  const add = (body, offset, depth, spot) => {
    for (const b of splitLatex(body, offset)) {
      const inc = /^\\(?:input|include)\s*\{([^}]*)\}\s*/.exec(b.src);
      if (inc && depth < 6) {
        const f = findFile(files, inc[1], ['.tex']);
        if (f?.text !== undefined) add(maskComments(f.text), 0, depth + 1, spot ?? b);
        else blocks.push({ ...(spot ?? b), nodes: [], unknown: [`the file ${inc[1]}, which has not been added`] });
        const rest = b.src.slice(inc[0].length);
        if (rest.trim()) blocks.push({ ...(spot ?? b), src: rest, ...cached(key + rest, () => parseTex(rest, ctx)) });
        continue;
      }
      const where = spot ? { start: spot.start, end: spot.end } : {};
      if (/^\\appendix(?![a-zA-Z])/.test(b.src)) blocks.push({ ...b, ...where, nodes: [{ type: 'appendix' }] });
      if (/^\\begin\{thebibliography\}/.test(b.src)) {
        blocks.push({ ...b, ...where, ...cached(key + b.src, () => typedReferences(b.src, ctx)) });
        continue;
      }
      blocks.push({ ...b, ...where, ...cached(key + b.src, () => parseTex(b.src, ctx)) });
    }
  };
  add(masked.slice(from, to), from, 0);
  return { front: frontLatex(clean, ctx), blocks, theorems };
}
function typedReferences(src, ctx) {
  const items = [],
    parts = src
      .replace(/\\begin\{thebibliography\}\s*\{[^}]*\}|\\end\{thebibliography\}/g, '')
      .split(/\\bibitem(?![a-zA-Z])/)
      .slice(1);
  for (const p of parts) {
    const m = /^\s*(?:\[((?:[^\[\]]|\{[^}]*\})*)\])?\s*\{([^}]*)\}/.exec(p);
    if (m) items.push({ key: m[2].trim(), nodes: parseTex(p.slice(m[0].length).replace(/\\newblock/g, ' '), ctx).nodes });
  }
  return { nodes: [{ type: 'typedReferences', items }] };
}

/* ---------- Markdown to tree ---------- */

function readMarkdown(text) {
  let front = {},
    body = text,
    lines0 = 0;
  const fm = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (fm) {
    try {
      front = yaml.load(fm[1], { schema: yaml.JSON_SCHEMA }) || {};
    } catch {
      front = {};
    }
    body = text.slice(fm[0].length);
    lines0 = fm[0].length;
  }
  const starts = [0];
  for (let i = 0; i < body.length; i++) if (body[i] === '\n') starts.push(i + 1);
  let tree;
  try {
    tree = mystParse(body);
  } catch (e) {
    return { front: {}, theorems: {}, blocks: [{ src: body, start: 0, end: text.length, nodes: [], unknown: ['this text yet'] }] };
  }
  const blocks = [],
    notes = [];
  let pending = null;
  for (const n of tree.children) {
    if (n.type === 'comment' || n.type === 'blockBreak') continue;
    if (n.type === 'mystTarget') {
      pending = n.label;
      continue;
    }
    if (pending) {
      n.label ??= pending;
      pending = null;
    }
    const a = lines0 + (starts[(n.position?.start.line ?? 1) - 1] ?? 0),
      b = lines0 + (starts[n.position?.end.line ?? 1] ?? body.length);
    if (n.type === 'footnoteDefinition') {
      notes.push(n);
      continue;
    }
    const unknown = [],
      nodes = [tidyMyst(n, unknown)];
    blocks.push({ src: text.slice(a, b).trim(), start: a, end: Math.max(a, b - 1), nodes, unknown });
  }
  if (notes.length) blocks.push({ src: '', start: text.length, end: text.length, nodes: notes });
  const list = (x) => (x == null ? [] : Array.isArray(x) ? x : String(x).split(/,| and /));
  let title = front.title;
  const h1 = blocks.filter((b) => b.nodes[0]?.type === 'heading' && b.nodes[0].depth === 1);
  if (!title && h1.length === 1 && blocks[0] === h1[0]) {
    title = h1[0].nodes[0].children;
    blocks.shift();
  }
  const t = (v) => [{ type: 'text', value: String(v) }];
  const day = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : v);
  if (front.abstract)
    blocks.unshift({ src: '', start: 0, end: 0, nodes: [{ type: 'block', data: { part: 'abstract' }, children: mystParse(String(front.abstract)).children }] });
  return {
    front: {
      title: title && (Array.isArray(title) ? title : t(title)),
      authors: list(front.authors ?? front.author).map((a) => t(typeof a === 'object' && a ? (a.name ?? '') : String(a).trim())),
      date: front.date ? t(day(front.date)) : null,
    },
    blocks,
    theorems: {},
  };
}
const PLAIN_DIRECTIVES =
  /^(figure|image|math|table|code|code-block|code-cell|note|warning|tip|important|caution|danger|hint|attention|seealso|error|admonition|list-table|csv-table|mermaid)$/;
function tidyMyst(n, unknown) {
  if (n.type === 'mystDirective') {
    const th = /^(?:prf:)?(proof|theorem|lemma|proposition|corollary|definition|remark|example|conjecture|algorithm|axiom)$/.exec(n.name);
    if (th) {
      const opts = {},
        rest = String(n.value ?? '').replace(/^(?::([\w-]+):[ \t]*(.*)\n?)+/, (all) => {
          for (const m of all.matchAll(/^:([\w-]+):[ \t]*(.*)$/gm)) opts[m[1]] = m[2];
          return '';
        });
      return {
        type: 'proof',
        kind: th[1],
        name: n.args,
        label: n.options?.label ?? opts.label,
        children: mystParse(rest).children.map((c) => tidyMyst(c, unknown)),
      };
    }
    if (n.name === 'mermaid') return { type: 'code', lang: 'mermaid', value: n.value };
    if (n.name === 'bibliography') return { type: 'root', children: [] };
    if (n.children?.length && PLAIN_DIRECTIVES.test(n.name)) {
      const kids = n.children.map((c) => tidyMyst(c, unknown));
      if (n.label) kids[0].label ??= n.label;
      return kids.length === 1 ? kids[0] : { type: 'root', children: kids };
    }
    unknown.push(`the {${n.name}} directive`);
    return { type: 'root', children: [] };
  }
  if (n.type === 'mystRole') {
    if (!n.children?.length) {
      unknown.push(`the {${n.name}} role`);
      return { type: 'text', value: n.value ?? '' };
    }
    return { type: 'root', children: n.children.map((c) => tidyMyst(c, unknown)) };
  }
  if (n.type === 'link' && n.url?.startsWith('#'))
    return { type: 'crossReference', style: n.children?.length ? 'text' : 'name', label: n.url.slice(1), children: n.children ?? [] };
  if (n.children) return { ...n, children: n.children.map((c) => tidyMyst(c, unknown)) };
  return n;
}

/* ---------- reference list ---------- */

export function parseBib(src) {
  const out = {},
    strings = {
      jan: 'January',
      feb: 'February',
      mar: 'March',
      apr: 'April',
      may: 'May',
      jun: 'June',
      jul: 'July',
      aug: 'August',
      sep: 'September',
      oct: 'October',
      nov: 'November',
      dec: 'December',
    },
    re = /@(\w+)\s*\{/g;
  let m;
  while ((m = re.exec(src))) {
    const b = braces(src, re.lastIndex - 1);
    if (!b) continue;
    re.lastIndex = b[1];
    const type = m[1].toLowerCase();
    if (type === 'comment' || type === 'preamble') continue;
    let s = b[0],
      i = 0;
    const e = { type, fields: {}, start: m.index, end: b[1] };
    if (type !== 'string') {
      const c = s.indexOf(',');
      if (c < 0) continue;
      e.key = s.slice(0, c).trim();
      i = c + 1;
    }
    while (i < s.length) {
      const f = /^[\s,]*([\w-]+)\s*=\s*/.exec(s.slice(i));
      if (!f) break;
      i += f[0].length;
      let v = '';
      for (;;) {
        i = skipSpace(s, i);
        if (s[i] === '{') {
          const q = braces(s, i);
          if (!q) {
            i = s.length;
            break;
          }
          v += q[0];
          i = q[1];
        } else if (s[i] === '"') {
          let j = i + 1,
            d = 0;
          for (; j < s.length; j++) {
            if (s[j] === '\\') {
              j++;
              continue;
            }
            if (s[j] === '{') d++;
            else if (s[j] === '}') d--;
            else if (s[j] === '"' && !d) break;
          }
          v += s.slice(i + 1, j);
          i = j + 1;
        } else {
          const w = /^[^\s,#}]+/.exec(s.slice(i));
          if (!w) break;
          v += strings[w[0].toLowerCase()] ?? w[0];
          i += w[0].length;
        }
        i = skipSpace(s, i);
        if (s[i] === '#') {
          i++;
          continue;
        }
        break;
      }
      e.fields[f[1].toLowerCase()] = v.replace(/\s+/g, ' ').trim();
    }
    if (type === 'string') Object.assign(strings, e.fields);
    else out[e.key] = e;
  }
  return out;
}
export const plain = (s) =>
  accents(s ?? '')
    .replace(/\\&/g, '&')
    .replace(/---/g, '—')
    .replace(/--/g, '–')
    .replace(/~/g, ' ')
    .replace(/\\ss(?![a-zA-Z])/g, 'ß')
    .replace(/\\o(?![a-zA-Z])/g, 'ø')
    .replace(/\\[a-zA-Z]+\s*/g, '')
    .replace(/[{}\\]/g, '');
const withMath = (s) =>
  (s ?? '')
    .split(/(\$[^$]+\$)/)
    .map((p) => (/^\$.+\$$/.test(p) ? math(p.slice(1, -1), false).html : esc(plain(p))))
    .join('');
export function people(s) {
  return (s ?? '')
    .split(/\s+and\s+/)
    .filter(Boolean)
    .map((n) => {
      if (/^\{.*\}$/.test(n)) return { last: plain(n), first: '' };
      if (n === 'others') return { last: 'et al.', first: '', others: true };
      const p = n.split(',');
      if (p.length > 1) return { last: plain(p[0]), first: plain(p.at(-1)).trim() };
      const w = plain(n).split(' ');
      let k = w.length - 1;
      while (k > 1 && /^[a-zà-ÿ]/.test(w[k - 1])) k--;
      return { last: w.slice(k).join(' '), first: w.slice(0, k).join(' ') };
    });
}
const yearOf = (e) => e.fields.year ?? /\d{4}/.exec(e.fields.date ?? '')?.[0] ?? 'n.d.';
function shortNames(e) {
  const p = people(e.fields.author ?? e.fields.editor);
  if (!p.length) return plain(e.fields.title).split(' ').slice(0, 3).join(' ');
  return p.length > 2 || p[1]?.others ? p[0].last + ' et al.' : p.map((x) => x.last).join(' and ');
}
export const describe = (e) => `${shortNames(e)}, ${yearOf(e)}`;
export function fullEntry(e) {
  const f = e.fields,
    p = people(f.author ?? f.editor),
    names = p.map((x) =>
      x.others
        ? 'et al.'
        : x.last +
          (x.first
            ? ', ' +
              x.first
                .split(/[\s.-]+/)
                .filter(Boolean)
                .map((w) => w[0] + '.')
                .join(' ')
            : ''),
    );
  const who = names.length > 1 && !p.at(-1).others ? names.slice(0, -1).join(', ') + ' and ' + names.at(-1) : names.join(', ');
  const src = f.journal ?? f.journaltitle ?? f.booktitle,
    bits = [];
  if (src)
    bits.push(
      `<i>${esc(plain(src))}</i>` +
        (f.volume ? ` <b>${esc(plain(f.volume))}</b>` : '') +
        (f.number ? `(${esc(plain(f.number))})` : '') +
        (f.pages ? `, ${esc(plain(f.pages).replace(/(\d)-(\d)/g, '$1–$2'))}` : ''),
    );
  for (const k of ['publisher', 'school', 'institution', 'howpublished']) if (f[k]) bits.push(esc(plain(f[k].replace(/\\url\{([^}]*)\}/g, '$1'))));
  const doi = f.doi?.replace(/^https?:\/\/(dx\.)?doi\.org\//, ''),
    url = doi ? 'https://doi.org/' + encodeURI(doi) : /^https?:\/\//.test(f.url ?? '') ? f.url : '';
  const ti = withMath(f.title);
  return `${esc(who)}${who ? ' ' : ''}(${esc(yearOf(e))}). ${e.type === 'book' ? `<i>${ti}</i>` : ti}${/[.?!]$/.test(plain(f.title)) ? '' : '.'} ${bits.join('. ')}${bits.length ? '.' : ''}${url ? ` <a href="${esc(url)}" target="_blank" rel="noopener">${esc(doi ? 'doi:' + doi : url)}</a>` : ''}`;
}

/* ---------- maths ---------- */

const mathCache = new Map();
const EXTRA = {
  '\\ensuremath': '#1',
  '\\nicefrac': '\\frac{#1}{#2}',
  '\\mathsection': '\\S',
  '\\mathds': '\\mathbb{#1}',
  '\\xspace': '',
  '\\num': '#1',
  '\\hfil': '',
  '\\protect': '',
  '\\qedhere': '',
};
function math(tex, display) {
  const k = (display ? 'D' : 'I') + tex;
  let r = mathCache.get(k);
  if (!r) {
    try {
      r = {
        html: katex.renderToString(tex, {
          displayMode: display,
          macros: { ...EXTRA },
          throwOnError: true,
          strict: false,
          trust: false,
          maxSize: 40,
          maxExpand: 2000,
        }),
      };
    } catch (e) {
      r = { bad: true, html: `<code class="bad" title="${esc(String(e.message).replace(/^KaTeX parse error: /, ''))}">${esc(tex)}</code>` };
    }
    mathCache.set(k, r);
    if (mathCache.size > 20000) mathCache.delete(mathCache.keys().next().value);
  }
  return r;
}
function rowsOf(s) {
  // split at \\ outside braces and inner environments
  const out = [];
  let d = 0,
    cur = '';
  for (let i = 0; i < s.length; i++) {
    if (s.startsWith('\\begin', i)) d++;
    else if (s.startsWith('\\end', i)) d--;
    if (s[i] === '\\') {
      if (s[i + 1] === '\\' && d === 0) {
        i++;
        const o = /^\s*\[[^\]]*\]/.exec(s.slice(i + 1));
        if (o && /\d/.test(o[0])) i += o[0].length;
        out.push(cur);
        cur = '';
        continue;
      }
      cur += s[i] + (s[i + 1] ?? '');
      i++;
      continue;
    }
    if (s[i] === '{') d++;
    else if (s[i] === '}') d--;
    cur += s[i];
  }
  if (cur.trim()) out.push(cur);
  return out;
}
function prepareMath(n) {
  if (n.rows) return n;
  const m = /^\\begin\{([a-zA-Z]+)(\*?)\}([\s\S]*)\\end\{\1\2\}$/.exec(n.value.trim());
  const row = (t, on) => {
    const label = /\\label\s*\{([^}]*)\}/.exec(t)?.[1],
      tag = /\\tag\*?\s*\{([^}]*)\}/.exec(t)?.[1],
      off = /\\(nonumber|notag)(?![a-zA-Z])/.test(t);
    return { tex: t.replace(/\\label\s*\{[^}]*\}|\\tag\*?\s*\{[^}]*\}|\\(nonumber|notag)(?![a-zA-Z])/g, ''), label, tag, on: on && !off };
  };
  if (m && /^(align|gather|alignat|flalign)$/.test(m[1])) {
    let [, env, star, body] = m,
      arg = '';
    if (env === 'alignat') {
      const a = braces(body, skipSpace(body, 0));
      if (a) {
        arg = `{${a[0]}}`;
        body = body.slice(a[1]);
      }
    }
    n.env = env === 'flalign' ? 'align' : env;
    n.arg = arg;
    n.rows = rowsOf(body).map((t) => row(t, !star));
  } else if (m && /^(equation|multline|displaymath|eqnarray|IEEEeqnarray)$/.test(m[1])) {
    let [, env, star, body] = m;
    const r = row(body, !star && env !== 'displaymath');
    if (env === 'multline') r.tex = `\\begin{gathered}${r.tex}\\end{gathered}`;
    if (env === 'eqnarray') r.tex = `\\begin{array}{rcl}${r.tex}\\end{array}`;
    if (env === 'IEEEeqnarray') {
      const a = braces(r.tex, skipSpace(r.tex, 0));
      r.tex = `\\begin{array}{${(a?.[0] ?? 'rCl').replace(/[^rclRCL]/g, '').toLowerCase()}}${a ? r.tex.slice(a[1]) : r.tex}\\end{array}`;
    }
    n.rows = [r];
  } else n.rows = [row(n.value, !!n.label)];
  if (n.label) n.rows[0].label ??= n.label;
  return n;
}

/* ---------- numbering, then HTML ---------- */

export const findFile = (files, name, exts = ['.svg', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.pdf', '.mmd', '.eps']) => {
  const want = base(name.trim()).toLowerCase(),
    all = [...files.values()];
  return all.find((f) => f.name.toLowerCase() === want) ?? exts.map((e) => all.find((f) => f.name.toLowerCase() === want + e)).find(Boolean);
};
const WORD = { figure: 'Figure', table: 'Table', heading: 'Section', eq: 'Equation', proof: 'Proof' };
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

export function render(text, kind, files, bib, opt = {}) {
  const doc = kind === 'md' ? readMarkdown(text) : readLatex(text, files);
  const labels = {},
    order = [],
    notes = new Map(),
    noteText = new Map(),
    count = { figure: 0, table: 0, eq: 0 },
    thm = {},
    head = [0, 0, 0, 0],
    typed = new Map();
  let appendix = false,
    id = 0;
  const outline = [],
    problems = [];
  const top = Math.min(
    9,
    ...doc.blocks
      .flatMap((b) => b.nodes)
      .flatMap(function f(n) {
        return n.type === 'heading' ? [n.depth] : (n.children ?? []).flatMap(f);
      }),
  );
  const give = (label, v) => {
    if (label) labels[label] ??= v;
  };
  const number = (n, inside) => {
    switch (n.type) {
      case 'appendix':
        appendix = true;
        head.fill(0);
        break;
      case 'heading': {
        const lv = Math.max(0, n.depth - top);
        n.level = lv;
        n.id = 'h' + ++id;
        n.no = '';
        if (n.enumerated !== false && lv < 3) {
          head[lv]++;
          for (let k = lv + 1; k < 4; k++) head[k] = 0;
          n.no = head
            .slice(0, lv + 1)
            .map((x, k) => (k === 0 && appendix ? String.fromCharCode(64 + x) : x))
            .join('.');
          if (lv === 0) for (const t in thm) if (doc.theorems[t]?.within) thm[t] = 0;
        }
        outline.push(n);
        give(n.label, { id: n.id, no: n.no || plainText(n), kind: 'heading', title: n });
        break;
      }
      case 'container': {
        const k = n.kind === 'table' ? 'table' : 'figure';
        n.id = 'f' + ++id;
        if (inside) {
          inside.subs = (inside.subs ?? 0) + 1;
          n.sub = String.fromCharCode(96 + inside.subs);
          n.no = inside.no + n.sub;
        } else {
          n.subs = 0;
          n.no = ++count[k];
        }
        n.kindName = WORD[k];
        give(n.label, { id: n.id, no: n.no, kind: k });
        (n.children ?? []).forEach((c) => number(c, n));
        return;
      }
      case 'proof': {
        const t = doc.theorems[n.kind] ?? { title: cap(n.kind) },
          c = t.shared ?? n.kind;
        n.id = 't' + ++id;
        n.title = t.title;
        n.no = '';
        if (n.kind !== 'proof' && !t.star) {
          thm[c] = (thm[c] ?? 0) + 1;
          n.no = (doc.theorems[c]?.within ? head[0] + '.' : '') + thm[c];
        }
        give(n.label, { id: n.id, no: n.no, kind: 'proof', word: n.title });
        break;
      }
      case 'math':
        prepareMath(n);
        n.id = 'e' + ++id;
        n.rows.forEach((r) => {
          r.no = r.tag ?? (r.on ? ++count.eq : null);
          give(r.label, { id: n.id, no: r.no, kind: 'eq' });
        });
        break;
      case 'cite':
        if (!order.includes(n.label)) order.push(n.label);
        break;
      case 'footnoteReference': {
        const k = n.identifier ?? n.label;
        if (!notes.has(k)) notes.set(k, notes.size + 1);
        break;
      }
      case 'footnoteDefinition':
        noteText.set(n.identifier ?? n.label, n);
        break;
      case 'typedReferences':
        n.items.forEach((r, i) => typed.set(r.key, { ...r, no: i + 1 }));
        break;
    }
    (n.children ?? []).forEach((c) => number(c, inside));
  };
  for (const b of doc.blocks) b.nodes.forEach((n) => number(n));

  const citeNo = new Map();
  for (const k of order) if (bib[k] && !typed.has(k)) citeNo.set(k, citeNo.size + 1);
  const missing = new Set(),
    lost = new Set();
  const refText = (n) =>
    !String(n.label ?? '').trim()
      ? '<span class="bad">missing label</span>'
      : String(n.label ?? '')
          .split(',')
          .map((l) => l.trim())
          .filter(Boolean)
          .map((l) => {
            const t = labels[l];
            if (!t) {
              lost.add(l);
              return `<span class="bad" title="No label named ${esc(l)}">${esc(l)}?</span>`;
            }
            const given = kids(n),
              bare = n.style !== 'text' && plainText(n) === '%s';
            const body =
              n.style === 'eq' || (t.kind === 'eq' && !bare && !given)
                ? `(${esc(t.no)})`
                : bare || /%s|\{number\}/.test(plainText(n))
                  ? given.replace(/%s|\{number\}/, esc(t.no))
                  : given
                    ? given
                    : t.title && !t.title.no
                      ? kids(t.title)
                      : `${esc(t.word ?? (t.kind === 'heading' && appendix && /^[A-Z]/.test(t.no) ? 'Appendix' : WORD[t.kind]))} ${esc(t.no)}`;
            return `<a class="ref" href="#${t.id}" data-to="${t.id}">${body}</a>`;
          })
          .join(', ');
  const oneCite = (n, mode) => {
    const k = n.label,
      e = bib[k],
      t = typed.get(k),
      suffix = n.suffix ? ', ' + esc(n.suffix) : '',
      prefix = n.prefix ? esc(n.prefix) + ' ' : '';
    const link = (s) => `<a class="ref" href="#ref-${esc(k)}" data-to="ref-${esc(k)}">${s}</a>`;
    if (!e && !t) {
      missing.add(k);
      return `<span class="bad" title="Not in the reference list">${esc(k)}?</span>`;
    }
    if (t || opt.style !== 'names') return prefix + link(t ? t.no : citeNo.get(k)) + suffix;
    if (n.partial === 'author') return link(esc(shortNames(e)));
    if (n.partial === 'year') return link(esc(yearOf(e)));
    return mode === 'narrative'
      ? `${prefix}${link(`${esc(shortNames(e))} (${esc(yearOf(e))}${suffix})`)}`
      : prefix + link(`${esc(shortNames(e))}, ${esc(yearOf(e))}`) + suffix;
  };
  const cites = (list, kind) => {
    const names = opt.style === 'names',
      e = list.length === 1 && bib[list[0].label];
    if (names)
      return kind === 'narrative' && kind !== undefined && doc.md !== false && list.every((c) => bib[c.label]) && !list.plainCite
        ? list.map((c) => oneCite(c, 'narrative')).join('; ')
        : `(${list.map((c) => oneCite(c)).join('; ')})`;
    return (
      (kind === 'narrative' && e && opt.narrative !== false && list[0].named ? esc(shortNames(e)) + ' ' : '') + `[${list.map((c) => oneCite(c)).join(', ')}]`
    );
  };
  const kids = (n) => (n.children ?? []).map(html).join('');
  const tag = (t, n, attr = '') => `<${t}${attr}>${kids(n)}</${t}>`;
  const okUrl = (u) => (/^(https?:|mailto:)/i.test(u ?? '') ? u : '');
  let formulas = 0;
  const image = (n) => {
    const f = findFile(files, n.url ?? ''),
      w = /^\d+(\.\d+)?%$/.test(n.width ?? '') ? ` style="width:${n.width}"` : '';
    if (!f) return `<span class="missing">${esc(base(n.url ?? 'image'))} has not been added</span>`;
    if (/\.mmd$/i.test(f.name)) return `<span class="diagram" data-mmd="${esc(f.text ?? '')}"${w}></span>`;
    if (/\.eps$/i.test(f.name)) return `<span class="missing">${esc(f.name)} is an EPS file, which browsers cannot show</span>`;
    if (!f.url) return `<span class="missing" data-wait="${esc(f.name)}">${esc(f.name)}${f.failed ? ' could not be opened' : ' is loading'}</span>`;
    return `<img src="${f.url}" alt="${esc(n.alt || base(n.url))}"${w}>`;
  };
  function html(n) {
    switch (n.type) {
      case 'text':
        return esc(n.value);
      case 'paragraph':
        return n.children?.some((c) => /^(math|table|container|code|list|image)$/.test(c.type)) ? tag('div', n, ' class="p"') : tag('p', n);
      case 'strong':
        return tag('strong', n);
      case 'emphasis':
        return tag('em', n);
      case 'underline':
        return tag('u', n);
      case 'delete':
        return tag('s', n);
      case 'smallcaps':
        return tag('span', n, ' class="sc"');
      case 'superscript':
        return tag('sup', n);
      case 'subscript':
        return tag('sub', n);
      case 'inlineCode':
        return `<code>${esc(n.value ?? plainText(n))}</code>`;
      case 'break':
        return '<br>';
      case 'thematicBreak':
        return '<hr>';
      case 'code':
        return n.lang === 'mermaid' ? `<div class="diagram" data-mmd="${esc(n.value)}"></div>` : `<pre><code>${esc(n.value)}</code></pre>`;
      case 'list':
        return tag(n.ordered ? 'ol' : 'ul', n, n.ordered && n.start > 1 ? ` start="${+n.start}"` : '');
      case 'listItem':
        return n.checked != null
          ? `<li class="task"><span role="img" aria-label="${n.checked ? 'Done' : 'To do'}">${n.checked ? '☑' : '☐'}</span> ${kids(n)}</li>`
          : `<li>${kids(n)}</li>`;
      case 'definitionList':
        return tag('dl', n);
      case 'definitionTerm':
        return tag('dt', n);
      case 'definitionDescription':
        return tag('dd', n);
      case 'blockquote':
        return tag('blockquote', n);
      case 'heading': {
        const t = 'h' + Math.min(6, (n.level ?? 0) + 2);
        return `<${t} id="${n.id}">${n.no ? `<span class="no">${esc(n.no)}</span> ` : ''}${kids(n)}</${t}>`;
      }
      case 'link': {
        const u = okUrl(n.url);
        return u ? `<a href="${esc(u)}" target="_blank" rel="noopener">${kids(n)}</a>` : kids(n);
      }
      case 'image':
        return image(n);
      case 'inlineMath': {
        const r = math(inRefs(n.value), false);
        if (r.bad) formulas++;
        return r.html;
      }
      case 'math':
        return mathBlock(n);
      case 'mathGroup':
        return kids(n);
      case 'si':
        return esc(n.value);
      case 'abbreviation':
        return kids(n);
      case 'container':
        return figure(n);
      case 'caption':
      case 'legend':
        return kids(n);
      case 'table':
        return `<div class="scroll"><table>${kids(n)}</table></div>`;
      case 'tableRow':
        return tag('tr', n);
      case 'tableCell': {
        const t = n.header ? 'th' : 'td',
          a =
            ['colspan', 'rowspan'].map((k) => (+n[k] > 1 ? ` ${k}="${+n[k]}"` : '')).join('') +
            (/^(center|right)$/.test(n.align) ? ` style="text-align:${n.align}"` : '');
        return tag(t, n, a);
      }
      case 'proof': {
        if (n.kind === 'algorithm') {
          const t = n.children.find((c) => c.type === 'admonitionTitle');
          return `<div class="algorithm" id="${n.id}"><p><b>Algorithm ${esc(n.no)}.</b> ${t ? kids(t) : esc(n.name ?? '')}</p>${n.children
            .filter((c) => c !== t)
            .map(html)
            .join('')}</div>`;
        }
        const name = n.name
          ? ` (${n.name
              .split(/(\$[^$]+\$)/)
              .map((p) => (/^\$.+\$$/.test(p) ? math(p.slice(1, -1), false).html : esc(plain(p))))
              .join('')})`
          : '';
        const title =
          n.kind === 'proof' ? `<i>${n.name ? esc(plain(n.name)) : 'Proof'}.</i> ` : `<b>${esc(n.title)}${n.no ? ' ' + esc(n.no) : ''}</b>${name}<b>.</b> `;
        let body = kids(n);
        body = /^<p>/.test(body) ? body.replace('<p>', '<p>' + title) : `<p>${title}</p>` + body;
        return `<section class="${n.kind === 'proof' ? 'proof' : 'theorem'}" id="${n.id}">${body}</section>`;
      }
      case 'algorithmLine':
        return `<div class="line" style="padding-left:${(+n.indent || 0) * 1.4 + 2.2}em"><i>${esc(n.enumerator ?? '')}</i>${kids(n)}</div>`;
      case 'admonition':
        return `<aside>${kids(n)}</aside>`;
      case 'admonitionTitle':
        return `<p><b>${kids(n)}</b></p>`;
      case 'crossReference':
        return refText(n);
      case 'cite':
        n.named = n.kind === 'narrative' && doc.kindMd;
        return cites([n], n.kind);
      case 'citeGroup':
        return cites(
          (n.children ?? []).map((c) => ({ ...c, named: doc.kindMd && c.kind === 'narrative' })),
          n.kind,
        );
      case 'footnoteReference': {
        const k = n.identifier ?? n.label,
          no = notes.get(k);
        return `<sup><a class="ref" id="back${no}" href="#note${no}" data-to="note${no}">${no}</a></sup>`;
      }
      case 'footnoteDefinition':
      case 'appendix':
      case 'comment':
      case 'mystComment':
      case 'mystTarget':
        return '';
      case 'typedReferences':
        return `<h2>References</h2><ol class="refs">${n.items.map((r) => `<li id="ref-${esc(r.key)}">${r.nodes.map(html).join('')}</li>`).join('')}</ol>`;
      case 'block':
        return n.data?.part === 'abstract' ? `<section class="abstract"><h2>Abstract</h2>${kids(n)}</section>` : kids(n);
      case 'html':
        return esc(n.value);
      default:
        return n.children ? kids(n) : esc(n.value ?? '');
    }
  }
  const inRefs = (s) =>
    s
      .replace(/\\(eq|c|auto)?ref\s*\{([^}]*)\}/g, (_, k, l) => {
        const t = labels[l]?.no ?? '?';
        return k === 'eq' ? `(${t})` : `\\text{${t}}`;
      })
      .replace(
        /\\cite[a-z]*\s*(\[[^\]]*\])*\{([^}]*)\}/g,
        (_, o, l) =>
          `\\text{[${l
            .split(',')
            .map((k) => citeNo.get(k.trim()) ?? '?')
            .join(', ')}]}`,
      )
      .replace(/\\label\s*\{[^}]*\}/g, '');
  function mathBlock(n) {
    const t = (r) => (r.no != null ? `\\tag{${r.no}}` : '');
    const tex = n.env ? `\\begin{${n.env}}${n.arg}${n.rows.map((r) => r.tex + (t(r) || '\\notag')).join('\\\\')}\\end{${n.env}}` : n.rows[0].tex + t(n.rows[0]);
    const r = math(inRefs(tex), true);
    if (r.bad) formulas++;
    return `<div class="eq scroll" id="${n.id}">${r.html}</div>`;
  }
  function figure(n) {
    const isCap = (c) =>
        c.type === 'caption' || (c.type === 'paragraph' && !n.children.some((x) => x.type === 'caption') && !c.children?.some((x) => x.type === 'image')),
      caps = n.children.filter(isCap),
      rest = n.children.filter((c) => !isCap(c));
    const text = caps.map((c) => (c.children ?? []).map((x) => (x.type === 'paragraph' ? kids(x) : html(x))).join('')).join(' ');
    const c = n.sub
        ? text
          ? `<figcaption>(${n.sub}) ${text}</figcaption>`
          : `<figcaption>(${n.sub})</figcaption>`
        : `<figcaption><b>${n.kindName} ${n.no}.</b> ${text}</figcaption>`,
      body = `<div class="art">${rest.map(html).join('')}</div>`;
    return `<figure id="${n.id}"${n.sub ? ' class="sub"' : ''}>${n.kindName === 'Table' ? c + body : body + c}</figure>`;
  }
  function plainText(n) {
    return n.value ?? (n.children ?? []).map(plainText).join('');
  }

  doc.kindMd = true;
  const out = [];
  const f = doc.front;
  if (f.title || f.authors?.length)
    out.push({
      key: 'front',
      start: 0,
      end: 0,
      html: `<header>${f.title ? `<h1>${f.title.map(inlineOnly).join('')}</h1>` : ''}${f.authors?.length ? `<p class="who">${f.authors.map((a) => a.map(inlineOnly).join('')).join(', ')}</p>` : ''}${f.date ? `<p class="when">${f.date.map(inlineOnly).join('')}</p>` : ''}</header>`,
    });
  function inlineOnly(n) {
    return n.type === 'paragraph' || n.type === 'block' ? (n.children ?? []).map(inlineOnly).join('') : html(n);
  }
  for (const b of doc.blocks) {
    if (b.unknown?.length) {
      problems.push({ start: b.start, what: b.unknown.join(', ') });
      out.push({
        start: b.start,
        end: b.end,
        unknown: true,
        html: `<div class="source"><p>Source shown because the preview cannot draw ${esc(b.unknown.slice(0, 3).join(', '))}</p><pre>${esc(b.src)}</pre></div>`,
      });
      continue;
    }
    const before = formulas,
      h = b.nodes.map(html).join('');
    if (formulas > before) problems.push({ start: b.start, what: 'a formula' });
    if (h.trim()) out.push({ start: b.start, end: b.end, html: h });
  }
  if (notes.size)
    out.push({
      start: -1,
      html: `<section class="notes"><h2>Notes</h2><ol>${[...notes].map(([k, no]) => `<li id="note${no}">${noteText.has(k) ? kids(noteText.get(k)) : '<p class="bad">This note has no text yet</p>'}</li>`).join('')}</ol></section>`,
    });
  if (citeNo.size) {
    const list = [...citeNo.keys()];
    if (opt.style === 'names') list.sort((a, b) => describe(bib[a]).localeCompare(describe(bib[b])));
    out.push({
      start: -1,
      html: `<section class="refs-wrap"><h2>References</h2><${opt.style === 'names' ? 'ul' : 'ol'} class="refs">${list.map((k) => `<li id="ref-${esc(k)}">${fullEntry(bib[k])}</li>`).join('')}</${opt.style === 'names' ? 'ul' : 'ol'}></section>`,
    });
  }
  return {
    blocks: out,
    labels,
    problems,
    missing: [...missing],
    lost: [...lost],
    total: doc.blocks.length,
    outline: outline.map((n) => ({ id: n.id, no: n.no, level: n.level, text: plainText(n) })),
  };
}
