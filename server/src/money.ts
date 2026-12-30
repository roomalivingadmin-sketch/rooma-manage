import { Hono } from 'hono';
import type { Context } from 'hono';
import { audit, bad, body, conflict, date, db, int, isUuid, me, month, need, notFound, oneOf, pid, setting, str, today, tx, uuid, uuids } from './core.ts';
import type { Sql } from './core.ts';
import { attach } from './files.ts';
import { costs } from './tickets.ts';
import { monthlyBills } from './units.ts';

export const money = new Hono();

/** 逾期费：每张账单只加一次。资料库唯一索引保证同时执行也不会重复。
 *  屋主已上传收据（待核对）的账单不加。 */
export async function applyLateFees(t: Sql) {
  const fee: number = await setting(t, 'late_fee_sen');
  const due = await t`select b.* from bills b where b.status = 'awaiting_payment' and b.due_date < today()
    and not exists (select 1 from bill_items i where i.bill_id = b.id and i.kind = 'late_fee') for update of b skip locked`;
  const d = await today(t);
  for (const b of due) {
    const r = await t`insert into bill_items(bill_id, kind, description, unit_sen, amount_sen, calc) values (${b.id}, 'late_fee', ${`逾期费（到期日 ${b.due_date}，计算日 ${d}）`}, ${fee}, ${fee},
      ${t.json({ due_date: b.due_date, applied_on: d, reason: 'overdue_once' })}) on conflict do nothing`;
    if (r.count) {
      await t`update bills set total_sen = total_sen + ${fee} where id = ${b.id}`;
      await audit(t, null, 'late_fee_added', 'bill', b.id, { total_sen: b.total_sen }, { no: b.no, total_sen: b.total_sen + fee, due_date: b.due_date, applied_on: d });
    }
  }
  return due.length;
}
export async function makeAllowances(t: Sql) {
  const r = await t`insert into payouts(kind, staff_id, month, amount_sen, calc)
    select 'allowance', s.id, m::date, s.allowance_sen, jsonb_build_object('monthly_sen', s.allowance_sen) from staff s,
      generate_series(greatest(s.start_month, (date_trunc('month', today()) - interval '12 months')::date), date_trunc('month', today()), interval '1 month') m
    where s.active and s.allowance_sen > 0 on conflict do nothing`;
  return r.count;
}
/** 每日工作：第一个请求或排程触发，当天只跑一次 */
let lastDay = '';
export const resetDaily = () => { lastDay = ''; };
export async function daily() {
  const d = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
  if (lastDay === d) return;
  await tx(async t => {
    const r = await t`insert into job_runs(job, day) values ('daily', today()) on conflict do nothing`;
    if (!r.count) return;
    const late = await applyLateFees(t), allow = await makeAllowances(t), members = await monthlyBills(t);
    await t`delete from rate_limits where at < now() - interval '1 day'`;
    await t`delete from sessions where expires_at < now()`;
    await t`update job_runs set result = ${t.json({ late, allow, members })} where job = 'daily' and day = today()`;
  });
  lastDay = d;
}

/** 单据抬头用的公司资料（屋主也看得到） */
export const company = async (t: Sql) => Object.fromEntries((await t`select key, value from settings where key in ('company_name','company_reg_no','company_email','company_phone','company_address','bank_details')`).map(r => [r.key, r.value]));

// ───────── 账单 ─────────
money.use('/bills/*', need('admin', 'owner')); money.use('/bills', need('admin', 'owner'));
money.get('/bills', async c => {
  const u = me(c), s = db();
  return c.json(await s`select b.*, x.name unit_name, o.name owner_name, t.no ticket_no, b.status = 'awaiting_payment' and b.due_date < today() overdue
    from bills b join units x on x.id = b.unit_id join users o on o.id = b.owner_id left join visits v on v.id = b.visit_id left join tickets t on t.id = coalesce(b.ticket_id, v.ticket_id)
    ${u.role === 'owner' ? s`where b.owner_id = ${u.id}` : s``} order by b.created_at desc limit 1000`);
});
async function getBill(t: Sql, c: Context, id: string, lock = false) {
  const u = me(c);
  const [b] = await t`select * from bills where id = ${id} ${u.role === 'owner' ? t`and owner_id = ${u.id}` : t``} ${lock ? t`for update` : t``}`;
  if (!b) throw notFound();
  return b;
}
money.get('/bills/:id', async c => {
  const t = db(), b = await getBill(t, c, pid(c));
  const [x] = await t`select x.name unit_name, x.address, o.name owner_name, o.phone owner_phone, o.lang owner_lang from units x join users o on o.id = x.owner_id where x.id = ${b.unit_id}`;
  const [k] = await t`select t.id ticket_id, t.no ticket_no, t.location, t.description ticket_description from tickets t where t.id = ${b.ticket_id} or t.id = (select ticket_id from visits where id = ${b.visit_id})`;
  return c.json({ ...b, ...x, ...(k ?? {}), overdue: b.status === 'awaiting_payment' && b.due_date < await today(t),
    items: await t`select * from bill_items where bill_id = ${b.id} order by array_position(array['membership','labor','special_labor','material','special_material','no_access','late_fee'], kind)`,
    payments: await t`select p.*, r.name reviewed_by_name, (select json_agg(json_build_object('id', f.id, 'mime', f.mime)) from files f where f.payment_id = p.id) files from payments p left join users r on r.id = p.reviewed_by where p.bill_id = ${b.id} order by p.submitted_at desc`,
    bank_details: await setting(t, 'bank_details'), company: await company(t) });
});

money.post('/bills', need('admin'), async c => {
  const b = await body(c), u = me(c);
  return c.json(await tx(async t => {
    const kind = oneOf(b, 'kind', ['repair', 'no_access']);
    const lines: { kind: string; description: string; qty: number; unit_sen: number; amount_sen: number; calc?: any }[] = [];
    let ref: any, link: any;
    if (kind === 'repair') {
      const [x] = await t`select * from tickets where id = ${uuid(b, 'ticket_id')} for update`;
      if (!x) throw notFound();
      if (x.status !== 'completed') throw conflict('not_verified');
      const k = await costs(t, x.id);
      if (!k.consentOk) throw conflict('material_consent_required', { material_sen: k.material });
      for (const i of k.items) if (i.amount_sen > 0) lines.push({ kind: i.kind, description: i.name, qty: i.qty, unit_sen: i.unit_sen, amount_sen: i.amount_sen, ...(i.name_ms || i.name_en ? { calc: { ms: i.name_ms, en: i.name_en } } : {}) });
      if (k.quote) for (const [q, s] of [['special_labor', k.quote.labor_sen], ['special_material', k.quote.material_sen]] as const)
        if (s > 0) lines.push({ kind: q, description: k.quote.description, qty: 1, unit_sen: s, amount_sen: s });
      if (!lines.length) throw conflict('nothing_to_bill');
      ref = x; link = { ticket_id: x.id };
    } else {
      const [v] = await t`select * from visits where id = ${uuid(b, 'visit_id')} for update`;
      if (!v) throw notFound();
      if (v.kind !== 'no_access' || v.status !== 'approved') throw conflict('not_verified');
      if ((await t`select 1 from bills where visit_id = ${v.id} and status <> 'void'`).length) throw conflict('already_billed');
      [ref] = await t`select * from tickets where id = ${v.ticket_id}`;
      const fee: number = await setting(t, 'no_access_sen');
      lines.push({ kind: 'no_access', description: `空跑费 ${ref.no}（${new Date(v.visited_at.getTime() + 8 * 3600e3).toISOString().slice(0, 10)}）`, qty: 1, unit_sen: fee, amount_sen: fee });
      link = { visit_id: v.id };
    }
    const d = await today(t);
    const due = b.due_date ? date(b, 'due_date') : (await t`select today() + ${await setting(t, 'bill_due_days')}::int d`)[0].d;
    if (due < d) throw bad('field_invalid', { field: 'due_date' });
    const total = lines.reduce((a, l) => a + l.amount_sen, 0);
    const [bill] = await t`insert into bills ${t({ owner_id: ref.owner_id, unit_id: ref.unit_id, kind, ...link, due_date: due, total_sen: total, created_by: u.id })} returning *`;
    for (const l of lines) await t`insert into bill_items ${t({ ...l, calc: l.calc ? t.json(l.calc) : null, bill_id: bill.id })}`;
    if (kind === 'repair') await t`update tickets set status = 'awaiting_payment' where id = ${ref.id}`;
    await audit(t, c, 'bill_created', 'bill', bill.id, null, { no: bill.no, ticket: ref.no, total_sen: total, due_date: due, lines });
    return { id: bill.id, no: bill.no, total_sen: total };
  }));
});

money.patch('/bills/:id', need('admin'), async c => {
  const b = await body(c), id = pid(c), due = date(b, 'due_date'), reason = str(b, 'reason');
  await tx(async t => {
    const x = await getBill(t, c, id, true);
    if (x.status !== 'awaiting_payment') throw conflict('wrong_status', { status: x.status });
    if (due < x.issue_date) throw bad('field_invalid', { field: 'due_date' });
    await t`update bills set due_date = ${due} where id = ${id}`;
    await audit(t, c, 'bill_due_date_changed', 'bill', id, { due_date: x.due_date }, { due_date: due }, reason);
  });
  return c.json({ ok: true });
});

/** 账单开错：作废（保留纪录）后可重新开 */
money.post('/bills/:id/void', need('admin'), async c => {
  const b = await body(c), id = pid(c), reason = str(b, 'reason');
  await tx(async t => {
    const x = await getBill(t, c, id, true);
    if (x.status !== 'awaiting_payment') throw conflict('wrong_status', { status: x.status });
    await t`update bills set status = 'void', void_reason = ${reason} where id = ${id}`;
    if (x.kind === 'repair') await t`update tickets set status = 'completed' where id = ${x.ticket_id}`;
    // 第 1 期还没付款就作废 → 整份合约取消；之后某一期作废 → 只免收那个月
    if (x.kind === 'membership' && x.installment === 1) await t`update service_periods set status = 'cancelled', note = ${reason} where id = ${x.period_id} and status = 'pending_payment'`;
    await audit(t, c, 'bill_voided', 'bill', id, { status: x.status, total_sen: x.total_sen }, { status: 'void' }, reason);
  });
  return c.json({ ok: true });
});

// ───────── 收据和核对到款 ─────────
money.post('/bills/:id/payments', need('owner'), async c => {
  const b = await body(c), id = pid(c), u = me(c), f = uuids(b, 'file_ids', 3);
  if (!f.length) throw bad('receipt_required');
  await tx(async t => {
    const x = await getBill(t, c, id, true);
    if (x.status !== 'awaiting_payment') throw conflict('wrong_status', { status: x.status });
    const paid = date(b, 'paid_on'); if (paid > await today(t)) throw bad('field_invalid', { field: 'paid_on' });
    const [p] = await t`insert into payments ${t({ bill_id: id, amount_sen: x.total_sen, paid_on: paid, reference: str(b, 'reference', { opt: true, max: 100 }), submitted_by: u.id })} returning *`;
    await attach(t, u, f, 'receipt', { payment_id: p.id });
    await t`update bills set status = 'payment_review' where id = ${id}`;
    if (x.kind === 'repair') await t`update tickets set status = 'payment_review' where id = ${x.ticket_id}`;
    await audit(t, c, 'receipt_uploaded', 'bill', id, { status: x.status }, { no: x.no, status: 'payment_review', amount_sen: x.total_sen, paid_on: paid });
  });
  return c.json({ ok: true });
});

const CAT: Record<string, string> = { labor: 'repair_labor', special_labor: 'repair_labor', material: 'repair_material', special_material: 'repair_material', no_access: 'no_access', membership: 'membership', late_fee: 'late_fee' };

async function splitLabor(t: Sql, bill: any) {
  if (bill.kind !== 'repair') return;
  const rule = await setting(t, 'labor_split');
  if (!rule) return;     // 未确认规则前不计算
  const [{ n }] = await t`select coalesce(sum(amount_sen), 0)::int n from bill_items where bill_id = ${bill.id} and kind in ('labor','special_labor')`;
  if (!n) return;
  let left = n;
  for (const [i, s] of rule.shares.entries()) {
    const amt = i === rule.shares.length - 1 ? left : Math.ceil(n * s.bp / 10000);   // 除不尽的 1 仙归第一位，总数必定相等
    left -= amt;
    await t`insert into payouts(kind, staff_id, month, bill_id, amount_sen, calc) values ('labor', ${s.staff_id}, date_trunc('month', ${bill.paid_on}::date)::date, ${bill.id}, ${amt},
      ${t.json({ bill: bill.no, labor_sen: n, share_bp: s.bp, rule_confirmed_at: rule.confirmed_at })}) on conflict do nothing`;
  }
}

async function qualifyReferral(t: Sql, c: Context, bill: any) {
  const [p] = await t`select * from service_periods where id = ${bill.period_id}`;
  if (p.plan_code !== 'M12') return;
  const [o] = await t`select * from users where id = ${bill.owner_id}`;
  if (!o.referred_by) return;
  const r = await t`insert into referral_rewards(referrer_id, referred_id, qualified_on, source_period_id, status) values (${o.referred_by}, ${o.id}, today(), ${p.id}, 'available')
    on conflict (referred_id) do update set status = 'available', qualified_on = today(), source_period_id = excluded.source_period_id where referral_rewards.status = 'void' returning id`;
  if (r.length) await audit(t, c, 'reward_granted', 'reward', r[0].id, null, { referrer_id: o.referred_by, referred_id: o.id });
}

money.post('/payments/:id/review', need('admin'), async c => {
  const b = await body(c), id = pid(c), u = me(c);
  if (typeof b.approve !== 'boolean') throw bad('field_invalid', { field: 'approve' });
  await tx(async t => {
    const [p0] = await t`select bill_id from payments where id = ${id}`; if (!p0) throw notFound();
    const x = await getBill(t, c, p0.bill_id, true);
    const [p] = await t`select * from payments where id = ${id} for update`;
    if (p.status !== 'submitted' || x.status !== 'payment_review') throw conflict('wrong_status', { status: p.status });
    const note = str(b, 'note', { opt: b.approve, max: 500 });
    if (!b.approve) {
      await t`update payments set status = 'rejected', reviewed_by = ${u.id}, reviewed_at = now(), review_note = ${note} where id = ${id}`;
      await t`update bills set status = 'awaiting_payment' where id = ${x.id}`;
      if (x.kind === 'repair') await t`update tickets set status = 'awaiting_payment' where id = ${x.ticket_id}`;
      await audit(t, c, 'payment_rejected', 'bill', x.id, { status: x.status }, { no: x.no, status: 'awaiting_payment' }, note);
      return;
    }
    const got = int(b, 'received_sen', 1), on = date(b, 'received_on');
    if (got !== x.total_sen) throw bad('amount_mismatch', { total_sen: x.total_sen });
    if (on > await today(t)) throw bad('field_invalid', { field: 'received_on' });
    await t`update payments set status = 'approved', reviewed_by = ${u.id}, reviewed_at = now(), review_note = ${note}, receipt_no = 'RCP-' || lpad(nextval('receipt_no')::text, 5, '0') where id = ${id}`;
    const [bill] = await t`update bills set status = 'paid', paid_on = ${on} where id = ${x.id} returning *`;
    // 按分类入账：会员费、工钱、材料、空跑费、逾期费分开
    const g = await t`select kind, sum(amount_sen)::int s from bill_items where bill_id = ${x.id} group by kind`;
    const by: Record<string, number> = {};
    for (const i of g) by[CAT[i.kind]] = (by[CAT[i.kind]] ?? 0) + i.s;
    if (Object.values(by).reduce((a, n) => a + n, 0) !== got) throw new Error('bill total mismatch');
    for (const [category, amount_sen] of Object.entries(by)) await t`insert into ledger_entries ${t({ entry_date: on, direction: 'in', category, amount_sen, description: x.no, bill_id: x.id, payment_id: id, created_by: u.id })}`;
    if (x.kind === 'repair') await t`update tickets set status = 'paid' where id = ${x.ticket_id}`;
    if (x.kind === 'membership' && x.installment === 1) { await t`update service_periods set status = 'active' where id = ${x.period_id} and status = 'pending_payment'`; await qualifyReferral(t, c, bill); await monthlyBills(t, x.period_id); }
    await splitLabor(t, bill);
    await audit(t, c, 'payment_verified', 'bill', x.id, { status: x.status }, { no: x.no, status: 'paid', received_sen: got, received_on: on }, note);
  });
  return c.json({ ok: true });
});

async function reverseEntry(t: Sql, e: any, reason: string, by: string) {
  return (await t`insert into ledger_entries ${t({ entry_date: await today(t), direction: e.direction === 'in' ? 'out' : 'in', category: e.category, amount_sen: e.amount_sen, description: `冲销 ${e.no}`,
    bill_id: e.bill_id, payment_id: e.payment_id, payout_id: e.payout_id, reverses_id: e.id, reason, created_by: by })} returning *`)[0];
}
/** 核对错误：冲销整笔到款，账单回到待付款 */
money.post('/payments/:id/reverse', need('admin'), async c => {
  const b = await body(c), id = pid(c), reason = str(b, 'reason'), u = me(c);
  await tx(async t => {
    const [p0] = await t`select bill_id from payments where id = ${id}`; if (!p0) throw notFound();
    const x = await getBill(t, c, p0.bill_id, true);
    const [p] = await t`select * from payments where id = ${id} for update`;
    if (p.status !== 'approved') throw conflict('wrong_status', { status: p.status });
    if ((await t`select 1 from payouts where bill_id = ${x.id} and status = 'paid'`).length) throw conflict('payout_paid');
    for (const e of await t`select * from ledger_entries where payment_id = ${id} and reverses_id is null`) await reverseEntry(t, e, reason, u.id);
    await t`update payouts set status = 'void' where bill_id = ${x.id} and status = 'pending'`;
    await t`update payments set status = 'reversed', review_note = ${reason} where id = ${id}`;
    await t`update bills set status = 'awaiting_payment', paid_on = null where id = ${x.id}`;
    if (x.kind === 'repair') await t`update tickets set status = 'awaiting_payment' where id = ${x.ticket_id}`;
    let rewardUsed = false;
    if (x.kind === 'membership' && x.installment === 1) {
      await t`update service_periods set status = 'pending_payment' where id = ${x.period_id} and status = 'active'`;
      const [r] = await t`select * from referral_rewards where source_period_id = ${x.period_id} for update`;
      if (r?.status === 'available') await t`update referral_rewards set status = 'void' where id = ${r.id}`;
      rewardUsed = r?.status === 'used';
    }
    await audit(t, c, 'payment_reversed', 'bill', x.id, { status: 'paid' }, { no: x.no, status: 'awaiting_payment', reversed_sen: p.amount_sen, reward_already_used: rewardUsed }, reason);
  });
  return c.json({ ok: true });
});

// ───────── 收支 ─────────
money.use('/ledger/*', need('admin')); money.use('/ledger', need('admin')); money.use('/finance/*', need('admin'));
money.get('/ledger', async c => {
  const m = month(c.req.query('month')), t = db();
  const rows = await t`select e.*, u.name created_by_name, r.no reverses_no, exists(select 1 from ledger_entries z where z.reverses_id = e.id) reversed
    from ledger_entries e left join users u on u.id = e.created_by left join ledger_entries r on r.id = e.reverses_id where e.entry_date >= ${m} and e.entry_date < ${m}::date + interval '1 month' order by e.entry_date desc, e.no desc`;
  // 冲销以负数抵销原分类，不会同时夸大收入和支出
  const by = await t`select e.category, coalesce(r.direction, e.direction) direction, sum(case when e.reverses_id is null then e.amount_sen else -e.amount_sen end)::int amount_sen
    from ledger_entries e left join ledger_entries r on r.id = e.reverses_id where e.entry_date >= ${m} and e.entry_date < ${m}::date + interval '1 month' group by 1, 2 order by 2, 1`;
  const [{ balance }] = await t`select coalesce(sum(case direction when 'in' then amount_sen else -amount_sen end), 0)::float8 balance from ledger_entries`;
  const sum = (d: string) => by.filter(x => x.direction === d).reduce((a, x) => a + x.amount_sen, 0);
  return c.json({ entries: rows, by_category: by, in_sen: sum('in'), out_sen: sum('out'), balance_sen: balance });
});
money.post('/ledger', async c => {
  const b = await body(c);
  await tx(async t => {
    const direction = oneOf(b, 'direction', ['in', 'out']);
    const category = oneOf(b, 'category', direction === 'in' ? ['other'] : ['material_purchase', 'other']);
    const on = date(b, 'entry_date'); if (on > await today(t)) throw bad('field_invalid', { field: 'entry_date' });
    const [e] = await t`insert into ledger_entries ${t({ entry_date: on, direction, category, amount_sen: int(b, 'amount_sen', 1), description: str(b, 'description'), created_by: me(c).id })} returning *`;
    await audit(t, c, 'ledger_added', 'ledger', e.id, null, e);
  });
  return c.json({ ok: true });
});
money.post('/ledger/:id/reverse', async c => {
  const b = await body(c), id = pid(c), reason = str(b, 'reason'), u = me(c);
  await tx(async t => {
    const [e] = await t`select * from ledger_entries where id = ${id}`;
    if (!e) throw notFound();
    if (e.reverses_id) throw conflict('is_reversal');
    if (e.payment_id) throw conflict('reverse_from_bill');
    await t`select pg_advisory_xact_lock(hashtext(${id}))`;
    if ((await t`select 1 from ledger_entries where reverses_id = ${id}`).length) throw conflict('already_reversed');
    const r = await reverseEntry(t, e, reason, u.id);
    if (e.payout_id) await t`update payouts set status = 'pending' where id = ${e.payout_id}`;
    let fix: any = null;
    if (b.correct_amount_sen != null && !e.payout_id) [fix] = await t`insert into ledger_entries ${t({ entry_date: e.entry_date, direction: e.direction, category: e.category, amount_sen: int(b, 'correct_amount_sen', 1), description: `更正 ${e.no}：${e.description}`, reason, created_by: u.id })} returning *`;
    await audit(t, c, 'ledger_reversed', 'ledger', id, { no: e.no, amount_sen: e.amount_sen }, { reversal: r.no, correction: fix?.no ?? null, correct_sen: fix?.amount_sen ?? null }, reason);
  });
  return c.json({ ok: true });
});

// ───────── 员工补贴和工钱分配 ─────────
money.get('/finance/staff', async c => {
  const t = db();
  return c.json({ staff: await t`select * from staff order by active desc, name`, split: await setting(t, 'labor_split'),
    payouts: await t`select p.*, s.name staff_name, b.no bill_no from payouts p join staff s on s.id = p.staff_id left join bills b on b.id = p.bill_id where p.status <> 'void' order by p.status = 'paid', p.month desc, s.name limit 300` });
});
money.post('/finance/staff', async c => {
  const b = await body(c);
  await tx(async t => {
    const [s] = await t`insert into staff ${t({ name: str(b, 'name', { max: 100 }), allowance_sen: int(b, 'allowance_sen'), start_month: month(b.start_month) })} returning *`;
    await makeAllowances(t); await audit(t, c, 'staff_added', 'staff', s.id, null, s);
  });
  return c.json({ ok: true });
});
money.patch('/finance/staff/:id', async c => {
  const b = await body(c), id = pid(c);
  await tx(async t => {
    const [o] = await t`select * from staff where id = ${id} for update`; if (!o) throw notFound();
    const n = { name: str(b, 'name', { max: 100 }), allowance_sen: int(b, 'allowance_sen'), active: b.active !== false };
    const rule = await setting(t, 'labor_split');
    if (!n.active && rule?.shares.some((s: any) => s.staff_id === id)) throw conflict('staff_in_split');
    await t`update staff set ${t(n)} where id = ${id}`; await audit(t, c, 'staff_updated', 'staff', id, o, { ...o, ...n }, str(b, 'reason'));
  });
  return c.json({ ok: true });
});
money.put('/finance/split', async c => {
  const b = await body(c), sh = Array.isArray(b.shares) ? b.shares : [];
  await tx(async t => {
    const shares = sh.map((s: any) => ({ staff_id: uuid(s ?? {}, 'staff_id'), bp: int(s, 'bp', 1, 10000) }));
    if (!shares.length || shares.reduce((a: number, s: any) => a + s.bp, 0) !== 10000 || new Set(shares.map((s: any) => s.staff_id)).size !== shares.length) throw bad('split_total');
    if ((await t`select 1 from staff where id = any(${shares.map((s: any) => s.staff_id)}::uuid[]) and active`).length !== shares.length) throw bad('field_invalid', { field: 'staff_id' });
    const old = await setting(t, 'labor_split'), rule = { shares, confirmed_at: new Date().toISOString(), confirmed_by: me(c).name };
    await t`update settings set value = ${t.json(rule)}, updated_at = now(), updated_by = ${me(c).id} where key = 'labor_split'`;
    await audit(t, c, 'labor_split_confirmed', 'setting', 'labor_split', old, rule, str(b, 'reason'));
  });
  return c.json({ ok: true });
});
money.post('/finance/payouts/:id/pay', async c => {
  const b = await body(c), id = pid(c);
  await tx(async t => {
    const [p] = await t`select p.*, s.name staff_name from payouts p join staff s on s.id = p.staff_id where p.id = ${id} for update of p`;
    if (!p) throw notFound(); if (p.status !== 'pending') throw conflict('wrong_status', { status: p.status });
    const on = date(b, 'paid_on'); if (on > await today(t)) throw bad('field_invalid', { field: 'paid_on' });
    if (p.amount_sen > 0) await t`insert into ledger_entries ${t({ entry_date: on, direction: 'out', category: p.kind === 'allowance' ? 'staff_allowance' : 'staff_labor', amount_sen: p.amount_sen, description: `${p.staff_name} ${p.month.slice(0, 7)}`, payout_id: id, created_by: me(c).id })}`;
    await t`update payouts set status = 'paid' where id = ${id}`;
    await audit(t, c, 'payout_paid', 'payout', id, { status: 'pending' }, { status: 'paid', staff: p.staff_name, amount_sen: p.amount_sen, paid_on: on });
  });
  return c.json({ ok: true });
});

// ───────── 屋主月报 ─────────
money.get('/reports/owner', need('admin', 'owner'), async c => {
  const u = me(c), m = month(c.req.query('month')), t = db();
  const owner = u.role === 'owner' ? u.id : c.req.query('owner_id');
  if (!isUuid(owner)) throw bad('field_invalid', { field: 'owner_id' });
  const [o] = await t`select id, name, email, phone from users where id = ${owner} and role = 'owner'`; if (!o) throw notFound();
  // 时间戳记转成马来西亚日期才比较月份
  const inM = (col: any) => t`(${col} at time zone 'Asia/Kuala_Lumpur')::date >= ${m}::date and (${col} at time zone 'Asia/Kuala_Lumpur')::date < ${m}::date + interval '1 month'`;
  const tk = await t`select t.id, t.no, t.location, t.description, t.status, t.created_at, t.completed_at, t.is_warranty, x.name unit_name, ${inM(t`t.created_at`)} submitted_in, coalesce(${inM(t`t.completed_at`)}, false) completed_in
    from tickets t join units x on x.id = t.unit_id where t.owner_id = ${owner} and (${inM(t`t.created_at`)} or ${inM(t`t.completed_at`)}) order by t.created_at`;
  const bl = await t`select b.id, b.no, b.kind, b.status, b.issue_date, b.due_date, b.total_sen, x.name unit_name, k.no ticket_no,
      (select coalesce(sum(amount_sen), 0)::int from bill_items i where i.bill_id = b.id and i.kind in ('material','special_material')) material_sen,
      (select coalesce(sum(amount_sen), 0)::int from bill_items i where i.bill_id = b.id and i.kind in ('labor','special_labor')) labor_sen,
      (select coalesce(sum(amount_sen), 0)::int from bill_items i where i.bill_id = b.id and i.kind in ('no_access','late_fee')) other_sen, b.installment, b.cover_from, b.cover_to
    from bills b join units x on x.id = b.unit_id left join visits v on v.id = b.visit_id left join tickets k on k.id = coalesce(b.ticket_id, v.ticket_id)
    where b.owner_id = ${owner} and b.status <> 'void' and b.issue_date >= ${m} and b.issue_date < ${m}::date + interval '1 month' order by b.issue_date, b.no`;
  const paid = await t`select p.receipt_no, p.amount_sen, b.paid_on, b.no bill_no, b.kind, x.name unit_name from payments p join bills b on b.id = p.bill_id join units x on x.id = b.unit_id
    where b.owner_id = ${owner} and p.status = 'approved' and b.paid_on >= ${m} and b.paid_on < ${m}::date + interval '1 month' order by b.paid_on, p.receipt_no`;
  const [{ owing }] = await t`select coalesce(sum(total_sen), 0)::int owing from bills where owner_id = ${owner} and status in ('awaiting_payment','payment_review')`;
  const rep = bl.filter(b => b.kind !== 'membership');
  const s = (xs: any[], k: string) => xs.reduce((a, x) => a + x[k], 0);
  return c.json({ owner: o, month: m.slice(0, 7), submitted: tk.filter(x => x.submitted_in).length, completed: tk.filter(x => x.completed_in).length,
    repair_total_sen: s(rep, 'total_sen'), material_total_sen: s(rep, 'material_sen'), labor_total_sen: s(rep, 'labor_sen'), other_total_sen: s(rep, 'other_sen'),
    membership_total_sen: s(bl.filter(b => b.kind === 'membership'), 'total_sen'), company: await company(t), tickets: tk, bills: bl, payments: paid, paid_total_sen: s(paid, 'amount_sen'), outstanding_sen: owing });
});
