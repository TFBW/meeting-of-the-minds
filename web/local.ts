// Keeps every keystroke in this browser, so that a closed tab or a lost connection costs nothing.
let opening: Promise<IDBDatabase> | undefined;
const database = () =>
  (opening ??= new Promise((ok, no) => {
    const request = indexedDB.open('meeting-of-the-minds', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('items');
    request.onsuccess = () => ok(request.result);
    request.onerror = () => no(request.error);
  }));

async function using<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await database();
  return new Promise((ok, no) => {
    const work = db.transaction('items', mode);
    const request = run(work.objectStore('items'));
    work.oncomplete = () => ok(request.result);
    work.onerror = work.onabort = () => no(work.error);
  });
}
export const recall = (id: string) => using('readonly', (s) => s.get(id));
export const keep = (id: string, value: unknown) => using('readwrite', (s) => s.put(value, id));
