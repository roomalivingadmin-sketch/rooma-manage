// 只供本機開發：照片存在 .dev-storage，不連 Supabase
import { serve } from '@hono/node-server';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { makeApp } from './app.ts';
import { stores } from './storage.ts';
import type { Store } from './storage.ts';

export const diskStore = (dir: string): Store => ({
  async put(k, d) { await mkdir(dirname(join(dir, k)), { recursive: true }); await writeFile(join(dir, k), d); },
  get: k => readFile(join(dir, k)).then(b => new Uint8Array(b), () => null),
  del: k => rm(join(dir, k), { force: true }),
});
export function startLocal(port: number, dir: string) {
  if (process.env.APP_ENV !== 'development') throw new Error('node.ts 只供 APP_ENV=development');
  stores.main = diskStore(join(dir, 'files')); stores.backup = diskStore(join(dir, 'backup'));
  return serve({ fetch: makeApp('/api').fetch, port });
}
if (process.argv[1]?.endsWith('node.ts')) startLocal(8787, '.dev-storage');
