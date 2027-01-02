import { Hono } from 'hono';
import { audit, bad, body, conflict, date, int, me, need, notFound, pid, seal, setting, str, tx, uuid, uuids } from './core.ts';
import type { Sql } from './core.ts';
import { isMember, myUnit } from './units.ts';
import { planTicket } from './zones.ts';

/** 退房检查表：每一项都要选 正常／有问题／没有这项 */
export const CHECKS = ['power', 'lights', 'aircon', 'paint', 'mould', 'ceiling', 'floor', 'doors', 'windows', 'taps', 'toilet', 'drain', 'heater', 'kitchen', 'furniture', 'appliances', 'cleaning'] as const;
export const inspect = new Hono();
export const LOC_INSPECT = '退房检查', LOC_REPAIR = '退房后维修';

inspect.post('/inspections', need('owner', 'admin'), async c => {
  const b = await body(c), u = me(c);
  return c.json(await tx(async t => {
    const unit = await myUnit(t, c, uuid(b, 'unit_id'));
    if (!unit.active) throw conflict('unit_inactive');
    if ((await t`select 1 from tickets where unit_id = ${unit.id} and job = 'inspection' and (status in ('new','to_schedule','scheduled','in_progress','pending_review','returned') or report_status = 'sent')`).length) throw conflict('inspection_open');
    const ready_from = date(b, 'ready_from'), access = str(b, 'access', { opt: true, max: 1000 });
    const [x] = await t`insert into tickets ${t({ job: 'inspection', fee_sen: await setting(t, 'inspection_sen'), ready_from, unit_id: unit.id, owner_id: unit.owner_id, location: LOC_INSPECT, description: str(b, 'description', { opt: true, max: 2000 }) || '租客退房，检查整间单位',
      contact_name: str(b, 'contact_name', { max: 100 }), contact_phone: str(b, 'contact_phone', { max: 30 }), access_enc: access ? await seal(access) : unit.access_enc, created_by: u.id, member: await isMember(t, unit.id) })} returning *`;
    await audit(t, c, 'inspection_booked', 'ticket', x.id, null, { no: x.no, unit: unit.name, ready_from, fee_sen: x.fee_sen });
    return { id: x.id, no: x.no, status: x.status };
  }));
});

/** 检查表随做随存。价目内的工钱由系统算；价目没有的由管理员在核对时填。 */
inspect.put('/tickets/:id/inspection', need('technician', 'admin'), async c => {
  const b = await body(c), id = pid(c), u = me(c), rows = Array.isArray(b.rows) ? b.rows : [];
  if (rows.length > 80) throw bad('field_invalid', { field: 'rows' });
  await tx(async t => {
    const [x] = await t`select * from tickets where id = ${id} for update`;
    if (!x || (u.role === 'technician' && x.technician_id !== u.id)) throw notFound();
    if (x.job !== 'inspection' || x.status !== (u.role === 'admin' ? 'pending_review' : 'in_progress')) throw conflict('wrong_status', { status: x.status });
    const out: any[] = [], files = new Set<string>();
    for (const r of rows) {
      if (!r || !CHECKS.includes(r.item) || !['ok', 'bad', 'na'].includes(r.result)) throw bad('field_invalid', { field: 'rows' });
      const o: any = { ticket_id: id, position: out.length + 1, item: r.item, result: r.result };
      if (r.result === 'bad') {
        o.place = str(r, 'place', { max: 80 }); o.note = str(r, 'note', { max: 500 }); o.qty = int(r, 'qty', 1, 100);
        o.file_ids = uuids(r, 'file_ids', 10); if (!o.file_ids.length) throw bad('photo_required');
        for (const f of o.file_ids) files.add(f);
        o.material_sen = int(r, 'material_sen', 0); o.material_name = str(r, 'material_name', { opt: o.material_sen === 0, max: 120 });
        if (r.price_item_id) {
          const [p] = await t`select * from price_items where id = ${uuid(r, 'price_item_id')} and active`; if (!p) throw bad('field_invalid', { field: 'price_item_id' });
          Object.assign(o, { price_item_id: p.id, name: p.name_zh, labor_sen: p.labor_sen * o.qty });
        } else o.labor_sen = u.role === 'admin' ? int(r, 'labor_sen', 0) : 0;
      }
      out.push(o);
    }
    for (const k of CHECKS) { const xs = out.filter(o => o.item === k); if (xs.length > 1 && xs.some(o => o.result !== 'bad')) throw bad('field_invalid', { field: 'rows' }); }
    const ids = [...files];
    if (ids.length) {
      const ok = await t`update files set ticket_id = ${id} where id = any(${ids}::uuid[]) and kind = 'work' and (ticket_id = ${id} or (ticket_id is null and uploaded_by = ${u.id})) returning id`;
      if (ok.length !== ids.length) throw bad('file_not_usable');
    }
    const before = u.role === 'admin' ? await t`select item, place, name, qty, labor_sen, material_sen from inspection_items where ticket_id = ${id} and result = 'bad' order by position` : null;
    await t`delete from inspection_items where ticket_id = ${id}`;
    for (const o of out) await t`insert into inspection_items ${t(o)}`;
    if (before) await audit(t, c, 'inspection_edited', 'ticket', id, { faults: before }, { no: x.no, faults: out.filter(o => o.result === 'bad').map(({ item, place, name, qty, labor_sen, material_sen }) => ({ item, place, name, qty, labor_sen, material_sen })) });
  });
  return c.json({ ok: true });
});

/** 提交前：每一项都检查过 */
export async function checkComplete(t: Sql, id: string) {
  const done = new Set((await t`select distinct item from inspection_items where ticket_id = ${id}`).map(r => r.item));
  const left = CHECKS.filter(k => !done.has(k)).length;
  if (left) throw conflict('inspection_incomplete', { left });
}
/** 管理员核对通过：有问题的都要有价钱，才可以给屋主看 */
export async function sendReport(t: Sql, id: string) {
  const bad_ = await t`select * from inspection_items where ticket_id = ${id} and result = 'bad'`;
  if (bad_.some(r => r.labor_sen + r.material_sen <= 0)) throw conflict('inspection_price_missing');
  await t`update tickets set report_status = ${bad_.length ? 'sent' : 'clear'} where id = ${id}`;
}

/** 屋主看报告后决定：选要修的项目（可全部），系统自动开维修单并排期 */
inspect.post('/tickets/:id/inspection/decide', need('owner'), async c => {
  const b = await body(c), id = pid(c), u = me(c), ids = uuids(b, 'item_ids', 80);
  return c.json(await tx(async t => {
    const [x] = await t`select * from tickets where id = ${id} and owner_id = ${u.id} for update`;
    if (!x) throw notFound();
    if (x.report_status !== 'sent') throw conflict('wrong_status', { status: x.status });
    const faults = await t`select i.*, p.code from inspection_items i left join price_items p on p.id = i.price_item_id where i.ticket_id = ${id} and i.result = 'bad' order by i.position`, pick = faults.filter(f => ids.includes(f.id));
    if (pick.length !== ids.length) throw bad('field_invalid', { field: 'item_ids' });
    await t`update inspection_items set agreed = (id = any(${ids}::uuid[])) where ticket_id = ${id} and result = 'bad'`;
    await t`update tickets set report_status = ${pick.length ? 'agreed' : 'declined'}, report_decided_at = now(), report_decided_by = ${u.id} where id = ${id}`;
    const sum = (k: string) => pick.reduce((a, f) => a + f[k], 0), labor_sen = sum('labor_sen'), material_sen = sum('material_sen');
    let out: any = { id: null };
    if (pick.length) {
      const desc = pick.map((f, i) => `${i + 1}. ${f.place}：${f.note}${f.name ? `（${f.code} ${f.name}${f.qty > 1 ? ` × ${f.qty}` : ''}）` : ''}`).join('\n');
      const [k] = await t`insert into tickets ${t({ inspection_id: id, unit_id: x.unit_id, owner_id: x.owner_id, status: 'to_schedule', location: LOC_REPAIR, description: desc, ready_from: x.ready_from,
        contact_name: x.contact_name, contact_phone: x.contact_phone, access_enc: x.access_enc, created_by: u.id, member: await isMember(t, x.unit_id) })} returning *`;
      // 同一价目的数量合在一起，和之后的账单一致
      const lab = new Map<string, any>(); for (const f of pick) if (f.price_item_id) { const o = lab.get(f.price_item_id) ?? { name: f.name, qty: 0, amount: 0 }; o.qty += f.qty; o.amount += f.labor_sen; o.unit = f.labor_sen / f.qty; lab.set(f.price_item_id, o); }
      for (const [pi, o] of lab) await t`insert into ticket_items ${t({ ticket_id: k.id, kind: 'labor', price_item_id: pi, name: o.name, qty: o.qty, unit_sen: o.unit, amount_sen: o.unit * o.qty })}`;
      for (const f of pick) if (f.material_sen > 0) await t`insert into ticket_items ${t({ ticket_id: k.id, kind: 'material', name: f.material_name, qty: 1, unit_sen: f.material_sen, amount_sen: f.material_sen, paid_by: 'technician' })}`;
      const ok = { ticket_id: k.id, status: 'approved', decided_by: u.id, decided_at: new Date(), requested_by: x.technician_id };
      if (material_sen > 0) await t`insert into approvals ${t({ ...ok, kind: 'material', description: pick.filter(f => f.material_sen > 0).map(f => f.material_name).join('、'), material_sen })}`;
      const own = pick.filter(f => !f.price_item_id && f.labor_sen > 0);
      if (own.length) await t`insert into approvals ${t({ ...ok, kind: 'special_quote', description: own.map(f => `${f.place}：${f.note}`).join('、').slice(0, 1000), labor_sen: own.reduce((a, f) => a + f.labor_sen, 0) })}`;
      await t`update tickets set target_date = ${await planTicket(t, k)} where id = ${k.id}`;
      await audit(t, c, 'ticket_created', 'ticket', k.id, null, { no: k.no, inspection: x.no, labor_sen, material_sen });
      out = { id: k.id, no: k.no };
    }
    await audit(t, c, 'inspection_decided', 'ticket', id, null, { no: x.no, agreed: pick.length, of: faults.length, labor_sen, material_sen, repair: out.no ?? null });
    return out;
  }));
});

/** 工单页要用的检查资料。屋主要等管理员核对通过才看到。 */
export async function inspectionOf(t: Sql, x: any, role: string) {
  if (x.job !== 'inspection') return x.inspection_id ? { from: (await t`select id, no from tickets where id = ${x.inspection_id}`)[0] } : {};
  const rows = role === 'owner' && !x.report_status ? [] : await t`select i.*, p.code, p.name_en, p.name_ms from inspection_items i left join price_items p on p.id = i.price_item_id where i.ticket_id = ${x.id} order by i.position`;
  const [repair] = await t`select id, no, status, completed_at from tickets where inspection_id = ${x.id} and status <> 'cancelled'`;
  const fixed = repair && ['completed', 'awaiting_payment', 'payment_review', 'paid'].includes(repair.status), skipped = rows.filter(r => r.agreed === false).length;
  return { checks: CHECKS, rows, repair: repair ?? null, skipped, ready: x.report_status === 'clear' || (x.report_status === 'agreed' && !!fixed && !skipped), fixed: !!fixed,
    surcharge_sen: role === 'technician' || (await isMember(t, x.unit_id)) ? 0 : await setting(t, 'non_member_sen') };
}
/** 检查后开的维修单：工钱不能超过屋主同意的项目 */
export async function agreedLabor(t: Sql, inspectionId: string) {
  const rows = await t`select price_item_id, sum(qty)::int qty, sum(labor_sen)::int sen from inspection_items where ticket_id = ${inspectionId} and agreed and price_item_id is not null group by 1`;
  return new Map(rows.map(r => [r.price_item_id, { qty: r.qty as number, unit: (r.sen / r.qty) as number }]));
}
