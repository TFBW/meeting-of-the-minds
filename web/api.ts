// Talks to the back end. Every call sends and receives JSON.
export type Passage = string | { mine: string; theirs: string };
export type Clash = { name: string; passages?: Passage[]; mine?: string; theirs?: string };
export type FileData = { name: string; text?: string; oid?: string; size?: number };
export type Item = {
  id: string;
  kind: 'project' | 'paper';
  title: string;
  project?: string;
  head: string;
  saved: string;
  unrecorded: boolean;
  earlier: { note: string; when: string; latest: string } | null;
  files: FileData[];
};
export type Version = { id: string; parents: string[]; when: string; author: string; note: string; files: string[] };
export type FileChange = { name: string; status: 'added' | 'removed' | 'changed'; pieces?: { kind: 'same' | 'added' | 'removed'; text: string }[] };
export type Card = { id: string; title: string; saved: string; files: number };
export type PaperCard = Card & { changed: boolean; checkpoint: string };
export type ProjectCard = Card & { papers: PaperCard[] };

/** The server could not be reached, as opposed to it refusing something. */
export class Unreachable extends Error {}

export async function call<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch('/api' + path, method === 'GET' ? {} : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  } catch {
    throw new Unreachable('The server cannot be reached.');
  }
  const reply = await res.json().catch(() => null);
  if (!res.ok || reply === null) throw new Error(reply?.error ?? 'The server gave an answer that could not be read.');
  return reply;
}

export async function fetchFile(id: string, name: string, version: string): Promise<Blob> {
  const res = await fetch(`/api/items/${id}/file/${encodeURIComponent(name)}?version=${version}`).catch(() => null);
  if (!res?.ok) throw new Unreachable(`${name} could not be loaded.`);
  return res.blob();
}

export const base64 = (blob: Blob) =>
  new Promise<string>((ok, no) => {
    const reader = new FileReader();
    reader.onload = () => ok(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => no(reader.error);
    reader.readAsDataURL(blob);
  });

const SAME_DAY = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const OTHER_DAY = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
export function when(iso: string): string {
  const date = new Date(iso);
  return date.toDateString() === new Date().toDateString() ? `today at ${SAME_DAY.format(date)}` : OTHER_DAY.format(date);
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}
