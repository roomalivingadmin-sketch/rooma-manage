import { Hono } from 'hono';
import { ApiError, DEFAULT_ORIGINS, db, env, secret, setting, sha256 } from './core.ts';
import { account, authenticate, publicAuth, users } from './auth.ts';
import { files } from './files.ts';
import { units } from './units.ts';
import { autoDispatch, tickets } from './tickets.ts';
import { inspect } from './inspect.ts';
import { mediaCheck } from './storage.ts';
import { daily, money } from './money.ts';
import { admin } from './admin.ts';
import { office } from './office.ts';
import { zones } from './zones.ts';
import { copyFiles, createBackup, prune } from './backup.ts';

export function makeApp(base = '') {
  const app = base ? new Hono().basePath(base) : new Hono();
  const allowed = () => (env('ALLOWED_ORIGINS') ?? DEFAULT_ORIGINS).split(',').map(s => s.trim()).filter(Boolean);

  app.use('*', async (c, next) => {
    const o = c.req.header('origin') ?? '';
    const h: Record<string, string> = { vary: 'Origin', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };
    if (allowed().includes(o)) h['access-control-allow-origin'] = o;
    if (c.req.method === 'OPTIONS') return c.body(null, 204, { ...h, 'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE', 'access-control-allow-headers': 'authorization,content-type', 'access-control-max-age': '3600' });
    await next();
    for (const [k, v] of Object.entries(h)) c.res.headers.set(k, v);
    if (!c.res.headers.has('cache-control')) c.res.headers.set('cache-control', 'no-store');
  });

  app.onError((e, c) => {
    if (e instanceof ApiError) return c.json({ error: e.code, ...(e.info ?? {}) }, e.status as any);
    const pg = e as any;
    if (pg.code === '23505') return c.json({ error: 'duplicate' }, 409);
    console.error(c.req.method, c.req.path, pg.code ?? '', e.message);   // 不把请求内容写进伺服器纪录
    return c.json({ error: 'server_error' }, 500);
  });
  app.notFound(c => c.json({ error: 'not_found' }, 404));

  app.get('/health', async c => { await db()`select 1`; return c.json({ ok: true }); });

  // 排程：每日工作 + 自动备份。用 CRON_SECRET 验证。
  app.post('/cron', async c => {
    const want = await secret('CRON_SECRET');
    if (want.length < 32 || await sha256(c.req.header('x-cron-secret') ?? '') !== await sha256(want)) throw new ApiError(403, 'forbidden');
    await daily();
    const day = await db()`insert into job_runs(job, day) values ('backup', today()) on conflict do nothing returning day`;
    let backup: string | null = null, pruned = 0;
    if (day.length) {
      try { backup = (await createBackup('auto', null)).id; pruned = await prune(); }
      catch (e) { await db()`delete from job_runs where job = 'backup' and day = today()`; throw e; }   // 失败：下一次排程会重试
    }
    // 每晚 6 点后自动派好明天的单（一天一次；之后管理员的改动不会被盖掉）
    let dispatch: any = null;
    if (new Date(Date.now() + 8 * 3600e3).getUTCHours() >= 18 && await setting(db(), 'auto_dispatch') === true) {
      const [j] = await db()`insert into job_runs(job, day) values ('dispatch', today() + 1) on conflict do nothing returning day`;
      if (j) try { dispatch = await autoDispatch(null, j.day); await db()`update job_runs set result = ${db().json(dispatch)} where job = 'dispatch' and day = ${j.day}`; }
      catch (e) { await db()`delete from job_runs where job = 'dispatch' and day = ${j.day}`; console.error('auto dispatch failed', (e as Error).message); }
    }
    const [m] = await db()`insert into job_runs(job, day) values ('media_check', today()) on conflict do nothing returning day`;
    let media: string | null = null;
    if (m) { media = await mediaCheck(); await db()`update job_runs set result = ${db().json({ media })} where job = 'media_check' and day = today()`; }
    return c.json({ backup, pruned, dispatch, media, files: await copyFiles(25) });
  });

  app.route('/', publicAuth);
  app.get('/public/contact', async c => c.json({ phone: await setting(db(), 'company_phone') }));
  app.get('/public/plans', async c => c.json(await db()`select code, months, monthly_sen, total_sen, billing, trial from plans where active order by trial desc, months desc`));

  const priv = new Hono();
  priv.use('*', authenticate as any);
  priv.use('*', async (_c, next) => { try { await daily(); } catch (e) { console.error('daily job failed', (e as Error).message); } await next(); });
  for (const r of [account, users, files, units, tickets, money, admin, office, zones, inspect]) priv.route('/', r);
  app.route('/', priv);
  return app;
}
