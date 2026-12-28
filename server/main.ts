import { join, resolve } from 'node:path';
import { serve } from './http.ts';
import { Store } from './store.ts';

const root = resolve(import.meta.dirname, '..');
const port = Number(process.env.PORT ?? 4321);
const data = resolve(process.env.DATA ?? join(root, 'data'));

try {
  const store = new Store(data);
  await store.open();
  serve(store, join(root, 'dist'))
    .on('error', (e: NodeJS.ErrnoException) => {
      console.error(e.code === 'EADDRINUSE' ? `Port ${port} is in use. Try: PORT=${port + 1} npm start` : e);
      process.exit(1);
    })
    .listen(port, '127.0.0.1', () => console.log(`Open http://localhost:${port} in your browser.\nYour work is kept in ${data}`));
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
