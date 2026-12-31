import postgres from 'postgres';
import { readdirSync, readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const ADMIN = process.env.TEST_PG ?? 'postgres://rooma_dev:dev@127.0.0.1:5432';
export async function freshDb(name: string) {
  const a = postgres(ADMIN + '/postgres', { onnotice: () => {} });
  await a.unsafe(`drop database if exists ${name} with (force)`); await a.unsafe(`create database ${name}`); await a.end();
  const url = `${ADMIN}/${name}`, s = postgres(url, { onnotice: () => {} });
  const dir = new URL('../../supabase/migrations/', import.meta.url);
  for (const f of readdirSync(dir).sort()) if (!/cron/.test(f)) await s.unsafe(readFileSync(new URL(f, dir), 'utf8'));
  await s.end();
  return url;
}
export async function boot(name: string) {
  Object.assign(process.env, { APP_ENV: 'development', DATABASE_URL: await freshDb(name), APP_URL: 'https://app.test', ALLOWED_ORIGINS: 'https://app.test',
    DATA_KEY: Buffer.alloc(32, 7).toString('base64'), CRON_SECRET: 'x'.repeat(40) });
  const { makeApp } = await import('../src/app.ts'), core = await import('../src/core.ts'), { stores } = await import('../src/storage.ts'), money = await import('../src/money.ts'), units = await import('../src/units.ts');
  const mem = () => { const m = new Map<string, Uint8Array>(); return { m, async put(k: string, d: Uint8Array) { m.set(k, d); }, async get(k: string) { return m.get(k) ?? null; }, async del(k: string) { m.delete(k); }, async signPut(k: string) { return 'mem:' + k; }, async signGet(k: string) { return 'mem:' + k; } }; };
  const main = mem(), backup = mem(), second = mem();
  stores.main = main; stores.backup = backup; stores.second = second;
  const app = makeApp('/api');
  const call = async (tok: string | null, method: string, path: string, body?: any, status = 200) => {
    const raw = body instanceof Uint8Array;
    const r = await app.request('/api' + path, { method, headers: { ...(tok ? { authorization: 'Bearer ' + tok } : {}), ...(body && !raw ? { 'content-type': 'application/json' } : {}) }, body: body ? (raw ? body as any : JSON.stringify(body)) : undefined });
    const ct = r.headers.get('content-type') ?? '';
    const out: any = ct.includes('json') ? await r.json() : new Uint8Array(await r.arrayBuffer());
    assert.equal(r.status, status, `${method} ${path} → ${r.status} ${JSON.stringify(out).slice(0, 300)}`);
    return out;
  };
  const linkToken = (s: string) => /token=([0-9a-f]{64})/.exec(s)![1];
  /** 测试用：每个代号有固定、不重复的电话 */
  const phones = new Map<string, string>(), ph = (who: string) => phones.get(who) ?? (phones.set(who, '012-345 ' + String(1000 + phones.size)), phones.get(who)!);
  const login = async (who: string) => (await call(null, 'POST', '/auth/login', { phone: ph(who), password: PW })).token as string;
  const PW = 'Correct-horse-9';
  const admin = async () => {
    const [{ l }] = await core.db()`select bootstrap_admin('boss@test.my', 'https://app.test') l`;
    return (await call(null, 'POST', '/auth/set-password', { token: linkToken(l), password: PW, name: 'Boss', phone: ph('boss@test.my'), lang: 'zh' })).token as string;
  };
  const owner = async (mail: string, a: string, plan = 'M12', code = '') => {
    const { link } = await call(a, 'POST', '/users/invite', { role: 'owner' });
    const r = await call(null, 'POST', '/auth/set-password', { token: linkToken(link), password: PW, name: mail.split('@')[0], phone: ph(mail), lang: 'zh', plan, referral_code: code });
    return { tok: r.token as string, id: r.user.id as string, code: r.user.referral_code as string };
  };
  const tech = async (mail: string, a: string) => {
    const { link } = await call(a, 'POST', '/users/invite', { name: mail.split('@')[0], role: 'technician' });
    const r = await call(null, 'POST', '/auth/set-password', { token: linkToken(link), password: PW, name: mail.split('@')[0], phone: ph(mail), lang: 'ms' });
    return { tok: r.token as string, id: r.user.id as string };
  };
  let n = 0;
  const jpg = () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new TextEncoder().encode('test photo ' + n++)]);
  const photo = async (tok: string, kind: string) => (await call(tok, 'POST', '/files?kind=' + kind, jpg())).id as string;
  const today = async () => core.today(core.db());
  const unit = async (tok: string, o: any = {}) => call(tok, 'POST', '/units', { name: 'A-01', address: 'Jalan Test 1, Johor Bahru', area: 'Danga Bay', postcode: '80200', contacts: [{ name: 'Ali', phone: '0111' }], access: 'PIN 4321#', plan: 'M12', start_date: await today(), ...o });
  const ticket = async (tok: string, unit_id: string, o: any = {}) => call(tok, 'POST', '/tickets', { unit_id, location: '厨房', description: '漏水', contact_name: 'Ali', contact_phone: '0111', file_ids: [await photo(tok, 'issue')], ...o });
  const pay = async (o: string, a: string, bill: string) => {
    await call(o, 'POST', `/bills/${bill}/payments`, { file_ids: [await photo(o, 'receipt')], paid_on: await today() });
    const b = await call(a, 'GET', '/bills/' + bill);
    await call(a, 'POST', `/payments/${b.payments[0].id}/review`, { approve: true, received_sen: b.total_sen, received_on: await today() });
    return b.payments[0].id as string;
  };
  return { app, call, core, stores: { main, backup, second }, money, units, admin, owner, tech, photo, today, unit, ticket, pay, PW, ph, login, linkToken, jpg };
}
export type T = Awaited<ReturnType<typeof boot>>;
