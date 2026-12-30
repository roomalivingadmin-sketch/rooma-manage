import { Hono } from 'hono';
import { audit, bad, body, date, db, me, month, need, notFound, oneOf, pid, setting, str, today, tx, uuid, uuids } from './core.ts';
import type { Body } from './core.ts';
import { attach } from './files.ts';

export const office = new Hono();

// ───────── 对账：期初余额 + 进账 − 出账 = 户口应有余额 ─────────
office.use('/bank/*', need('admin')); office.use('/bank', need('admin'));
const whole = (b: Body, k: string) => { const v = b[k]; if (typeof v !== 'number' || !Number.isSafeInteger(v) || Math.abs(v) > 1e12) throw bad('field_invalid', { field: k }); return v; };

office.get('/bank', async c => {
  const m = month(c.req.query('month')), t = db(), op = await setting(t, 'bank_opening') as { date: string; amount_sen: number } | null;
  const [{ next }] = await t`select (${m}::date + interval '1 month')::date next`;
  // 期初日期当天及之后的记录才计算；期初日期之前的钱已经包括在期初余额内
  const from = op && op.date > m ? op.date : m, usable = !!op && op.date < next;
  const entries = await t`select e.id, e.no, e.entry_date, e.direction, e.category, e.amount_sen, e.description, e.reason, e.bill_id, x.entry_id is not null matched
    from ledger_entries e left join bank_matches x on x.entry_id = e.id where e.entry_date >= ${from} and e.entry_date < ${next} order by e.entry_date, e.no`;
  const [k] = await t`select coalesce(sum(case when direction = 'in' then amount_sen else -amount_sen end), 0)::float8 before from ledger_entries where entry_date >= ${op?.date ?? m} and entry_date < ${m}`;
  // 冲销不算新的进出账，只抵销原来那一边
  const [s] = await t`select coalesce(sum(case when e.reverses_id is null then e.amount_sen else -e.amount_sen end) filter (where coalesce(r.direction, e.direction) = 'in'), 0)::float8 ins,
      coalesce(sum(case when e.reverses_id is null then e.amount_sen else -e.amount_sen end) filter (where coalesce(r.direction, e.direction) = 'out'), 0)::float8 outs
    from ledger_entries e left join ledger_entries r on r.id = e.reverses_id where e.entry_date >= ${from} and e.entry_date < ${next}`;
  const opening = usable ? op!.amount_sen + (op!.date < m ? k.before : 0) : null, closing = opening == null ? null : opening + s.ins - s.outs;
  const [chk] = await t`select k.actual_sen::float8 actual_sen, k.note, k.checked_at, u.name checked_by_name from bank_checks k left join users u on u.id = k.checked_by where k.month = ${m}`;
  return c.json({ month: m.slice(0, 7), opening_set: op, opening_sen: opening, in_sen: s.ins, out_sen: s.outs, closing_sen: closing, check: chk ?? null,
    diff_sen: chk && closing != null ? chk.actual_sen - closing : null, entries, unmatched: entries.filter(e => !e.matched).length });
});
office.put('/bank/opening', async c => {
  const b = await body(c), v = { date: date(b, 'date'), amount_sen: whole(b, 'amount_sen') };
  await tx(async t => {
    if (v.date > await today(t)) throw bad('field_invalid', { field: 'date' });
    const old = await setting(t, 'bank_opening');
    await t`update settings set value = ${t.json(v)}, updated_at = now(), updated_by = ${me(c).id} where key = 'bank_opening'`;
    await audit(t, c, 'bank_opening_set', 'setting', 'bank_opening', old, v, str(b, 'reason'));
  });
  return c.json({ ok: true });
});
office.put('/bank/check', async c => {
  const b = await body(c), m = month(b.month), v = whole(b, 'actual_sen'), note = str(b, 'note', { opt: true });
  await tx(async t => {
    const [old] = await t`select actual_sen::float8 actual_sen, note from bank_checks where month = ${m}`;
    await t`insert into bank_checks(month, actual_sen, note, checked_by) values (${m}, ${v}, ${note}, ${me(c).id}) on conflict (month) do update set actual_sen = excluded.actual_sen, note = excluded.note, checked_by = excluded.checked_by, checked_at = now()`;
    await audit(t, c, 'bank_checked', 'bank', m.slice(0, 7), old ?? null, { actual_sen: v, note });
  });
  return c.json({ ok: true });
});
office.post('/bank/match', async c => {
  const b = await body(c), id = uuid(b, 'entry_id');
  if (!(await db()`select 1 from ledger_entries where id = ${id}`).length) throw notFound();
  if (b.matched === true) await db()`insert into bank_matches(entry_id, matched_by) values (${id}, ${me(c).id}) on conflict do nothing`;
  else await db()`delete from bank_matches where entry_id = ${id}`;
  return c.json({ ok: true });
});

// ───────── 到期提醒 ─────────
office.get('/reminders', need('admin'), async c => {
  const t = db(), who = t`o.id owner_id, o.name owner_name, o.phone owner_phone, o.lang owner_lang, x.name unit_name`;
  const last = (kind: string, ref: any) => t`(select r.opened_at from reminders r where r.kind = ${kind} and r.ref = ${ref}) opened_at`;
  // 已经有下一份合约（包括待付款）的单位不用再提醒
  const expiring = await t`select x.id, q.end_date, q.end_date - today() days, q.plan_code, ${who}, ${last('expiring', t`x.id`)}
    from units x join users o on o.id = x.owner_id join lateral (select p.end_date, p.plan_code from service_periods p where p.unit_id = x.id and p.status = 'active' order by p.end_date desc limit 1) q on true
    where x.active and o.status = 'active' and q.end_date between today() - 30 and today() + 30 and not exists (select 1 from service_periods n where n.unit_id = x.id and n.status = 'pending_payment') order by q.end_date`;
  const bills = (cond: any, kind: string) => t`select b.id, b.no, b.kind, b.installment, b.cover_from, b.cover_to, b.total_sen, b.due_date, b.due_date - today() days, ${who}, ${last(kind, t`b.id`)}
    from bills b join units x on x.id = b.unit_id join users o on o.id = b.owner_id where b.status = 'awaiting_payment' and ${cond} order by b.due_date, b.no`;
  return c.json({ expiring, overdue: await bills(t`b.due_date < today()`, 'overdue'), due_soon: await bills(t`b.due_date between today() and today() + 7`, 'due_soon') });
});
/** 只记录「打开过 WhatsApp」，不代表已发送或已送达 */
office.post('/reminders', need('admin'), async c => {
  const b = await body(c), kind = oneOf(b, 'kind', ['expiring', 'overdue', 'due_soon']), ref = uuid(b, 'ref');
  await db()`insert into reminders(kind, ref, opened_by) values (${kind}, ${ref}, ${me(c).id}) on conflict (kind, ref) do update set opened_at = now(), opened_by = excluded.opened_by, times = reminders.times + 1`;
  return c.json({ ok: true });
});

// ───────── 公告（屋主） ─────────
office.use('/announcements/*', need('admin', 'owner')); office.use('/announcements', need('admin', 'owner'));
office.get('/announcements', async c => {
  const u = me(c), t = db(), photos = t`(select coalesce(json_agg(f.id order by f.created_at), '[]') from files f where f.announcement_id = a.id) photos`;
  if (u.role === 'owner') return c.json(await t`select a.id, a.title, a.body, a.title_en, a.body_en, a.created_at, ${photos}, exists(select 1 from announcement_reads r where r.announcement_id = a.id and r.user_id = ${u.id}) read
    from announcements a where a.active and (a.expires_on is null or a.expires_on >= today()) order by a.created_at desc limit 100`);
  return c.json(await t`select a.*, ${photos}, (select count(*)::int from announcement_reads r where r.announcement_id = a.id) read_count, (select count(*)::int from users where role = 'owner' and status = 'active') owner_count,
      a.expires_on is not null and a.expires_on < today() expired from announcements a order by a.created_at desc limit 200`);
});
const readNews = (b: Body) => ({ title: str(b, 'title', { max: 120 }), body: str(b, 'body', { max: 3000 }), title_en: str(b, 'title_en', { opt: true, max: 120 }), body_en: str(b, 'body_en', { opt: true, max: 3000 }), expires_on: b.expires_on ? date(b, 'expires_on') : null });
office.post('/announcements', need('admin'), async c => {
  const b = await body(c);
  return c.json(await tx(async t => {
    const [a] = await t`insert into announcements ${t({ ...readNews(b), created_by: me(c).id })} returning *`;
    await attach(t, me(c), uuids(b, 'file_ids', 5), 'announcement', { announcement_id: a.id });
    await audit(t, c, 'announcement_created', 'announcement', a.id, null, { title: a.title, expires_on: a.expires_on });
    return { id: a.id };
  }));
});
office.patch('/announcements/:id', need('admin'), async c => {
  const b = await body(c), id = pid(c);
  await tx(async t => {
    const [o] = await t`select * from announcements where id = ${id} for update`; if (!o) throw notFound();
    const n = { ...readNews(b), active: b.active !== false };
    await t`update announcements set ${t(n)} where id = ${id}`;
    await attach(t, me(c), uuids(b, 'file_ids', 5), 'announcement', { announcement_id: id });
    await audit(t, c, 'announcement_updated', 'announcement', id, { title: o.title, active: o.active }, { title: n.title, active: n.active });
  });
  return c.json({ ok: true });
});
office.post('/announcements/:id/read', need('owner'), async c => {
  const id = pid(c);
  if (!(await db()`select 1 from announcements where id = ${id} and active`).length) throw notFound();
  await db()`insert into announcement_reads(announcement_id, user_id) values (${id}, ${me(c).id}) on conflict do nothing`;
  return c.json({ ok: true });
});
