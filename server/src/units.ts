import { Hono } from 'hono';
import { audit, bad, body, conflict, coord, date, db, forbidden, int, isUuid, me, need, notFound, oneOf, pid, seal, setting, str, today, tx, unseal, uuid } from './core.ts';
import type { Body, Sql } from './core.ts';

export const units = new Hono();

/** 开某一期的会员账单。一次收清的配套只有第 1 期。 */
async function issueInstallment(t: Sql, p: any, i: number, by: string | null) {
  const [unit] = await t`select * from units where id = ${p.unit_id}`;
  const days: number = await setting(t, 'bill_due_days'), once = p.billing === 'once', amount = once ? p.amount_sen : p.monthly_sen;
  const [d] = await t`select f, case when ${once} or ${i} >= ${p.months} then ${p.end_date}::date else (${p.start_date}::date + make_interval(months => ${i}::int))::date - 1 end z,
      case when f >= today() + ${i === 1 ? days : 0}::int then f else today() + ${days}::int end due
    from (select (${p.start_date}::date + make_interval(months => ${i - 1}::int))::date f) q`;
  const [b] = await t`insert into bills(owner_id, unit_id, kind, period_id, installment, cover_from, cover_to, due_date, total_sen, created_by)
    values (${unit.owner_id}, ${unit.id}, 'membership', ${p.id}, ${i}, ${d.f}, ${d.z}, ${d.due}, ${amount}, ${by}) returning *`;
  await t`insert into bill_items(bill_id, kind, description, qty, unit_sen, amount_sen, calc) values (${b.id}, 'membership', ${`${unit.name} ${d.f} → ${d.z}`}, 1, ${amount}, ${amount},
    ${t.json({ plan: p.plan_code, start: d.f, end: d.z, installment: i, of: once ? 1 : p.months })})`;
  return b;
}
/** 每月会员账单：下一期开始前几天自动开出。只为第一期已付款、生效中的合约开。作废过的那一期不会再开。 */
export async function monthlyBills(t: Sql, periodId: string | null = null) {
  const days: number = await setting(t, 'bill_due_days');
  const due = await t`select p.*, i from service_periods p, generate_series(2, p.months) i where p.status = 'active' and p.billing = 'monthly' ${periodId ? t`and p.id = ${periodId}` : t``}
    and (p.start_date + make_interval(months => i - 1))::date - ${days}::int <= today() and (p.start_date + make_interval(months => i - 1))::date <= p.end_date
    and not exists (select 1 from bills b where b.period_id = p.id and b.kind = 'membership' and b.installment = i) order by p.id, i`;
  for (const p of due) { const b = await issueInstallment(t, p, p.i, null); await audit(t, null, 'membership_billed', 'bill', b.id, null, { no: b.no, installment: p.i, of: p.months, total_sen: b.total_sen, due_date: b.due_date }); }
  return due.length;
}

export async function createPeriod(t: Sql, unit: any, planCode: string, start: string, by: string) {
  const [plan] = await t`select * from plans where code = ${planCode} and active`;
  if (!plan) throw bad('field_invalid', { field: 'plan' });
  if ((await t`select 1 from service_periods where unit_id = ${unit.id} and status = 'pending_payment'`).length) throw conflict('period_unpaid');
  const [ov] = await t`select 1 from service_periods where unit_id = ${unit.id} and status = 'active' and ${start}::date <= end_date`;
  if (ov) throw conflict('period_overlap');
  // 体验配套：每间单位只可用一次，而且要在其他配套之前
  if (plan.trial && (await t`select 1 from service_periods where unit_id = ${unit.id} and kind = 'plan' and status <> 'cancelled'`).length) throw conflict('trial_used');
  const [p] = await t`insert into service_periods(unit_id, kind, plan_code, months, amount_sen, monthly_sen, billing, start_date, end_date, status, created_by)
    values (${unit.id}, 'plan', ${plan.code}, ${plan.months}, ${plan.total_sen}, ${plan.monthly_sen}, ${plan.billing}, ${start}, period_end(${start}::date, ${plan.months}), 'pending_payment', ${by}) returning *`;
  const b = await issueInstallment(t, p, 1, by);
  return { period: p, bill: b };
}

const readUnit = (b: Body) => ({
  name: str(b, 'name', { max: 80 }), address: str(b, 'address', { max: 400 }), area: str(b, 'area', { max: 80 }), postcode: str(b, 'postcode', { opt: true, max: 10 }),
  zone_id: b.zone_id ? uuid(b, 'zone_id') : null,
  lat: coord(b, 'lat', 90), lng: coord(b, 'lng', 180), notes: str(b, 'notes', { opt: true, max: 1000 }),
});
const readContacts = (b: Body) => {
  const cs = b.contacts;
  if (!Array.isArray(cs) || !cs.length || cs.length > 6) throw bad('field_required', { field: 'contacts' });
  return cs.map(x => ({ name: str(x ?? {}, 'name', { max: 100 }), phone: str(x ?? {}, 'phone', { max: 30 }), relation: str(x ?? {}, 'relation', { opt: true, max: 50 }) }));
};

/** 取得房屋；屋主只能取得自己的。 */
export async function myUnit(t: Sql, c: any, id: string, lock = false) {
  const u = me(c);
  const [x] = await t`select * from units where id = ${id} ${u.role === 'owner' ? t`and owner_id = ${u.id}` : t``} ${lock ? t`for update` : t``}`;
  if (!x) throw notFound();
  return x;
}

units.get('/plans', async c => c.json(await db()`select * from plans where active order by trial desc, months desc`));
units.use('/units/*', need('admin', 'owner')); units.use('/units', need('admin', 'owner'));

units.get('/units', async c => {
  const u = me(c);
  return c.json(await db()`
    select x.id, x.zone_id, x.name, x.address, x.area, x.postcode, x.lat, x.lng, x.notes, x.active, x.owner_id, o.name owner_name, x.access_enc is not null has_access,
      (select json_agg(json_build_object('id', k.id, 'name', k.name, 'phone', k.phone, 'relation', k.relation) order by k.name) from unit_contacts k where k.unit_id = x.id) contacts,
      (select json_agg(json_build_object('id', p.id, 'kind', p.kind, 'plan_code', p.plan_code, 'months', p.months, 'amount_sen', p.amount_sen, 'start_date', p.start_date, 'end_date', p.end_date,
          'status', p.status, 'terminated_on', p.terminated_on, 'note', p.note,
          'billing', p.billing, 'monthly_sen', p.monthly_sen,
          'bills', (select coalesce(json_agg(json_build_object('id', b.id, 'no', b.no, 'status', b.status, 'installment', b.installment, 'cover_from', b.cover_from, 'cover_to', b.cover_to, 'due_date', b.due_date,
            'total_sen', b.total_sen, 'overdue', b.status = 'awaiting_payment' and b.due_date < today()) order by b.installment, b.created_at), '[]') from bills b where b.period_id = p.id)) order by p.start_date desc, p.created_at desc)
        from service_periods p where p.unit_id = x.id) periods,
      exists(select 1 from service_periods p where p.unit_id = x.id and p.status = 'active' and today() between p.start_date and p.end_date) in_service,
      exists(select 1 from bills b where b.unit_id = x.id and b.kind = 'membership' and b.status = 'awaiting_payment' and b.due_date < today()) fee_overdue,
      (exists(select 1 from service_periods p where p.unit_id = x.id and p.status = 'active' and today() between p.start_date and p.end_date)
        and not exists(select 1 from bills b where b.unit_id = x.id and b.kind = 'membership' and b.status = 'awaiting_payment' and b.due_date < today())) member
    from units x join users o on o.id = x.owner_id ${u.role === 'owner' ? db()`where x.owner_id = ${u.id}` : db()``} order by x.created_at`);
});

units.post('/units', async c => {
  const b = await body(c), u = me(c);
  return c.json(await tx(async t => {
    const owner = u.role === 'owner' ? u.id : uuid(b, 'owner_id');
    if (!(await t`select 1 from users where id = ${owner} and role = 'owner' and status = 'active'`).length) throw bad('field_invalid', { field: 'owner_id' });
    const start = date(b, 'start_date');
    if (u.role === 'owner' && start < await today(t)) throw bad('start_in_past');
    const [x] = await t`insert into units ${t({ ...readUnit(b), owner_id: owner, access_enc: await seal(str(b, 'access', { opt: true, max: 1000 })) })} returning *`;
    for (const k of readContacts(b)) await t`insert into unit_contacts ${t({ ...k, unit_id: x.id })}`;
    const { period, bill } = await createPeriod(t, x, str(b, 'plan'), start, u.id);
    await audit(t, c, 'unit_created', 'unit', x.id, null, { ...x, plan: period.plan_code, start: period.start_date, end: period.end_date, bill: bill.no });
    return { id: x.id, bill_no: bill.no, end_date: period.end_date };
  }));
});

units.patch('/units/:id', async c => {
  const b = await body(c), id = pid(c);
  await tx(async t => {
    const x = await myUnit(t, c, id, true);
    const n: any = readUnit(b);
    if (!('zone_id' in b)) delete n.zone_id;
    if (typeof b.access === 'string' && b.access) n.access_enc = await seal(str(b, 'access', { max: 1000 }));
    if (b.clear_access === true) n.access_enc = null;
    await t`update units set ${t(n)} where id = ${id}`;
    await t`delete from unit_contacts where unit_id = ${id}`;
    for (const k of readContacts(b)) await t`insert into unit_contacts ${t({ ...k, unit_id: id })}`;
    await audit(t, c, 'unit_updated', 'unit', id, x, { ...x, ...n });
  });
  return c.json({ ok: true });
});

// 门锁资料：这里只有管理员能看；每次查看都留纪录（纪录不含号码）
units.post('/units/:id/access', need('admin'), async c => {
  const id = pid(c), x = await myUnit(db(), c, id);
  await audit(db(), c, 'access_viewed', 'unit', id);
  return c.json({ access: await unseal(x.access_enc) });
});

units.post('/units/:id/renew', async c => {
  const b = await body(c), id = pid(c);
  return c.json(await tx(async t => {
    const x = await myUnit(t, c, id, true);
    const [{ s }] = await t`select greatest(today(), coalesce(max(end_date) + 1, today())) s from service_periods where unit_id = ${id} and status = 'active'`;
    const start = me(c).role === 'admin' && b.start_date ? date(b, 'start_date') : s;
    const { period, bill } = await createPeriod(t, x, str(b, 'plan'), start, me(c).id);
    await audit(t, c, 'unit_renewed', 'unit', id, null, { plan: period.plan_code, start: period.start_date, end: period.end_date, bill: bill.no });
    return { bill_no: bill.no, start_date: period.start_date, end_date: period.end_date };
  }));
});

// 提前退出：不退会员费
units.post('/units/:id/terminate', need('admin'), async c => {
  const b = await body(c), id = pid(c), reason = str(b, 'reason');
  await tx(async t => {
    await myUnit(t, c, id, true);
    const r = await t`update service_periods set status = 'terminated', terminated_on = today(), note = ${reason} where unit_id = ${id} and status = 'active' and end_date >= today() returning id, start_date, end_date`;
    if (!r.length) throw conflict('no_active_period');
    await audit(t, c, 'service_terminated', 'unit', id, { periods: r }, { refund_sen: 0 }, reason);
  });
  return c.json({ ok: true });
});

// 管理员修改某一段服务合约的日期
units.patch('/units/:id/periods/:pid', need('admin'), async c => {
  const b = await body(c), id = pid(c), p = pid(c, 'pid'), start = date(b, 'start_date'), end = date(b, 'end_date'), reason = str(b, 'reason');
  if (end < start) throw bad('field_invalid', { field: 'end_date' });
  await tx(async t => {
    await myUnit(t, c, id, true);
    const [o] = await t`select * from service_periods where id = ${p} and unit_id = ${id} for update`;
    if (!o) throw notFound();
    if (!['active', 'pending_payment'].includes(o.status)) throw conflict('wrong_status', { status: o.status });
    if ((await t`select 1 from service_periods where unit_id = ${id} and id <> ${p} and status in ('active','pending_payment') and start_date <= ${end} and end_date >= ${start}`).length) throw conflict('period_overlap');
    await t`update service_periods set start_date = ${start}, end_date = ${end} where id = ${p}`;
    await audit(t, c, 'period_changed', 'unit', id, { start_date: o.start_date, end_date: o.end_date }, { period: p, start_date: start, end_date: end }, reason);
  });
  return c.json({ ok: true });
});

// ───────── 配套和维修价目（管理员） ─────────
units.patch('/plans/:code', need('admin'), async c => {
  const b = await body(c), code = c.req.param('code') ?? '', m = int(b, 'price_sen', 1), reason = str(b, 'reason');
  await tx(async t => {
    const [p] = await t`select * from plans where code = ${code} for update`;
    if (!p) throw notFound();
    const once = p.billing === 'once', old = once ? p.total_sen : p.monthly_sen;
    once ? await t`update plans set total_sen = ${m} where code = ${code}` : await t`update plans set monthly_sen = ${m}, total_sen = ${m} * months where code = ${code}`;
    await t`insert into price_history(kind, ref, old_sen, new_sen, reason, changed_by) values ('plan', ${code}, ${old}, ${m}, ${reason}, ${me(c).id})`;
    await audit(t, c, 'plan_price_changed', 'plan', code, { price_sen: old, billing: p.billing }, { price_sen: m }, reason);
  });
  return c.json({ ok: true });
});
units.get('/price-items', need('admin', 'technician'), async c => c.json(await db()`select * from price_items ${me(c).role === 'admin' ? db()`` : db()`where active`} order by active desc, code`));
const readItem = (b: Body) => ({ name_zh: str(b, 'name_zh', { max: 120 }), name_ms: str(b, 'name_ms', { opt: true, max: 120 }), name_en: str(b, 'name_en', { opt: true, max: 120 }), labor_sen: int(b, 'labor_sen') });
units.post('/price-items', need('admin'), async c => {
  const b = await body(c), code = str(b, 'code', { max: 30 });
  return c.json(await tx(async t => {
    if ((await t`select 1 from price_items where code = ${code}`).length) throw conflict('code_exists');
    const [x] = await t`insert into price_items ${t({ code, ...readItem(b) })} returning *`;
    await t`insert into price_history(kind, ref, new_sen, reason, changed_by) values ('item', ${code}, ${x.labor_sen}, '新增', ${me(c).id})`;
    await audit(t, c, 'price_item_created', 'price_item', x.id, null, x);
    return x;
  }));
});
units.patch('/price-items/:id', need('admin'), async c => {
  const b = await body(c), id = pid(c);
  await tx(async t => {
    const [o] = await t`select * from price_items where id = ${id} for update`;
    if (!o) throw notFound();
    const n = { ...readItem(b), active: b.active !== false }, reason = str(b, 'reason');
    await t`update price_items set ${t(n)} where id = ${id}`;
    if (o.labor_sen !== n.labor_sen) await t`insert into price_history(kind, ref, old_sen, new_sen, reason, changed_by) values ('item', ${o.code}, ${o.labor_sen}, ${n.labor_sen}, ${reason}, ${me(c).id})`;
    await audit(t, c, 'price_item_updated', 'price_item', id, o, { ...o, ...n }, reason);
  });
  return c.json({ ok: true });
});
units.get('/price-history', need('admin'), async c => c.json(await db()`select h.*, u.name changed_by_name from price_history h left join users u on u.id = h.changed_by where h.old_sen is not null order by h.id desc limit 200`));

// ───────── 介绍奖励 ─────────
units.get('/rewards', need('admin', 'owner'), async c => {
  const u = me(c);
  return c.json(await db()`select r.id, r.status, r.qualified_on, r.used_at, a.name referrer_name, b.name referred_name, x.name used_unit_name, p.start_date, p.end_date
    from referral_rewards r join users a on a.id = r.referrer_id join users b on b.id = r.referred_id left join units x on x.id = r.used_unit_id left join service_periods p on p.id = r.period_id
    ${u.role === 'owner' ? db()`where r.referrer_id = ${u.id}` : db()``} order by r.qualified_on desc`);
});
units.post('/rewards/:id/use', need('owner'), async c => {
  const b = await body(c), id = pid(c), u = me(c);
  return c.json(await tx(async t => {
    const [r] = await t`select * from referral_rewards where id = ${id} and referrer_id = ${u.id} for update`;
    if (!r) throw notFound();
    if (r.status !== 'available') throw conflict('reward_used');
    const x = await myUnit(t, c, uuid(b, 'unit_id'), true);
    // 只延长服务期：接在该单位最后一段服务之后
    const [{ e }] = await t`select max(end_date) e from service_periods where unit_id = ${x.id} and status = 'active' and end_date >= today()`;
    if (!e) throw conflict('no_active_period');
    if ((await t`select 1 from service_periods where unit_id = ${x.id} and status = 'pending_payment'`).length) throw conflict('period_unpaid');
    const [p] = await t`insert into service_periods(unit_id, kind, months, amount_sen, start_date, end_date, status, note, created_by)
      values (${x.id}, 'reward', 1, 0, ${e}::date + 1, period_end(${e}::date + 1, 1), 'active', '介绍奖励', ${u.id}) returning *`;
    await t`update referral_rewards set status = 'used', used_unit_id = ${x.id}, period_id = ${p.id}, used_at = now() where id = ${id}`;
    await audit(t, c, 'reward_used', 'reward', id, { end_date: e }, { unit: x.name, end_date: p.end_date });
    return { end_date: p.end_date };
  }));
});

/** 会员价：单位有生效中的配套，而且会员费没有逾期 */
export const isMember = async (t: Sql, unitId: string): Promise<boolean> => (await t`select exists(select 1 from service_periods where unit_id = ${unitId} and status = 'active' and today() between start_date and end_date)
  and not exists(select 1 from bills where unit_id = ${unitId} and kind = 'membership' and status = 'awaiting_payment' and due_date < today()) ok`)[0].ok;
