// The writing page: an editor beside a live preview, for one paper or for a project's notes.
import {
  EditorView,
  basicSetup,
  keymap,
  EditorState,
  indentWithTab,
  autocompletion,
  StreamLanguage,
  HighlightStyle,
  syntaxHighlighting,
  stex,
  xml,
  markdown,
  tags,
  ChangeSet,
  diff,
} from './codemirror.js';
import { render, parseBib, describe, fullEntry, findFile, esc } from '../shared/render.js';
import { call, fetchFile, base64, when, Unreachable } from './api.ts';
import { keep, recall } from './local.ts';
import { settle } from './dialogs.ts';
import { showCheckpoints } from './checkpoints.ts';
import { toggle } from './emphasis.ts';

const $ = (id) => document.getElementById(id),
  page = $('page');
const WIDE = matchMedia('(min-width: 1001px)'); // write.css has the same limit
const TEXT = /\.(tex|md|bib|mmd|sty|cls|bst|txt|csv|json|yml|svg)$/i,
  DRAFT = /\.(tex|md)$/i,
  extOf = (n) => n.split('.').pop().toLowerCase();
const TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', pdf: 'application/pdf' };
let files = new Map(),
  open = '',
  main = '',
  last = null,
  style = 'numbers';

/* ---------- saving ----------
   Every keystroke is kept in this browser at once, and the changed files go to the server a
   moment later. `base` holds the files as they were in the server's version `head`, so
   comparing it with `files` tells what has changed. A checkpoint is a separate step: it
   records the saved files in the history, when the author asks for it. */
const id = location.pathname.slice(1),
  project = id.startsWith('project-');
const stamp = (f) => f.text ?? f.oid; // changes whenever the content does
const stamps = (list) => new Map([...list].map((f) => [f.name, stamp(f)]));
let title = '',
  head = '',
  base = new Map(),
  savedAt = '',
  unconfirmed = null,
  saving = null,
  keeps = true,
  trouble = '',
  undecided = false, // both sides changed a passage, and the author has not chosen yet
  unrecorded = false, // something was saved since the last checkpoint
  earlier = null; // set if other checkpoints follow the one this work is based on
const firstDraft = () => {
  const all = [...files.keys()].filter((n) => DRAFT.test(n));
  return all.find((n) => n.startsWith('paper.')) ?? all[0] ?? '';
};
const localOid = () => 'local-' + crypto.randomUUID();

function changedFiles() {
  const out = [...files.values()]
    .filter((f) => base.get(f.name) !== stamp(f))
    .map(({ name, text, blob }) => (text !== undefined ? { name, text } : { name, blob }));
  for (const name of base.keys()) if (!files.has(name)) out.push({ name, removed: true });
  return out;
}
let timer = 0;
const state = () => ({
  title,
  head,
  base,
  savedAt,
  unrecorded,
  earlier,
  unconfirmed,
  open,
  main,
  style,
  files: [...files.values()].map(({ name, text, blob, oid }) => ({ name, text, blob, oid })),
});
async function store() {
  clearTimeout(timer);
  timer = 0;
  try {
    await keep(id, state());
    if (!timer) localStorage.removeItem(id);
    keeps = true;
  } catch (e) {
    console.error(e);
    keeps = false;
  }
  status();
}
/* A closing page may not get to finish that, so its last words go somewhere quicker. Pictures don't
   fit there, but those are already kept: only what was typed in the last moment can be missing. */
function lastWords() {
  if (!timer) return;
  const { files, base, unconfirmed, ...rest } = state();
  try {
    localStorage.setItem(id, JSON.stringify({ ...rest, base: [...base], waiting: !!unconfirmed, files: files.map(({ blob, ...f }) => f) }));
  } catch {
    /* too long */
  }
  store();
}
async function remembered() {
  const kept = await recall(id),
    late = JSON.parse(localStorage.getItem(id) ?? 'null');
  if (!late) return kept;
  const blobs = new Map(kept?.files.map((f) => [f.oid, f.blob]));
  return {
    ...late,
    base: new Map(late.base),
    unconfirmed: late.waiting ? (kept?.unconfirmed ?? null) : null,
    files: late.files.map((f) => (f.text !== undefined ? f : { ...f, blob: blobs.get(f.oid) })).filter((f) => f.text !== undefined || f.blob),
  };
}
const later = () => {
  clearTimeout(timer);
  timer = setTimeout(store, 350);
  soonSave();
  status();
};
addEventListener('pagehide', lastWords);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) lastWords();
  if (document.hidden && pending() && !undecided) save();
});
addEventListener('beforeunload', (e) => {
  if (!keeps && pending()) e.preventDefault();
});

const PAUSE = 1500, // after the last keystroke
  LONGEST = 8000; // while typing goes on without a pause
let due = 0,
  since = 0,
  wait = PAUSE;
const pending = () => !!unconfirmed || changedFiles().length > 0;
function soonSave() {
  clearTimeout(due);
  if (undecided || !('ready' in document.body.dataset) || !pending()) return void (since = 0);
  since ||= Date.now();
  due = setTimeout(save, Math.max(0, Math.min(wait, since + Math.max(wait, LONGEST) - Date.now())));
}

function status() {
  const waiting = pending(),
    kept = keeps ? 'Your changes are kept in this browser.' : 'This browser is not keeping a copy, so leave this page open.';
  $('history').classList.toggle('more', waiting || unrecorded);
  $('history').title = waiting || unrecorded ? 'There are changes since the last checkpoint' : 'Nothing has changed since the last checkpoint';
  $('choose').hidden = !undecided;
  $('earlier').hidden = !earlier;
  if (earlier) {
    const edited = waiting || unrecorded,
      text = edited
        ? `You are editing an earlier checkpoint, "${earlier.note}" (${when(earlier.when)}). Your next checkpoint will start a new branch.`
        : `This is an earlier checkpoint, "${earlier.note}" (${when(earlier.when)}). If you edit from here, you will create a new branch.`,
      p = $('earlier').querySelector('p');
    if (p.textContent !== text) p.textContent = text;
    $('latest').hidden = edited; // leaving changes behind needs the question that the checkpoint view asks
  }
  $('saved').textContent = waiting && trouble ? `${trouble} ${kept}` : waiting ? 'Saving' : `Saved ${savedAt ? when(savedAt) : ''}`;
  $('saved').classList.toggle('bad', waiting && !!trouble);
}
class Undecided extends Error {}
/** Gives true once everything written so far is saved. Only asks the author to choose if `asking`. */
async function save(asking) {
  if (saving) {
    await saving;
    if (asking !== true) return !pending();
  }
  if (!pending()) return true;
  return serially(async () => {
    if (unconfirmed) await send(unconfirmed, asking === true);
    const changed = changedFiles();
    if (changed.length) await send({ base: head, files: changed, sent: stamps(files.values()) }, asking === true);
  });
}
/** Runs one exchange with the server at a time. */
async function serially(job) {
  while (saving) await saving;
  clearTimeout(due);
  saving = (async () => {
    try {
      await job();
      trouble = '';
      undecided = false;
      wait = PAUSE;
      return true;
    } catch (e) {
      const away = e instanceof Unreachable;
      if (!(away || e instanceof Undecided)) console.error(e);
      undecided = e instanceof Undecided;
      trouble = away ? 'The server cannot be reached.' : undecided ? e.message : 'Not saved: ' + e.message;
      wait = Math.min(60000, Math.max(wait, 2500) * 2); // tries again, less and less often
      return false;
    } finally {
      saving = null;
      since = 0;
      later();
    }
  })();
  status();
  return saving;
}
/** Another browser may have saved something while this page was out of sight. */
let looked = Date.now();
async function lookAgain() {
  if (document.hidden || undecided || !('ready' in document.body.dataset) || Date.now() - looked < 3000) return;
  looked = Date.now();
  if (pending()) save();
  else
    await serially(async () => {
      const sent = stamps(files.values()),
        now = await call('GET', `/items/${id}`);
      if (now.head !== head) await adopt(sent, now);
      savedAt = now.saved;
      unrecorded = now.unrecorded;
      earlier = now.earlier;
    });
}
document.addEventListener('visibilitychange', lookAgain);
addEventListener('focus', lookAgain);
addEventListener('online', () => {
  wait = PAUSE;
  later();
});

async function send(request, asking) {
  // Until the server answers, nobody knows whether this arrived. Sending the same request again is harmless.
  unconfirmed = request;
  await store();
  let reply;
  try {
    const files = await Promise.all(request.files.map(async (f) => (f.blob ? { name: f.name, data: await base64(f.blob) } : f))),
      body = { base: request.base, files };
    reply = await call('POST', `/items/${id}/save`, body);
    while (reply.clashes) {
      const answers = asking && (await settle(reply.clashes));
      if (!answers) throw new Undecided('The same passage was changed in another browser.');
      reply = await call('POST', `/items/${id}/save`, {
        ...body,
        settled: { against: reply.head, files: answers.map((a) => (a.mine ? files.find((f) => f.name === a.name) : a)) },
      });
    }
  } catch (e) {
    if (!(e instanceof Unreachable)) unconfirmed = null;
    throw e;
  }
  if (reply.merged) await adopt(request.sent);
  else {
    base = request.sent;
    head = reply.head;
  }
  unconfirmed = null;
  unrecorded = true;
  savedAt = new Date().toISOString();
}

/** Brings in the server's current files, on top of anything typed since `sent`. */
async function adopt(sent, now) {
  now ??= await call('GET', `/items/${id}`);
  const blobs = new Map();
  for (const f of now.files) if (f.text === undefined && files.get(f.name)?.oid !== f.oid) blobs.set(f.name, await fetchFile(id, f.name, now.head));
  for (const f of now.files) {
    const mine = files.get(f.name),
      was = sent.get(f.name);
    if (!mine) {
      if (was === undefined) files.set(f.name, { ...f, blob: blobs.get(f.name) });
    } else if (f.text !== undefined) {
      if (mine.text !== f.text) rebase(mine, was ?? '', f.text);
    } else if (blobs.has(f.name) && mine.oid === was) {
      if (mine.url) URL.revokeObjectURL(mine.url);
      files.set(f.name, { ...f, blob: blobs.get(f.name) });
    }
  }
  const theirs = new Set(now.files.map((f) => f.name));
  for (const f of [...files.values()])
    if (!theirs.has(f.name) && sent.get(f.name) === stamp(f)) {
      files.delete(f.name);
      states.delete(f.name);
    }
  base = stamps(now.files);
  head = now.head;
  title = now.title;
  earlier = now.earlier;
  if (!files.has(main)) main = firstDraft();
  if (!files.has(open)) open = '';
  for (const f of files.values()) picture(f);
  if (open && files.get(open).text === view.state.doc.toString()) states.set(open, view.state); // keeps the cursor where it was
  if (open) showFile();
  else openFile(main || files.keys().next().value);
  draw();
}
const steps = (a, b) =>
  ChangeSet.of(
    diff(a, b).map((c) => ({ from: c.fromA, to: c.toA, insert: b.slice(c.fromB, c.toB) })),
    a.length,
  );
function rebase(f, was, now) {
  const changes = steps(was, now).map(steps(was, f.text));
  if (f.name === open) view.dispatch({ changes });
  else {
    const s = (states.get(f.name) ?? makeState(f)).update({ changes }).state;
    states.set(f.name, s);
    f.text = s.doc.toString();
  }
}

/* ---------- figures ---------- */
async function picture(f) {
  if (f.url || f.text !== undefined) return; // an SVG is text, and is handled by vector()
  try {
    if (extOf(f.name) === 'pdf') f.url = await pdfPicture(f);
    else if (TYPES[extOf(f.name)]) f.url = URL.createObjectURL(new Blob([f.blob], { type: TYPES[extOf(f.name)] }));
  } catch {
    f.failed = true;
  }
  draw();
  if (open === f.name) facts(f);
}
let pdf;
async function pdfPicture(f) {
  pdf ??= import('/pdf.js').then((p) => {
    p.GlobalWorkerOptions.workerSrc = '/pdf.worker.js';
    return p;
  });
  const lib = await pdf,
    doc = await lib.getDocument({ data: await f.blob.arrayBuffer(), isEvalSupported: false }).promise,
    p = await doc.getPage(1);
  f.pages = doc.numPages;
  const v = p.getViewport({ scale: Math.min(3, 1400 / p.getViewport({ scale: 1 }).width) }),
    c = document.createElement('canvas');
  c.width = v.width;
  c.height = v.height;
  await p.render({ canvas: c, canvasContext: c.getContext('2d'), viewport: v }).promise;
  return URL.createObjectURL(await new Promise((r) => c.toBlob(r, 'image/png')));
}
/** Keeps the picture of an SVG up to date with its text. A slip while typing leaves the last good one. */
function vector(f) {
  if (f.text === undefined || extOf(f.name) !== 'svg' || f.from === f.text) return;
  f.from = f.text;
  const doc = new DOMParser().parseFromString(f.text, 'image/svg+xml'),
    slip = doc.querySelector('parsererror');
  if (slip) f.slip = /error on line \d+[^\n]*/.exec(slip.textContent)?.[0] ?? 'it cannot be read';
  else if (doc.documentElement.namespaceURI !== 'http://www.w3.org/2000/svg') f.slip = 'it should start with <svg xmlns="http://www.w3.org/2000/svg">';
  else {
    f.slip = '';
    if (f.url) URL.revokeObjectURL(f.url);
    f.url = URL.createObjectURL(new Blob([f.text], { type: TYPES.svg }));
  }
  f.failed = !f.url;
}
let mermaid,
  mid = 0;
const drawn = new Map();
const loadMermaid = () =>
  (mermaid ??= new Promise((ok, no) => {
    const s = document.createElement('script');
    s.src = '/mermaid.js';
    s.onload = () => {
      self.mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'neutral', fontFamily: 'Source Sans 3, sans-serif' });
      ok(self.mermaid);
    };
    s.onerror = () => {
      mermaid = null;
      no(Error('The diagram tool did not load'));
    };
    document.head.append(s);
  }));
let queue = Promise.resolve(),
  lastGood = {}; // stays in view while the text of a diagram is being changed
function diagrams() {
  for (const el of page.querySelectorAll('.diagram:not([data-done])')) {
    const src = el.dataset.mmd;
    el.dataset.done = 1;
    const show = (r) => {
      if (r.svg) el.innerHTML = r.svg;
      else {
        el.innerHTML = '<p class="bad"></p>' + (el.dataset.file && lastGood.file === el.dataset.file ? lastGood.svg : '');
        el.firstChild.textContent = r.error;
      }
      if (r.svg && el.dataset.file) lastGood = { file: el.dataset.file, svg: r.svg };
    };
    if (drawn.has(src)) {
      show(drawn.get(src));
      continue;
    }
    if (el.dataset.file && lastGood.file === el.dataset.file) el.innerHTML = lastGood.svg;
    else el.textContent = 'Drawing the diagram';
    queue = queue.then(async () => {
      if (!drawn.has(src)) {
        if (!el.isConnected) return; // typed over already
        let r;
        const id = 'mmd' + ++mid;
        try {
          const m = await loadMermaid();
          r = { svg: (await m.render(id, src)).svg };
        } catch (e) {
          r = {
            error:
              'Diagram problem: ' +
              String(e?.message ?? e)
                .split('\n')
                .slice(0, 2)
                .join(' '),
          };
        }
        document.getElementById('d' + id)?.remove();
        if (mermaid) drawn.set(src, r);
        show(r);
      } else show(drawn.get(src));
    });
  }
}

/* ---------- preview ---------- */
let shown = [],
  seen = '', // the file the right pane shows
  bibKey,
  bib = {};

/** A LaTeX file that is part of a paper is shown in that paper. Everything else is shown by itself. */
function whole(name) {
  const isPaper = (f) => /\\begin\{document\}/.test(f.text);
  if (extOf(name) !== 'tex' || isPaper(files.get(name))) return name;
  const uses = (f, found = new Set()) => {
    for (const [, part] of f.text.matchAll(/^[^%\n]*?\\(?:input|include)\s*\{([^}]*)\}/gm)) {
      const g = findFile(files, part, ['.tex']);
      if (g?.text !== undefined && !found.has(g.name)) uses(g, found.add(g.name));
    }
    return found;
  };
  return [...files.values()].find((f) => extOf(f.name) === 'tex' && isPaper(f) && uses(f).has(name))?.name ?? name;
}

/** The rendered form of any file: a list of blocks, each knowing which part of the text it came from. */
function rendered(f) {
  const one = (html) => ({ blocks: [{ start: -1, html }] }),
    kind = extOf(f.name);
  if (DRAFT.test(f.name)) return render(f.text, kind, files, bib, { style });
  if (kind === 'mmd') return one(f.text.trim() ? `<div class="diagram" data-file="${esc(f.name)}" data-mmd="${esc(f.text)}"></div>` : '');
  if (kind === 'bib')
    return {
      blocks: Object.values(parseBib(f.text)).map((e) => ({
        start: e.start,
        end: e.end,
        html: `<div class="entry">${fullEntry(e)}<br><code>${esc(e.key)}</code></div>`,
      })),
    };
  if (kind === 'csv') return one(f.text.trim() && table(f.text));
  if (TYPES[kind]) {
    const image = f.url ? `<img class="whole" src="${f.url}" alt="${esc(f.name)}">` : '';
    if (f.slip) return one(`<p class="bad">This SVG has a mistake: ${esc(f.slip)}</p>${image}`);
    return one(image || `<p class="empty">${f.failed ? 'This file could not be opened.' : 'Loading'}</p>`);
  }
  return one(`<p class="empty">A .${esc(kind)} file has no rendered form.</p>`);
}
const ROWS = 500;
function table(text) {
  const rows = [[]];
  // One cell at a time: quoted or plain, then what ends it.
  const cell = /(?:"((?:[^"]|"")*)"?|([^,\n]*))[^,\n]*(,|\n|$)/y;
  for (const body = text.trimEnd(); rows.length <= ROWS;) {
    const [, quoted, bare, ending] = cell.exec(body);
    rows.at(-1).push(quoted?.replaceAll('""', '"') ?? bare);
    if (!ending) break;
    if (ending === '\n') rows.push([]);
  }
  const cut = rows.length > ROWS;
  const row = (cells, tag) => `<tr>${cells.map((c) => `<${tag}>${esc(c)}</${tag}>`).join('')}</tr>`;
  const [first, ...others] = rows.slice(0, ROWS);
  const html = row(first, 'th') + others.map((r) => row(r, 'td')).join('');
  return `<div class="scroll"><table>${html}</table></div>${cut ? `<p class="empty">Only the first ${ROWS} rows are shown.</p>` : ''}`;
}

function draw() {
  for (const f of files.values()) vector(f);
  if (DRAFT.test(open)) main = whole(open);
  const f = files.get(open ? (DRAFT.test(open) ? main : open) : main);
  if (seen !== (f?.name ?? '')) {
    seen = f?.name ?? '';
    shown = [];
    $('scroll').scrollTop = 0;
  }
  $('style').hidden = !DRAFT.test(seen);
  if (!f) {
    page.innerHTML = `<p class="empty">${project ? 'Notes appear here as you write them. Choose New file to start one.' : 'Add or create a .tex or .md file to see it here.'}</p>`;
    shown = [];
    $('state').textContent = '';
    $('issues').hidden = true;
    last = null;
    menus();
    return;
  }
  const b = [...files.values()]
    .filter((x) => extOf(x.name) === 'bib')
    .map((x) => x.text)
    .join('\n');
  if (b !== bibKey) {
    bibKey = b;
    bib = parseBib(b);
  }
  let r;
  const t = performance.now();
  try {
    r = { labels: {}, problems: [], missing: [], lost: [], ...rendered(f) };
  } catch (e) {
    console.error(e);
    $('state').textContent = 'The preview could not read this version. It still shows the last one.';
    return;
  }
  const ms = performance.now() - t;
  if (!shown.length) page.textContent = '';
  r.blocks = r.blocks.filter((x) => x.html);
  const next = r.blocks.map((x) => x.html);
  let a = 0;
  while (a < shown.length && a < next.length && shown[a] === next[a]) a++;
  let z = 0;
  while (z < shown.length - a && z < next.length - a && shown[shown.length - 1 - z] === next[next.length - 1 - z]) z++;
  for (let k = shown.length - z - a; k > 0; k--) page.children[a].remove();
  const ref = page.children[a] ?? null;
  for (let k = a; k < next.length - z; k++) {
    const d = document.createElement('div');
    d.innerHTML = next[k];
    page.insertBefore(d, ref);
  }
  shown = next;
  last = r;
  if (!next.length) page.innerHTML = '<p class="empty">Nothing to show yet. Start writing.</p>';
  diagrams();
  if (DRAFT.test(seen)) {
    const words = page.innerText.split(/\s+/).filter((w) => /\p{L}/u.test(w)).length;
    $('state').textContent = `${seen}: ${words.toLocaleString()} words, updated in ${ms < 1 ? 'under 1' : Math.round(ms)} ms`;
  } else $('state').textContent = seen;
  const n = r.problems.length + r.missing.length + r.lost.length;
  $('issues').hidden = !n;
  if (n) $('issues').textContent = `${n} ${n === 1 ? 'thing' : 'things'} to look at`;
  menus();
  mark();
}
let frame = 0;
const soon = () => {
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(draw);
};
function menus() {
  const fill = (el, first, list) => {
    const h = `<option value="">${first}</option>` + list.map(([v, t]) => `<option value="${esc(v)}">${esc(t)}</option>`).join('');
    if (el.dataset.h !== h) {
      el.dataset.h = h;
      el.innerHTML = h;
    }
  };
  fill(
    $('cite'),
    'Cite',
    Object.values(bib).map((e) => [e.key, describe(e)]),
  );
  fill(
    $('refto'),
    'Refer to',
    Object.entries(last?.labels ?? {}).map(([k, v]) => [
      k,
      `${v.word ?? { figure: 'Figure', table: 'Table', heading: 'Section', eq: 'Equation' }[v.kind] ?? ''} ${v.no ?? ''} (${k})`,
    ]),
  );
}
let at = 0;
$('issues').onclick = () => {
  const spots = [...page.querySelectorAll('.source,.bad')];
  if (!spots.length) return;
  setView('read');
  const el = spots[at++ % spots.length];
  el.scrollIntoView({ block: 'center' });
  flash(el);
};
const flash = (el) => {
  el.classList.remove('flash');
  void el.offsetWidth;
  el.classList.add('flash');
};

// The block being edited is marked, and kept in sight.
function mark(scroll) {
  page.querySelector('.now')?.classList.remove('now');
  if (open !== seen || !last) return;
  const pos = view.state.selection.main.head;
  let i = -1;
  last.blocks.forEach((b, k) => {
    if (b.start >= 0 && b.key !== 'front' && b.start <= pos) i = k;
  });
  const el = page.children[i];
  if (!el || !view.hasFocus) return;
  el.classList.add('now');
  if (scroll) {
    const box = $('scroll').getBoundingClientRect(),
      r = el.getBoundingClientRect();
    if (r.bottom < box.top + 40 || r.top > box.bottom - 40) $('scroll').scrollTop += r.top - box.top - box.height / 3;
  }
}
page.addEventListener('click', (e) => {
  const a = e.target.closest('a');
  if (a) {
    if (a.dataset.to) {
      e.preventDefault();
      const t = document.getElementById(a.dataset.to);
      if (t) {
        t.scrollIntoView({ block: 'center' });
        flash(t);
      }
    }
    return;
  }
  if (String(getSelection())) return;
  const d = [...page.children].find((x) => x.contains(e.target)),
    b = last?.blocks[[...page.children].indexOf(d)];
  if (b && b.start >= 0 && WIDE.matches) {
    if (open !== seen) openFile(seen);
    view.dispatch({
      selection: { anchor: Math.min(b.start, view.state.doc.length) },
      effects: EditorView.scrollIntoView(Math.min(b.start, view.state.doc.length), { y: 'center' }),
    });
    view.focus();
  }
});

/* ---------- editor ---------- */
const look = EditorView.theme({
  '&': { color: 'var(--ink)', backgroundColor: 'var(--edit)' },
  '.cm-content': { caretColor: 'var(--ink)', padding: '14px 0' },
  '&.cm-focused .cm-cursor': { borderLeftColor: 'var(--ink)' },
  '.cm-gutters': { backgroundColor: 'var(--edit)', color: 'var(--soft)', border: 'none' },
  '.cm-activeLine,.cm-activeLineGutter': { backgroundColor: 'light-dark(#e8eff566,#1c262f88)' },
  '&.cm-focused>.cm-scroller>.cm-selectionLayer .cm-selectionBackground,.cm-selectionBackground': { backgroundColor: 'light-dark(#bcd8f2,#27507a)!important' },
  '.cm-panels,.cm-tooltip': { backgroundColor: 'var(--paper)', color: 'var(--ink)' },
  '.cm-tooltip-autocomplete ul li[aria-selected]': { backgroundColor: 'var(--bar)', color: '#fff' },
});
const colours = syntaxHighlighting(
  HighlightStyle.define([
    { tag: [tags.keyword, tags.tagName, tags.heading], color: 'var(--link)' },
    { tag: tags.heading, fontWeight: '600' },
    { tag: tags.comment, color: 'var(--soft)', fontStyle: 'italic' },
    { tag: [tags.atom, tags.string, tags.number], color: 'light-dark(#8a4a00,#f0b36b)' },
    { tag: tags.strong, fontWeight: '700' },
    { tag: tags.emphasis, fontStyle: 'italic' },
    { tag: [tags.link, tags.url], color: 'var(--link)' },
  ]),
);
const lang = (n) =>
  extOf(n) === 'svg' ? StreamLanguage.define(xml) : /\.(tex|sty|cls|bib)$/i.test(n) ? StreamLanguage.define(stex) : extOf(n) === 'md' ? markdown() : [];
function complete(c) {
  const m = c.matchBefore(/(\\(?:cite[a-z]*|parencite|textcite|(?:eq|c|C|auto)?ref)\s*(?:\[[^\]]*\])*\{[^}]*|@[\w-]*|\]\(#[^)]*)$/);
  if (!m) return null;
  const cite = /^\\(cite|parencite|textcite)|^@/.test(m.text),
    from = c.pos - /[^{,\s@#]*$/.exec(m.text)[0].length;
  return {
    from,
    options: cite
      ? Object.values(bib).map((e) => ({ label: e.key, detail: describe(e) }))
      : Object.entries(last?.labels ?? {}).map(([k, v]) => ({ label: k, detail: String(v.no ?? '') })),
  };
}
let loading = false;
const changed = EditorView.updateListener.of((u) => {
  if (u.docChanged && !loading) {
    files.get(open).text = u.state.doc.toString();
    later();
    soon();
  }
  if (u.selectionSet && !u.docChanged) mark(true);
});
const makeState = (f) =>
  EditorState.create({
    doc: f.text,
    extensions: [
      // Before the basic setup, which has another use for Mod-i.
      keymap.of([
        { key: 'Mod-b', run: () => emphasise('bold') },
        { key: 'Mod-i', run: () => emphasise('italic') },
      ]),
      basicSetup,
      keymap.of([indentWithTab]),
      EditorView.lineWrapping,
      lang(f.name),
      look,
      colours,
      autocompletion({ override: [complete] }),
      changed,
      EditorView.contentAttributes.of({ 'aria-label': f.name, spellcheck: String(DRAFT.test(f.name)) }),
      EditorView.domEventHandlers({
        paste: (e) => {
          const img = [...e.clipboardData.files].filter((x) => x.type.startsWith('image/'));
          if (!img.length) return false;
          e.preventDefault();
          addFiles(img, true);
          return true;
        },
      }),
    ],
  });
const view = new EditorView({ parent: $('cm') }),
  states = new Map(); // each file keeps its own undo history

function openFile(name) {
  const f = files.get(name);
  if (!f) {
    showFile();
    draw();
    return;
  }
  if (open && files.get(open)?.text !== undefined && open !== name) states.set(open, view.state);
  open = name;
  showFile();
  draw();
  later();
}
function showFile() {
  const f = files.get(open),
    txt = f?.text !== undefined;
  $('cm').hidden = !txt;
  $('asset').hidden = txt;
  $('ins').hidden = $('cite').hidden = $('refto').hidden = !DRAFT.test(open);
  $('nofile').hidden = !!f;
  if (!f) $('asset').hidden = true;
  if (txt) {
    loading = true;
    view.setState(states.get(open)?.doc.toString() === f.text ? states.get(open) : makeState(f));
    loading = false;
  } else if (f) facts(f);
  $('remove').hidden = !f;
  list();
}
/** Stands in for the raw text of a file that has none. */
function facts(f) {
  const size = f.blob.size < 1e6 ? Math.ceil(f.blob.size / 1000).toLocaleString() + ' KB' : (f.blob.size / 1e6).toFixed(1) + ' MB';
  $('asset').innerHTML =
    `<b>${esc(f.name)}</b><p>${size}${f.pages > 1 ? `, ${f.pages} pages. The first is shown` : ''}</p><p>This file is not text, so it cannot be edited here.</p>`;
}
$('remove').onclick = () => remove(open);
function list() {
  const had = $('files').contains(document.activeElement);
  $('files').innerHTML = [...files.values()]
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    .map((f) => `<button data-f="${esc(f.name)}" aria-current="${f.name === open}" class="${f.text === undefined ? 'asset' : ''}">${esc(f.name)}</button>`)
    .join('');
  const current = $('files').querySelector('[aria-current=true]');
  if (had) current?.focus();
  current?.scrollIntoView({ block: 'nearest' });
}
$('files').onclick = (e) => {
  const b = e.target.closest('button');
  if (b) {
    openFile(b.dataset.f);
    setView(files.get(open).text === undefined ? 'read' : 'write');
  }
};
async function remove(name) {
  if (!(await ask('Remove ' + name + '?', base.has(name) ? 'Earlier versions still have it.' : 'It was never saved, so this cannot be undone.', 'Remove')))
    return;
  const f = files.get(name);
  if (f?.url) URL.revokeObjectURL(f.url);
  files.delete(name);
  states.delete(name);
  if (main === name) main = firstDraft();
  open = '';
  openFile(main || files.keys().next().value);
  later();
}

/* ---------- toolbar ---------- */
let sample = null; // the text as it was when "bold" or "italic" was put in as a stand-in, still selected
/** Makes the selected text bold or italic, or stops it being so. */
function emphasise(what) {
  if (!DRAFT.test(open)) return false;
  const { state } = view,
    { from, to } = state.selection.main;
  const apply = (e) => {
    view.dispatch({
      changes: { from: e.from, to: e.to, insert: e.insert },
      selection: { anchor: e.anchor, head: e.head },
      scrollIntoView: true,
      userEvent: 'input',
    });
    view.focus();
    return true;
  };
  if (sample?.what === what && sample.doc === state.doc && sample.from === from && sample.to === to)
    return apply({ from: sample.start, to: sample.end, insert: '', anchor: sample.start, head: sample.start });
  const edit = toggle(state.doc.toString(), from, to, what, extOf(open) === 'md');
  if (edit === 'insert') {
    insert(what);
    const s = view.state.selection.main;
    sample = { what, doc: view.state.doc, from: s.from, to: s.to, start: from, end: from + view.state.doc.length - state.doc.length };
  } else if (edit) apply(edit);
  view.focus();
  return true;
}
function insert(what, value) {
  const md = extOf(open) === 'md',
    { from, to } = view.state.selection.main,
    sel = view.state.sliceDoc(from, to),
    put = (a, b = '', ph = '') => {
      const mid = sel || ph;
      view.dispatch({
        changes: { from, to, insert: a + mid + b },
        selection: { anchor: from + a.length, head: from + a.length + mid.length },
        scrollIntoView: true,
        userEvent: 'input',
      });
      view.focus();
      return true;
    };
  if (!DRAFT.test(open)) return false;
  const bare = view.state.doc.lineAt(from).text.trim() ? '\n\n' : '',
    img = [...files.values()].find((f) => TYPES[extOf(f.name)])?.name ?? 'picture.png',
    tick = '```';
  const n = (k) => {
    let i = 1;
    while (last?.labels[`${k}${i}`]) i++;
    return `${k}${i}`;
  };
  switch (what) {
    case 'bold':
      return md ? put('**', '**', 'bold') : put('\\textbf{', '}', 'bold');
    case 'italic':
      return md ? put('*', '*', 'italic') : put('\\emph{', '}', 'italic');
    case 'heading':
      return md ? put(bare + '# ', '\n\n', 'Heading') : put(bare + '\\section{', '}\n\n', 'Heading');
    case 'list':
      return md ? put(bare + '- ', '\n- \n', 'First point') : put(bare + '\\begin{itemize}\n  \\item ', '\n  \\item \n\\end{itemize}\n', 'First point');
    case 'equation': {
      const l = n('eq-');
      return md ? put(bare + '$$\n', `\n$$ (${l})\n`, 'E = mc^2') : put(bare + `\\begin{equation}\\label{${l}}\n  `, '\n\\end{equation}\n', 'E = mc^2');
    }
    case 'figure': {
      const l = n('fig-'),
        p = value ?? img;
      return md
        ? put(bare + `:::{figure} ${p}\n:name: ${l}\n`, '\n:::\n', 'What the figure shows.')
        : put(
            bare + `\\begin{figure}\n  \\centering\n  \\includegraphics[width=0.8\\linewidth]{${p}}\n  \\caption{`,
            `}\n  \\label{${l}}\n\\end{figure}\n`,
            'What the figure shows.',
          );
    }
    case 'table': {
      const l = n('tab-');
      return md
        ? put(bare + '| ', ' | Value |\n| :-- | --: |\n| First | 1 |\n| Second | 2 |\n', 'Quantity')
        : put(
            bare + '\\begin{table}\n  \\centering\n  \\caption{',
            `}\\label{${l}}\n  \\begin{tabular}{lr}\n    \\toprule\n    Quantity & Value \\\\\n    \\midrule\n    First & 1 \\\\\n    Second & 2 \\\\\n    \\bottomrule\n  \\end{tabular}\n\\end{table}\n`,
            'What the table shows.',
          );
    }
    case 'diagram': {
      if (md) return put(bare + tick + 'mermaid\nflowchart LR\n  ', '\n' + tick + '\n', 'A[Start] --> B[Finish]');
      let i = 1;
      while (files.has(`diagram${i}.mmd`)) i++;
      const name = `diagram${i}.mmd`;
      files.set(name, { name, text: 'flowchart LR\n  A[Start] --> B[Finish]\n' });
      list();
      return insert('figure', name);
    }
    case 'cite':
      return put(md ? `[@${value}]` : `\\cite{${value}}`);
    case 'refto':
      return put(md ? `[](#${value})` : last?.labels[value]?.kind === 'eq' ? `\\eqref{${value}}` : `\\ref{${value}}`);
  }
}
$('ins').onclick = (e) => {
  const b = e.target.closest('button');
  const what = b?.dataset.ins;
  if (what === 'bold' || what === 'italic') emphasise(what);
  else if (what) insert(what);
};
for (const id of ['cite', 'refto'])
  $(id).onchange = (e) => {
    const v = e.target.value;
    e.target.value = '';
    if (v) {
      const p = view.state.selection.main;
      view.dispatch({ selection: { anchor: p.head } });
      insert(id, v);
    }
  };
$('style').onchange = (e) => {
  style = e.target.value;
  draw();
  later();
};
/* A narrow screen shows one of these at a time, with a button at each edge for its neighbour. */
const VIEWS = ['files', 'write', 'read'],
  NAMES = { files: 'Files', write: 'Editor', read: 'Preview' };
function setView(v) {
  document.body.dataset.view = v;
  const at = VIEWS.indexOf(v);
  for (const [button, to] of [
    ['left', VIEWS[at - 1]],
    ['right', VIEWS[at + 1]],
  ]) {
    $(button).textContent = NAMES[to] ?? '';
    $(button).disabled = !to;
    $(button).onclick = () => setView(to);
  }
  if (v === 'files') $('files').querySelector('[aria-current=true]')?.scrollIntoView({ block: 'center' });
}
setView('write');

/* ---------- files in and out ---------- */
const tidyName = (n) =>
  n
    .split('/')
    .pop()
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}_ .()+,=-]/gu, '-')
    .replace(/^[^\p{L}\p{N}_]+|[. ]+$/gu, '') || 'file';
async function addFiles(given, place) {
  const added = [];
  for (const x of given) {
    let name = tidyName(x.name || 'picture.png');
    if (place) {
      const e = extOf(name);
      let i = 1;
      while (files.has(`pasted${i}.${e}`)) i++;
      name = `pasted${i}.${e}`;
    }
    if (files.has(name) && !(await ask('Replace ' + name + '?', 'This project already has a file with that name.', 'Replace'))) continue;
    if (files.get(name)?.url) URL.revokeObjectURL(files.get(name).url);
    states.delete(name);
    files.set(name, TEXT.test(name) ? { name, text: (await x.text()).replace(/\r\n?/g, '\n') } : { name, blob: x, oid: localOid() });
    added.push(name);
  }
  if (!added.length) return;
  for (const n of added) picture(files.get(n));
  if (place) {
    list();
    insert('figure', added[0]);
  } else {
    const d = added.find((n) => extOf(n) === 'tex' && /\\begin\{document\}/.test(files.get(n).text)) ?? added.find((n) => DRAFT.test(n));
    if (d) openFile(d);
    else if (added.includes(open) || !open) openFile(added[0]);
  }
  list();
  draw();
  later();
}
$('add').onclick = () => $('pick').click();
$('pick').onchange = (e) => {
  addFiles([...e.target.files]);
  e.target.value = '';
};
let over = 0;
addEventListener('dragenter', (e) => {
  if (e.dataTransfer?.types.includes('Files')) {
    over++;
    $('drop').hidden = false;
  }
});
addEventListener('dragleave', () => {
  if (over && !--over) $('drop').hidden = true;
});
addEventListener('dragover', (e) => {
  if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
});
addEventListener(
  'drop',
  (e) => {
    if (e.dataTransfer?.files.length) {
      e.preventDefault();
      e.stopPropagation();
      addFiles([...e.dataTransfer.files]);
    }
    over = 0;
    $('drop').hidden = true;
  },
  true,
);
$('new').onclick = () => {
  $('nerr').textContent = '';
  $('fname').value = project ? new Date().toLocaleDateString('sv') + '.md' : 'untitled.md';
  $('name').showModal();
  $('fname').select();
};
$('name').querySelector('form').onsubmit = (e) => {
  if (e.submitter?.value !== 'yes') return;
  const n = $('fname').value.trim();
  const err = !/^[\p{L}\p{N}_][\p{L}\p{N}_ .()+,=-]*\.(tex|md|bib|mmd)$/iu.test(n)
    ? 'Use letters, numbers and one of those endings.'
    : files.has(n)
      ? 'That name is taken.'
      : '';
  if (err) {
    e.preventDefault();
    $('nerr').textContent = err;
    return;
  }
  files.set(n, {
    name: n,
    text: {
      tex: '\\documentclass{article}\n\\title{Untitled}\n\\author{Your name}\n\\begin{document}\n\\maketitle\n\n\\section{Introduction}\n\n\n\\bibliography{refs}\n\\end{document}\n',
      md: project
        ? `# ${/^\d{4}-\d\d-\d\d\.md$/.test(n) ? new Date().toLocaleDateString(undefined, { dateStyle: 'long' }) : n.replace(/\.md$/i, '')}\n\n`
        : '---\ntitle: Untitled\nauthors: Your name\n---\n\n',
      bib: '',
      mmd: 'flowchart LR\n  A[Start] --> B[Finish]\n',
    }[extOf(n)],
  });
  openFile(n);
  setView('write');
  $('name').addEventListener(
    'close',
    () => {
      view.focus();
      view.dispatch({ selection: { anchor: view.state.doc.length } });
    },
    { once: true },
  ); // closing gives the focus back to the button first
};
$('fname').onkeydown = (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    $('name').querySelector('.go').click();
  }
};
function ask(title, text, yes) {
  const d = $('ask');
  d.querySelector('h2').textContent = title;
  d.querySelector('p').textContent = text;
  d.querySelector('.go').textContent = yes;
  d.returnValue = 'no';
  d.showModal();
  return new Promise((ok) => d.addEventListener('close', () => ok(d.returnValue === 'yes'), { once: true }));
}

/* ---------- versions ---------- */
$('choose').onclick = () => save(true);
addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's') {
    e.preventDefault(); // saving is automatic, but the habit does no harm
    if (!document.querySelector('dialog[open]')) save(true);
  }
});
const say = (text) => ask('That did not work', text, 'OK');
const saveFirst = async () => {
  if (!(await save(true))) throw Error(trouble);
};
/** Waits for its turn, and leaves a failure to the caller instead of showing it beside the save state. */
const exchange = async (job) => {
  let failure;
  await serially(() => job().catch((e) => (failure = e)));
  if (failure) throw failure;
};
/** Replaces the working files with those of another checkpoint. */
async function change(to, leaving) {
  await saveFirst();
  await exchange(async () => {
    const sent = stamps(files.values());
    await call('POST', `/items/${id}/switch`, { base: head, to, ...leaving });
    await adopt(sent);
    savedAt = new Date().toISOString();
    unrecorded = false;
  });
}
$('latest').onclick = () => change(earlier.latest, {}).catch((e) => say(e.message));
$('history').onclick = async () => {
  try {
    await saveFirst();
    await showCheckpoints(id, {
      async record(note) {
        await saveFirst();
        await exchange(async () => {
          await call('POST', `/items/${id}/checkpoint`, { note });
          unrecorded = false;
          earlier = null;
        });
      },
      change,
    });
  } catch (e) {
    say(e.message);
  }
};
$('download').onclick = async () => {
  if (!(await save(true))) return say(trouble);
  location.href = `/api/items/${id}/download`;
};

/* ---------- start ---------- */
const stop = (text) => {
  document.body.dataset.stopped = '';
  $('stopped').hidden = false;
  $('stopped').querySelector('p').textContent = text;
};

// Two tabs editing the same paper in one browser would overwrite each other's kept copy.
async function onlyTab() {
  for (let i = 0; i < 6; i++) {
    const got = await new Promise((ok) =>
      navigator.locks.request(id, { ifAvailable: true }, (lock) => {
        ok(!!lock);
        return lock && new Promise(() => {});
      }),
    );
    if (got) return true;
    await new Promise((ok) => setTimeout(ok, 200)); // a page that is reloading lets go a moment later
  }
  return false;
}

async function start() {
  if (!(await onlyTab())) return stop('This is already open in another tab. Close that tab, then reload this page.');
  const kept = await remembered().catch((e) => {
    console.error(e);
    keeps = false;
  });
  let fresh;
  try {
    fresh = await call('GET', `/items/${id}`);
  } catch (e) {
    if (!kept || !(e instanceof Unreachable)) return stop(e.message);
    trouble = 'The server cannot be reached.';
  }
  const keptBase = kept?.base,
    unsaved = kept && (kept.unconfirmed || kept.files.length !== keptBase.size || kept.files.some((f) => keptBase.get(f.name) !== stamp(f)));
  if (unsaved || !fresh) ({ title, head, base, savedAt, unconfirmed } = kept);
  else {
    ({ title, head } = fresh);
    base = stamps(fresh.files);
    savedAt = fresh.saved;
  }
  unrecorded = fresh?.unrecorded ?? kept.unrecorded ?? false;
  earlier = fresh ? fresh.earlier : (kept.earlier ?? null);
  const list =
    unsaved || !fresh
      ? kept.files
      : await Promise.all(
          fresh.files.map(async (f) =>
            f.text !== undefined ? f : { ...f, blob: kept?.files.find((k) => k.oid === f.oid)?.blob ?? (await fetchFile(id, f.name, head)) },
          ),
        );
  // An SVG kept by an earlier build was not treated as text.
  for (const f of list) {
    if (f.text !== undefined || !TEXT.test(f.name)) continue;
    f.text = await f.blob.text();
    for (const known of [base, unconfirmed?.sent]) if (known?.get(f.name) === f.oid) known.set(f.name, f.text);
    f.blob = f.oid = undefined;
  }
  files = new Map(list.map((f) => [f.name, { name: f.name, text: f.text, blob: f.blob, oid: f.oid }]));
  document.title = title;
  $('title').textContent = title + (project ? ': notes and files' : '');
  style = kept?.style ?? 'numbers';
  $('style').value = style;
  main = files.has(kept?.main) ? kept.main : firstDraft();
  page.textContent = '';
  openFile(files.has(kept?.open) ? kept.open : main || files.keys().next().value);
  for (const f of files.values()) picture(f);
  document.body.dataset.ready = '';
  later();
}
start().catch((e) => {
  console.error(e);
  stop(e.message);
});
