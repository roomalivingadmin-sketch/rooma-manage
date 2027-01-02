import { Hono } from 'hono';
import { audit, bad, body, conflict, db, env, hit, int, mark, me, need, notFound, pid, setting, sha256, str, tx, checkPassword, ApiError, isUuid } from './core.ts';
import { TABLES, copyFiles, createBackup, parseBackup, readBackup, restore, verifyFiles } from './backup.ts';
import { backupStore, secondStore } from './storage.ts';

export const admin = new Hono();

// ───────── 首页：每个角色的待处理事项 ─────────
admin.get('/dashboard', async c => {
  const u = me(c), t = db();
  if (u.role === 'owner') {
    const [n] = await t`select
      (select count(*)::int from approvals a join tickets k on k.id = a.ticket_id where k.owner_id = ${u.id} and a.status = 'pending') approvals,
      (select count(*)::int from tickets where owner_id = ${u.id} and report_status = 'sent') reports,
      (select count(*)::int from tickets where owner_id = ${u.id} and status = 'returned' and returned_to = 'owner') returned,
      (select count(*)::int from tickets where owner_id = ${u.id} and replacement_advised is not null and replacement_response is null) replacements,
      (select count(*)::int from bills where owner_id = ${u.id} and status = 'awaiting_payment') unpaid,
      (select coalesce(sum(total_sen), 0)::int from bills where owner_id = ${u.id} and status = 'awaiting_payment') unpaid_sen,
      (select count(*)::int from referral_rewards where referrer_id = ${u.id} and status = 'available') rewards`;
    const open = await t`select t.id, t.no, t.status, t.returned_to, t.location, t.scheduled_date, t.target_date, t.service, t.report_status, x.name unit_name from tickets t join units x on x.id = t.unit_id where t.owner_id = ${u.id} and (t.status not in ('paid','cancelled') or t.report_status = 'sent') and not (t.status = 'completed' and t.is_warranty) order by t.created_at desc limit 20`;
    const expiring = await t`select x.id, x.name, max(p.end_date) end_date from units x join service_periods p on p.unit_id = x.id and p.status = 'active' where x.owner_id = ${u.id} group by x.id having max(p.end_date) <= today() + 30`;
    const news = await t`select a.id, a.title, a.body, a.title_en, a.body_en, a.created_at, (select coalesce(json_agg(f.id), '[]') from files f where f.announcement_id = a.id) photos from announcements a
      where a.active and (a.expires_on is null or a.expires_on >= today()) and not exists (select 1 from announcement_reads r where r.announcement_id = a.id and r.user_id = ${u.id}) order by a.created_at desc limit 5`;
    return c.json({ ...n, open, expiring, news, company_phone: await setting(t, 'company_phone') });
  }
  if (u.role === 'technician') {
    const jobs = await t`select t.id, t.no, t.status, t.returned_to, t.service, t.location, t.description, t.prep_note, t.is_warranty, t.scheduled_date, x.name unit_name, x.area, x.address, t.scheduled_date - today() days,
        (select coalesce(json_agg(json_build_object('id', f.id, 'mime', f.mime) order by f.created_at), '[]') from files f where (f.ticket_id = t.id and f.kind = 'issue') or (t.inspection_id is not null and f.id in (select unnest(i.file_ids) from inspection_items i where i.ticket_id = t.inspection_id and i.agreed))) photos,
        coalesce((select p.position from itinerary_stops p join itineraries i on i.id = p.itinerary_id where p.ticket_id = t.id and i.date = t.scheduled_date and i.technician_id = t.technician_id), 99) position from tickets t join units x on x.id = t.unit_id
      where t.technician_id = ${u.id} and (t.status in ('scheduled','in_progress') or (t.status = 'returned' and t.returned_to = 'technician')) order by t.scheduled_date, position, t.no limit 50`;
    return c.json({ jobs });
  }
  const [n] = await t`select
    (select count(*)::int from units where active) units,
    (select count(distinct p.unit_id)::int from service_periods p where p.status = 'active' and today() between p.start_date and p.end_date) in_service,
    (select count(*)::int from tickets where status in ('new','to_schedule','scheduled','in_progress','pending_review','returned')) open_tickets,
    (select count(*)::int from tickets where scheduled_date = today() and status in ('scheduled','in_progress')) today_visits,
    (select coalesce(sum(total_sen), 0)::int from bills where status in ('awaiting_payment','payment_review')) unpaid_sen,
    (select count(*)::int from users where status = 'pending') pending_users,
    (select count(*)::int from tickets where status = 'new') new_tickets,
    (select count(*)::int from tickets where status = 'to_schedule' and service = 'normal') to_schedule,
    (select count(*)::int from tickets where status in ('new','to_schedule') and service = 'emergency') emergency,
    (select count(*)::int from units where active and zone_id is null) no_zone,
    (select count(*)::int from tickets where status = 'pending_review') to_verify,
    (select count(*)::int from tickets where report_status = 'sent') reports,
    (select count(*)::int from tickets t where t.status = 'completed' and (not t.is_warranty or exists (select 1 from approvals a where a.ticket_id = t.id and a.kind = 'special_quote' and a.status = 'approved'))) to_bill,
    (select count(*)::int from visits v where v.kind = 'no_access' and v.status = 'approved' and not exists (select 1 from bills b where b.visit_id = v.id)) no_access_to_bill,
    (select count(*)::int from bills where status = 'payment_review') receipts,
    (select count(*)::int from bills where status = 'awaiting_payment' and due_date < today()) overdue,
    (select count(*)::int from payouts where status = 'pending') payouts,
    (select count(*)::int from (select 1 from service_periods where status = 'active' group by unit_id having max(end_date) between today() and today() + 30) q) expiring,
    (select coalesce(sum(case direction when 'in' then amount_sen else -amount_sen end), 0)::float8 from ledger_entries) balance_sen,
    (select max(created_at) from backups where kind <> 'import') last_backup,
    (select count(*)::int from price_items where active) price_items`;
  return c.json({ ...n, backup_stale: !n.last_backup || Date.now() - n.last_backup.getTime() > 26 * 3600e3,
    second_location: !!secondStore(), bank_set: !!(await setting(t, 'bank_details')) });
});

// ───────── 设定 ─────────
const NUM = ['material_threshold_sen', 'no_access_sen', 'no_access_wait_min', 'late_fee_sen', 'warranty_days', 'warranty_free_visits', 'non_member_sen', 'inspection_sen', 'bill_due_days'], TXT = ['bank_details', 'company_name', 'company_reg_no', 'company_address', 'company_email', 'company_phone'];
admin.get('/settings', need('admin'), async c => c.json(Object.fromEntries((await db()`select key, value from settings where key not in ('labor_split','bank_opening','technician_claim')`).map(r => [r.key, r.value]))));
admin.patch('/settings', need('admin'), async c => {
  const b = await body(c), reason = str(b, 'reason');
  await tx(async t => {
    for (const k of [...NUM, ...TXT, 'auto_dispatch']) if (k in b) {
      const v = k === 'auto_dispatch' ? b[k] === true : NUM.includes(k) ? int(b, k, ['material_threshold_sen', 'non_member_sen'].includes(k) ? 0 : 1, k.endsWith('_sen') ? 10_000_000 : 365) : str(b, k, { opt: true, max: 500 });
      const old = await setting(t, k);
      if (old === v) continue;
      await t`update settings set value = ${t.json(v)}, updated_at = now(), updated_by = ${me(c).id} where key = ${k}`;
      await audit(t, c, 'setting_changed', 'setting', k, { value: old }, { value: v }, reason);
    }
  });
  return c.json({ ok: true });
});

// ───────── 操作纪录 ─────────
admin.get('/audit', need('admin'), async c => {
  const t = db(), before = Number(c.req.query('before')) || null, q = (c.req.query('q') ?? '').slice(0, 60), like = '%' + q.replace(/[%_\\]/g, '\\$&') + '%';
  return c.json(await t`select * from audit_logs where true ${before ? t`and id < ${before}` : t``}
    ${q ? t`and (action ilike ${like} or actor_name ilike ${like} or object_id = ${q} or after::text ilike ${like} or reason ilike ${like})` : t``} order by id desc limit 50`);
});

// ───────── 备份与还原 ─────────
admin.use('/backups/*', need('admin')); admin.use('/backups', need('admin'));
admin.get('/backups', async c => {
  const [f] = await db()`select count(*)::int total, count(backed_up_at)::int copied, count(secondary_at)::int second_copied from files`;
  return c.json({ backups: await db()`select b.id, b.kind, b.size, b.sha256, b.counts, b.created_at, b.verified_at, b.secondary_at, b.restored_at, u.name created_by_name from backups b left join users u on u.id = b.created_by order by b.created_at desc limit 100`, files: f, second_location: !!secondStore() });
});
admin.post('/backups', async c => { const b = await createBackup('manual', me(c).id); await audit(db(), c, 'backup_created', 'backup', b.id, null, { sha256: b.sha256, size: b.size }); return c.json({ id: b.id }); });
admin.post('/backups/copy-files', async c => c.json(await copyFiles()));
admin.post('/backups/verify-files', async c => { const b = await body(c); if (b.after != null && !isUuid(b.after)) throw bad('field_invalid'); return c.json(await verifyFiles(b.after ?? null)); });
const one = async (id: string) => { const [b] = await db()`select * from backups where id = ${id}`; if (!b) throw notFound(); return b; };
admin.post('/backups/:id/verify', async c => {
  const b = await one(pid(c)), j = await parseBackup(await readBackup(b));
  if (TABLES.some(t => j.tables[t].length !== (b.counts[t] ?? 0))) throw conflict('backup_damaged');
  await db()`update backups set verified_at = now() where id = ${b.id}`;
  return c.json({ ok: true });
});
admin.get('/backups/:id/download', async c => {
  const b = await one(pid(c)), d = await readBackup(b);
  await audit(db(), c, 'backup_downloaded', 'backup', b.id);
  return c.body(d as any, 200, { 'content-type': 'application/gzip', 'cache-control': 'no-store', 'x-sha256': b.sha256 });
});
admin.post('/backups/import', async c => {
  const d = new Uint8Array(await c.req.arrayBuffer());
  if (!d.length || d.length > 30 * 1024 * 1024) throw bad('file_too_large');
  const j = await parseBackup(d), key = `db/import-${crypto.randomUUID()}.json.gz`, hash = await sha256(d);
  await backupStore().put(key, d, 'application/gzip');
  const counts = Object.fromEntries(Object.entries(j.tables).map(([k, v]: any) => [k, v.length]));
  const [b] = await db()`insert into backups(kind, key, sha256, size, counts, created_by, verified_at) values ('import', ${key}, ${hash}, ${d.length}, ${db().json(counts)}, ${me(c).id}, now()) returning id`;
  await audit(db(), c, 'backup_imported', 'backup', b.id, null, { sha256: hash });
  return c.json({ id: b.id });
});
/** 还原会覆盖所有业务资料：必须重新输入自己的密码和原因 */
admin.post('/backups/:id/restore', async c => {
  const b = await body(c), u = me(c), k = 'restore:' + u.id;
  await hit(k, 5, 15);
  if (!(await checkPassword(db(), String(b.password ?? ''), u.password_hash))) { await mark(k); throw new ApiError(403, 'password_wrong'); }
  return c.json(await restore(c, pid(c), str(b, 'reason')));
});
