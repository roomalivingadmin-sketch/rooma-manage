import { ApiError, audit, bad, conflict, db, me, notFound, sha256, tx } from './core.ts';
import type { Sql } from './core.ts';
import { backupStore, mainStore, secondStore } from './storage.ts';
import type { Context } from 'hono';

/** 依外键次序。登入凭证、Email 链接不备份；操作纪录会放进备份档作存档，但还原时不会覆盖现有纪录。 */
export const TABLES = ['users', 'settings', 'plans', 'price_items', 'price_history', 'zones', 'units', 'unit_contacts', 'service_periods', 'referral_rewards', 'tickets', 'visits', 'ticket_items', 'inspection_items', 'approvals',
  'itineraries', 'itinerary_stops', 'bills', 'bill_items', 'payments', 'staff', 'payouts', 'ledger_entries', 'announcements', 'announcement_reads', 'bank_checks', 'bank_matches', 'reminders', 'files'];
/** 后来版本才有的表：旧备份没有也可以还原 */
const LATER = new Set(['zones', 'inspection_items', 'announcements', 'announcement_reads', 'bank_checks', 'bank_matches', 'reminders']);
const FORMAT = 'rooma-manage-backup/1';
const pipe = async (d: Uint8Array, s: any) => new Uint8Array(await new Response(new Blob([d as BlobPart]).stream().pipeThrough(s)).arrayBuffer());
const gzip = (s: string) => pipe(new TextEncoder().encode(s), new CompressionStream('gzip'));

export async function createBackup(kind: 'auto' | 'manual' | 'pre_restore', by: string | null) {
  const text = await db().begin('isolation level repeatable read read only', async (t: any) => {
    const parts: string[] = [];
    for (const n of [...TABLES, 'audit_logs']) parts.push(`${JSON.stringify(n)}:${(await t`select coalesce(json_agg(x), '[]')::text j from ${t(n)} x`)[0].j}`);
    return `{"format":"${FORMAT}","created_at":"${new Date().toISOString()}","tables":{${parts.join(',')}}}`;
  }) as string;
  const data = await gzip(text), hash = await sha256(data), key = `db/${new Date().toISOString().replace(/[:.]/g, '-')}-${kind}.json.gz`;
  await backupStore().put(key, data, 'application/gzip');
  const back = await backupStore().get(key);                       // 写入后立即读回校验
  if (!back || await sha256(back) !== hash) throw new Error('backup write verification failed');
  let second: Date | null = null;
  if (secondStore()) { try { await secondStore()!.put(key, data, 'application/gzip'); second = new Date(); } catch (e) { console.error('second backup location failed', e); } }
  const [r] = await db()`insert into backups(kind, key, sha256, size, counts, created_by, verified_at, secondary_at) values (${kind}, ${key}, ${hash}, ${data.length}, ${db().json(countTables(JSON.parse(text).tables))}, ${by}, now(), ${second}) returning *`;
  return r;
}
const countTables = (t: Record<string, any[]>) => Object.fromEntries(Object.entries(t).map(([k, v]) => [k, v.length]));

/** 把还未备份的照片复制到备份空间（和第二位置）。分批执行。 */
export async function copyFiles(limit = 25) {
  const second = secondStore();
  const rows = await db()`select * from files where backed_up_at is null ${second ? db()`or secondary_at is null` : db()``} order by created_at limit ${limit}`;
  let failed = 0, bytes = 0, done = 0;
  for (const f of rows) {
    if (done && bytes + f.size > 120e6) break;   // 视频较大：分多次做，避免一次用太多记忆体和时间
    bytes += f.size; done++;
    try {
      const d = await mainStore().get(f.key) ?? await backupStore().get('files/' + f.key);
      if (!d || await sha256(d) !== f.sha256) throw new Error('missing or damaged ' + f.key);
      if (!f.backed_up_at) { await backupStore().put('files/' + f.key, d, f.mime); await db()`update files set backed_up_at = now() where id = ${f.id}`; }
      if (second && !f.secondary_at) { await second.put('files/' + f.key, d, f.mime); await db()`update files set secondary_at = now() where id = ${f.id}`; }
    } catch (e) { failed++; console.error('file backup failed', f.id, e); }
  }
  const [{ n }] = await db()`select count(*)::int n from files where backed_up_at is null ${second ? db()`or secondary_at is null` : db()``}`;
  return { copied: done - failed, failed, remaining: n };
}

/** 校验照片：逐张比对 SHA-256；主空间遗失或损坏时由备份修复 */
export async function verifyFiles(after: string | null, limit = 25) {
  const rows = await db()`select * from files ${after ? db()`where id > ${after}` : db()``} order by id limit ${limit}`;
  let ok = 0, bytes = 0, last: string | null = null; const repaired: string[] = [], broken: string[] = [];
  for (const f of rows) {
    if (last && bytes + f.size > 120e6) return { ok, repaired, broken, next: last };
    bytes += f.size; last = f.id;
    const d = await mainStore().get(f.key);
    if (d && await sha256(d) === f.sha256) { ok++; continue; }
    let good: Uint8Array | null = null;
    for (const s of [backupStore(), secondStore()]) { if (!s || good) continue; const x = await s.get('files/' + f.key); if (x && await sha256(x) === f.sha256) good = x; }
    if (good) { await mainStore().put(f.key, good, f.mime); repaired.push(f.id); } else broken.push(f.id);
  }
  return { ok, repaired, broken, next: rows.length === limit ? rows.at(-1)!.id : null };
}

export async function readBackup(b: any): Promise<Uint8Array> {
  for (const s of [backupStore(), secondStore()]) {
    const d = await s?.get(b.key).catch(() => null);
    if (d && await sha256(d) === b.sha256) return d;
  }
  throw conflict('backup_damaged');
}
export async function parseBackup(d: Uint8Array) {
  let j: any;
  try { j = JSON.parse(new TextDecoder().decode(await pipe(d, new DecompressionStream('gzip')))); } catch { throw bad('backup_invalid'); }
  if (j?.format !== FORMAT || !TABLES.every(t => Array.isArray(j.tables?.[t]) || (LATER.has(t) && j.tables?.[t] === undefined))) throw bad('backup_invalid');
  for (const t of LATER) j.tables[t] ??= [];
  if (!j.tables.users.some((u: any) => u.role === 'admin' && u.status === 'active')) throw bad('backup_no_admin');
  return j;
}

export async function restore(c: Context, id: string, reason: string) {
  const [b] = await db()`select * from backups where id = ${id}`;
  if (!b) throw notFound();
  const j = await parseBackup(await readBackup(b));            // 先完整校验，才动现有资料
  const safety = await createBackup('pre_restore', me(c).id);  // 还原前自动备份现况
  await tx(async t => {
    await t`select set_config('rooma.restoring', 'on', true)`;
    await t`truncate ${t(TABLES)}, sessions, email_tokens`;
    for (const n of TABLES) {
      // 设定里的空值（还没设定）跳过，由 ensure_settings 补回；直接写入会变成 SQL null 而失败
      const rows = n === 'settings' ? j.tables[n].filter((x: any) => x.value !== null) : j.tables[n]; if (!rows.length) continue;
      // 只写备份内有的栏位；备份之后才新增的栏位用预设值
      const have = new Set((await t`select column_name c from information_schema.columns where table_schema = 'rooma' and table_name = ${n}`).map(x => x.c)), cols = Object.keys(rows[0]).filter(k => have.has(k));
      await t`insert into ${t(n)} (${t(cols)}) overriding system value select ${t(cols)} from json_populate_recordset(null::${t(n)}, ${JSON.stringify(rows)}::text::json)`;
    }
    await t`select ensure_settings()`;
    // 流水号接在最大号码之后：不重用备份之后开过的号码；还原到全新资料库时也不会撞号
    await t`select setval(pg_get_serial_sequence('price_history', 'id'), greatest((select coalesce(max(id), 1) from price_history), 1))`;
    for (const [seq, tab, col] of [['ticket_no', 'tickets', 'no'], ['bill_no', 'bills', 'no'], ['ledger_no', 'ledger_entries', 'no'], ['receipt_no', 'payments', 'receipt_no']] as const)
      await t`select setval(${'rooma.' + seq}::regclass, greatest((select last_value from ${t(seq)}), (select coalesce(max(regexp_replace(${t(col)}, '\\D', '', 'g')::bigint), 0) from ${t(tab)}), 1))`;
    await t`update backups set restored_at = now() where id = ${id}`;
    await audit(t, c, 'backup_restored', 'backup', id, { safety_backup: safety.id }, { counts: countTables(j.tables), backup_created_at: j.created_at }, reason);
  });
  return { safety_backup: safety.id };
}

export async function prune() {
  // 自动备份：保留最近 30 天，另外每月第一份长期保留
  const old = await db()`select * from backups b where kind = 'auto' and created_at < now() - interval '30 days'
    and id not in (select distinct on (date_trunc('month', created_at)) id from backups where kind = 'auto' order by date_trunc('month', created_at), created_at)`;
  for (const b of old) { await backupStore().del(b.key); await secondStore()?.del(b.key); await db()`delete from backups where id = ${b.id}`; }
  return old.length;
}
