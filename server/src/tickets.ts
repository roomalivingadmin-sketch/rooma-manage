import { Hono } from 'hono';
import type { Context } from 'hono';
import { audit, bad, body, conflict, coord, date, db, forbidden, int, isUuid, me, need, notFound, oneOf, pid, seal, setting, str, today, tx, unseal, uuid, uuids } from './core.ts';
import type { Body, Sql, User } from './core.ts';
import { attach } from './files.ts';
import { isMember, myUnit } from './units.ts';
import { planTicket } from './zones.ts';
import { billNoAccess, billRepair } from './money.ts';
import { agreedLabor, checkComplete, inspectionOf, sendReport } from './inspect.ts';

export const tickets = new Hono();
/** 师傅现在是否需要联络人／门锁：只限获派而且还要上门的工单 */
const techCanEnter = (x: any) => ['scheduled', 'in_progress'].includes(x.status) || (x.status === 'returned' && x.returned_to === 'technician');

async function lockTicket(t: Sql, c: Context, id: string) {
  const u = me(c);
  const [x] = await t`select * from tickets where id = ${id} for update`;
  if (!x || (u.role === 'owner' && x.owner_id !== u.id) || (u.role === 'technician' && x.technician_id !== u.id)) throw notFound();
  return x;
}
const mustBe = (x: any, ...s: string[]) => { if (!s.includes(x.status)) throw conflict('wrong_status', { status: x.status }); };

async function setStatus(t: Sql, c: Context | null, x: any, status: string, extra: Record<string, any> = {}, reason = '', action = 'ticket_status_changed') {
  const [n] = await t`update tickets set ${t({ status, returned_to: null, ...extra })} where id = ${x.id} returning *`;
  await audit(t, c, action, 'ticket', x.id, { status: x.status, technician_id: x.technician_id, scheduled_date: x.scheduled_date },
    { no: x.no, status, returned_to: n.returned_to, technician_id: n.technician_id, scheduled_date: n.scheduled_date }, reason);
  return n;
}

// ───────── 同意和费用计算 ─────────
export async function costs(t: Sql, ticketId: string) {
  const [tk] = await t`select job, fee_sen, inspection_id from tickets where id = ${ticketId}`;
  const items: any[] = tk.job === 'inspection' ? [{ id: 'fee', kind: 'labor', name: '退房检查', name_zh: '退房检查', name_en: 'Move-out inspection', name_ms: 'Pemeriksaan keluar', qty: 1, unit_sen: tk.fee_sen, amount_sen: tk.fee_sen }] : await t`select i.*, p.name_ms, p.name_en from ticket_items i left join price_items p on p.id = i.price_item_id where i.ticket_id = ${ticketId} order by i.kind, i.name`;
  const [quote] = await t`select * from approvals where ticket_id = ${ticketId} and kind = 'special_quote' and status = 'approved'`;
  const [mat] = await t`select * from approvals where ticket_id = ${ticketId} and kind = 'material' and status = 'approved'`;
  const pending = await t`select * from approvals where ticket_id = ${ticketId} and status = 'pending'`;
  const sum = (k: string) => items.filter(i => i.kind === k).reduce((a, i) => a + i.amount_sen, 0);
  const material = sum('material') + (quote?.material_sen ?? 0);           // 整张工单累计，不能拆细避开上限
  const threshold: number = tk.inspection_id ? 0 : await setting(t, 'material_threshold_sen');   // 退房报告已列明材料费，超过就要再问屋主
  const agreed = Math.max(threshold, mat?.material_sen ?? 0, quote?.material_sen ?? 0);
  return { items, quote, material, labor: sum('labor') + (quote?.labor_sen ?? 0), consentOk: material <= agreed, pending };
}
async function checkConsent(t: Sql, ticketId: string) {
  const k = await costs(t, ticketId);
  if (k.pending.some(p => p.kind === 'special_quote')) throw conflict('quote_pending');
  if (!k.consentOk) throw conflict('material_consent_required', { material_sen: k.material });
  return k;
}

export async function warranty(t: Sql, x: any) {
  const root = x.root_ticket_id ? (await t`select * from tickets where id = ${x.root_ticket_id}`)[0] : x;
  if (!root.warranty_until) return null;
  const [{ n }] = await t`select count(*)::int n from tickets where root_ticket_id = ${root.id} and status <> 'cancelled'`;
  const free: number = await setting(t, 'warranty_free_visits');
  const [{ ok }] = await t`select today() <= ${root.warranty_until}::date ok`;
  return { root_id: root.id, root_no: root.no, until: root.warranty_until, free, used: n, visits: n + 1, in_period: ok, limit_reached: n >= free };
}

// ───────── 清单和详情 ─────────
tickets.get('/tickets', async c => {
  const u = me(c), s = db();
  const scope = u.role === 'owner' ? s`t.owner_id = ${u.id}` : u.role === 'technician' ? s`(t.technician_id = ${u.id})` : s`true`;
  return c.json(await s`select t.id, t.no, t.status, t.returned_to, t.location, t.description, t.scheduled_date, t.created_at, t.completed_at, t.is_warranty, t.service, t.job, t.report_status, t.target_date, x.zone_id, z.name_zh zone_zh, z.name_en zone_en,
      t.technician_id, t.claimed_by is not null claimed, ${u.role === 'owner' ? s`` : s`t.prep_note,`} x.name unit_name, x.area, x.address, x.lat, x.lng, h.name technician_name
      ${u.role === 'admin' ? s`, o.name owner_name, t.contact_name, t.contact_phone` : s``},
      (select count(*)::int from approvals a where a.ticket_id = t.id and a.status = 'pending') + (t.report_status is not distinct from 'sent')::int pending_approvals
    from tickets t join units x on x.id = t.unit_id left join zones z on z.id = x.zone_id join users o on o.id = t.owner_id left join users h on h.id = t.technician_id
    where ${scope} order by t.created_at desc limit 1000`);
});

/** 附近可接手的工单：最多 10 张，只有地区和问题，没有地址、电话、门锁资料 */
tickets.get('/tickets/pool', need('technician'), async c => {
  const u = me(c);
  if (!(await setting(db(), 'technician_claim'))) throw forbidden('claim_off');   // 师傅自行接单：以后才开通
  return c.json(await db()`with mine as (select distinct x.area from tickets t join units x on x.id = t.unit_id where t.technician_id = ${u.id} and t.status in ('scheduled','in_progress'))
    select t.id, t.no, t.location, t.description, t.created_at, t.is_warranty, x.area, x.postcode, x.area in (select area from mine) nearby
    from tickets t join units x on x.id = t.unit_id where t.status = 'to_schedule'
      and not exists (select 1 from approvals a where a.ticket_id = t.id and a.status = 'pending')
    order by nearby desc, t.created_at limit 10`);
});

tickets.get('/tickets/:id', async c => {
  const u = me(c), id = pid(c), t = db();
  const [x] = await t`select t.*, x.name unit_name, x.address, x.area, x.postcode, x.lat, x.lng, z.name_zh zone_zh, z.name_en zone_en, o.name owner_name, o.phone owner_phone, o.lang owner_lang, h.name technician_name, h.phone technician_phone, k.name claimed_by_name, r.no root_no,
      exists(select 1 from service_periods p where p.unit_id = t.unit_id and p.status = 'active' and today() between p.start_date and p.end_date) in_service
    from tickets t join units x on x.id = t.unit_id left join zones z on z.id = x.zone_id join users o on o.id = t.owner_id left join users h on h.id = t.technician_id left join users k on k.id = t.claimed_by left join tickets r on r.id = t.root_ticket_id where t.id = ${id}`;
  if (!x || (u.role === 'owner' && x.owner_id !== u.id) || (u.role === 'technician' && x.technician_id !== u.id)) throw notFound();
  const k = await costs(t, id);
  const { access_enc, claimed_by, created_by, ...o } = x as any;
  o.has_access = !!access_enc;
  if (u.role === 'technician') {
    delete o.owner_name; delete o.owner_phone; delete o.owner_id; delete o.in_service;
    if (!techCanEnter(x)) { delete o.contact_name; delete o.contact_phone; o.has_access = false; }
  }
  if (u.role === 'owner') { delete o.technician_phone; delete o.prep_note; }
  o.wait_min = await setting(t, 'no_access_wait_min'); o.no_access_sen = await setting(t, 'no_access_sen'); o.surcharge_sen = x.member || x.is_warranty || x.job === 'inspection' ? 0 : await setting(t, 'non_member_sen'); o.warranty_days = await setting(t, 'warranty_days');
  o.can_view_access = o.has_access && (u.role === 'admin' || u.role === 'technician');
  o.items = k.items; o.labor_sen = k.labor; o.material_sen = k.material; o.consent_ok = k.consentOk;
  o.approvals = await t`select a.*, d.name decided_by_name from approvals a left join users d on d.id = a.decided_by where a.ticket_id = ${id} order by a.requested_at desc`;
  o.visits = await t`select v.id, v.kind, v.visited_at, v.arrived_at, v.note, v.status, v.review_note, h.name technician_name, (select b.no from bills b where b.visit_id = v.id and b.status <> 'void') bill_no from visits v join users h on h.id = v.technician_id where v.ticket_id = ${id} order by v.visited_at`;
  o.files = await t`select id, kind, visit_id, mime, created_at from files where ticket_id = ${id} order by created_at`;
  if (x.inspection_id) o.files = [...await t`select id, 'issue' kind, null visit_id, mime, created_at from files where id in (select unnest(i.file_ids) from inspection_items i where i.ticket_id = ${x.inspection_id} and i.agreed) order by created_at`, ...o.files];   // 检查时拍的问题照片
  o.warranty = await warranty(t, x); o.inspection = await inspectionOf(t, x, u.role);
  o.returns = await t`select id, no, status, created_at, completed_at from tickets where root_ticket_id = ${x.root_ticket_id ?? id} order by created_at`;
  if (u.role !== 'technician') o.bills = await t`select id, no, kind, status, total_sen, due_date from bills where ticket_id = ${id} or visit_id in (select id from visits where ticket_id = ${id}) order by created_at`;
  return c.json(o);
});

/** 门锁／进门资料：管理员，或获派而且尚未完工的师傅。每次查看都留纪录。 */
tickets.post('/tickets/:id/access', need('admin', 'technician'), async c => {
  const u = me(c), id = pid(c);
  const [x] = await db()`select * from tickets where id = ${id}`;
  if (!x || (u.role === 'technician' && (x.technician_id !== u.id || !techCanEnter(x)))) throw notFound();
  await audit(db(), c, 'access_viewed', 'ticket', id);
  return c.json({ access: await unseal(x.access_enc) });
});

// ───────── 报修 ─────────
tickets.post('/tickets', need('owner', 'admin'), async c => {
  const b = await body(c), u = me(c);
  return c.json(await tx(async t => {
    const unit = await myUnit(t, c, uuid(b, 'unit_id'));
    if (!unit.active) throw conflict('unit_inactive');
    const photos = uuids(b, 'file_ids', 10);
    if (!photos.length && u.role === 'owner') throw bad('photo_required');
    const access = str(b, 'access', { opt: true, max: 1000 });
    const [x] = await t`insert into tickets ${t({ unit_id: unit.id, owner_id: unit.owner_id, location: str(b, 'location', { max: 80 }), description: str(b, 'description', { max: 2000 }),
      contact_name: str(b, 'contact_name', { max: 100 }), contact_phone: str(b, 'contact_phone', { max: 30 }), access_enc: access ? await seal(access) : unit.access_enc, created_by: u.id, service: b.service === 'emergency' ? 'emergency' : 'normal', member: await isMember(t, unit.id) })} returning *`;
    await attach(t, u, photos, 'issue', { ticket_id: x.id });
    await audit(t, c, 'ticket_created', 'ticket', x.id, null, { no: x.no, unit: unit.name, location: x.location, service: x.service, member: x.member });
    return { id: x.id, no: x.no, status: x.status };
  }));
});

/** 屋主补资料后重新提交 */
tickets.patch('/tickets/:id', need('owner', 'admin'), async c => {
  const b = await body(c), id = pid(c);
  await tx(async t => {
    const x = await lockTicket(t, c, id);
    if (!(x.status === 'new' || (x.status === 'returned' && x.returned_to === 'owner'))) throw conflict('wrong_status', { status: x.status });
    const access = str(b, 'access', { opt: true, max: 1000 });
    await attach(t, me(c), uuids(b, 'file_ids', 10), 'issue', { ticket_id: id });
    await setStatus(t, c, x, 'new', { location: x.job === 'inspection' ? x.location : str(b, 'location', { max: 80 }), description: str(b, 'description', { max: 2000 }), contact_name: str(b, 'contact_name', { max: 100 }),
      contact_phone: str(b, 'contact_phone', { max: 30 }), ...(access ? { access_enc: await seal(access) } : {}) }, '', 'ticket_resubmitted');
  });
  return c.json({ ok: true });
});

/** 保固返修：完工后几天内、同一地方可免费再上门几次（设定值，目前 15 天 1 次） */
tickets.post('/tickets/:id/warranty', need('owner', 'admin'), async c => {
  const b = await body(c), id = pid(c), u = me(c);
  return c.json(await tx(async t => {
    const x0 = await lockTicket(t, c, id);
    const root = x0.root_ticket_id ? await lockTicket(t, c, x0.root_ticket_id) : x0;
    const w = await warranty(t, root);
    if (!w) throw conflict('no_warranty');
    if (!w.in_period) throw conflict('warranty_expired', { until: w.until });
    if (w.limit_reached) throw conflict('warranty_limit', { used: w.used });
    if ((await t`select 1 from tickets where root_ticket_id = ${root.id} and status not in ('cancelled','completed','awaiting_payment','payment_review','paid')`).length) throw conflict('warranty_open');
    const photos = uuids(b, 'file_ids', 10);
    if (!photos.length && u.role === 'owner') throw bad('photo_required');
    const access = str(b, 'access', { opt: true, max: 1000 });
    const [x] = await t`insert into tickets ${t({ unit_id: root.unit_id, owner_id: root.owner_id, location: root.location, description: str(b, 'description', { max: 2000 }), contact_name: str(b, 'contact_name', { max: 100 }),
      contact_phone: str(b, 'contact_phone', { max: 30 }), access_enc: access ? await seal(access) : root.access_enc, is_warranty: true, root_ticket_id: root.id, created_by: u.id })} returning *`;
    await attach(t, u, photos, 'issue', { ticket_id: x.id });
    await audit(t, c, 'warranty_return_created', 'ticket', x.id, null, { no: x.no, root: root.no, free_visit: w.used + 1, of: w.free });
    return { id: x.id, no: x.no, status: x.status };
  }));
});

/** 屋主回复更换新品建议 */
tickets.post('/tickets/:id/replacement', need('owner'), async c => {
  const b = await body(c), id = pid(c), r = b.accept === true ? 'accepted' : 'declined';
  await tx(async t => {
    const x = await lockTicket(t, c, id);
    if (!x.replacement_advised) throw conflict('wrong_status');
    await t`update tickets set replacement_response = ${r} where id = ${id}`;
    await audit(t, c, 'replacement_' + r, 'ticket', id, { response: x.replacement_response }, { response: r, advice: x.replacement_advised });
  });
  return c.json({ ok: true });
});

// ───────── 管理员审核、取消 ─────────
tickets.post('/tickets/:id/review', need('admin'), async c => {
  const b = await body(c), id = pid(c), a = oneOf(b, 'action', ['accept', 'return']);
  await tx(async t => {
    const x = await lockTicket(t, c, id);
    mustBe(x, 'new');
    if (a === 'accept') await setStatus(t, c, x, 'to_schedule', { target_date: await planTicket(t, x) });
    else await setStatus(t, c, x, 'returned', { returned_to: 'owner', note: str(b, 'note', { max: 500 }) }, str(b, 'note', { max: 500 }));
  });
  return c.json({ ok: true });
});
/** 管理员改预计上门日，或改成紧急／普通 */
tickets.post('/tickets/:id/plan', need('admin'), async c => {
  const b = await body(c), id = pid(c), service = oneOf(b, 'service', ['normal', 'emergency']);
  await tx(async t => {
    const x = await lockTicket(t, c, id);
    mustBe(x, 'new', 'to_schedule');
    const target_date = service === 'emergency' || x.status === 'new' ? null : b.target_date ? date(b, 'target_date') : await planTicket(t, { ...x, service });
    await t`update tickets set ${t({ service, target_date })} where id = ${id}`;
    await audit(t, c, 'ticket_planned', 'ticket', id, { service: x.service, target_date: x.target_date }, { no: x.no, service, target_date });
  });
  return c.json({ ok: true });
});
tickets.post('/tickets/:id/cancel', need('admin', 'owner'), async c => {
  const b = await body(c), id = pid(c), reason = str(b, 'reason', { max: 500 });
  await tx(async t => {
    const x = await lockTicket(t, c, id);
    if (me(c).role === 'owner' && !['new', 'to_schedule'].includes(x.status) && !(x.status === 'returned' && x.returned_to === 'owner')) throw conflict('wrong_status', { status: x.status });
    mustBe(x, 'new', 'to_schedule', 'scheduled', 'in_progress', 'returned');
    await t`update approvals set status = 'superseded' where ticket_id = ${id} and status = 'pending'`;
    await setStatus(t, c, x, 'cancelled', { note: reason }, reason);
  });
  return c.json({ ok: true });
});

// ───────── 行程 ─────────
const place = (b: Body) => ({
  start_address: str(b, 'start_address', { opt: true }), start_lat: coord(b, 'start_lat', 90), start_lng: coord(b, 'start_lng', 180),
  end_address: str(b, 'end_address', { opt: true }), end_lat: coord(b, 'end_lat', 90), end_lng: coord(b, 'end_lng', 180),
});
async function getItinerary(t: Sql, day: string, tech: string, by: string | null) {
  await t`insert into itineraries(date, technician_id, start_address, start_lat, start_lng, end_address, end_lat, end_lng, updated_by)
    select ${day}, id, start_address, start_lat, start_lng, end_address, end_lat, end_lng, ${by} from users where id = ${tech} on conflict do nothing`;
  return (await t`select * from itineraries where date = ${day} and technician_id = ${tech} for update`)[0];
}

tickets.get('/itineraries', need('admin', 'technician'), async c => {
  const u = me(c), s = db(), day = date({ d: c.req.query('date') }, 'd');
  const tech = u.role === 'technician' ? u.id : c.req.query('technician_id');
  if (tech && !isUuid(tech)) throw bad('field_invalid', { field: 'technician_id' });
  return c.json(await s`select i.*, h.name technician_name, k.name updated_by_name,
      coalesce((select json_agg(json_build_object('ticket_id', t.id, 'no', t.no, 'status', t.status, 'location', t.location, 'description', t.description, 'prep_note', t.prep_note, 'unit_name', x.name, 'area', x.area,
          'address', x.address, 'lat', x.lat, 'lng', x.lng, 'current', t.technician_id = i.technician_id and t.scheduled_date = i.date) order by p.position)
        from itinerary_stops p join tickets t on t.id = p.ticket_id join units x on x.id = t.unit_id
        where p.itinerary_id = i.id ${u.role === 'technician' ? s`and t.technician_id = ${u.id}` : s``}), '[]') stops
    from itineraries i join users h on h.id = i.technician_id left join users k on k.id = i.updated_by
    where i.date = ${day} ${tech ? s`and i.technician_id = ${tech}` : s``} order by h.name`);
});

/** 保存某天某师傅的整条行程（工单和次序）。自动派工时 c 是 null。 */
async function saveItinerary(t: Sql, c: Context | null, day: string, tech: string, ids: string[], prep: any = {}) {
  const by = c ? me(c).id : null;
  if (!(await t`select 1 from users where id = ${tech} and role = 'technician' and status = 'active'`).length) throw bad('field_invalid', { field: 'technician_id' });
  const it = await getItinerary(t, day, tech, by);
  const old = await t`select p.ticket_id, t.no from itinerary_stops p join tickets t on t.id = p.ticket_id where p.itinerary_id = ${it.id} order by p.position`;
  const nos: string[] = [];
  const history: string[] = [];   // 已取消／空跑后重排的旧站点：保留在当天纪录，不影响新安排
  // 固定次序加锁，避免两个管理员同时排同一批工单时互相卡住
  const all = [...new Set([...ids, ...old.map(o => o.ticket_id)])].sort();
  const byId = new Map((await t`select * from tickets where id = any(${all}::uuid[]) order by id for update`).map(x => [x.id, x]));
  for (const id of ids) {
    const x = byId.get(id); if (!x) throw notFound();
    const here = x.technician_id === tech && x.scheduled_date === day;
    if (here && ['in_progress', 'pending_review', 'completed', 'awaiting_payment', 'payment_review', 'paid', 'returned'].includes(x.status)) { nos.push(x.no); continue; }
    if (!(x.status === 'returned' && x.returned_to === 'technician')) mustBe(x, 'new', 'to_schedule', 'scheduled', 'in_progress');
    if (!here || x.status !== 'scheduled') {
      if (x.scheduled_date) await t`delete from itinerary_stops p using itineraries i where p.itinerary_id = i.id and p.ticket_id = ${id} and i.date = ${x.scheduled_date} and i.id <> ${it.id}`;
      await setStatus(t, c, x, 'scheduled', { technician_id: tech, scheduled_date: day, arrived_at: null, ...(x.technician_id === tech ? {} : { claimed_by: null, claimed_at: null }) });
    }
    nos.push(x.no);
  }
  for (const o of old) if (!ids.includes(o.ticket_id)) {
    const x = byId.get(o.ticket_id)!;
    if (x.technician_id === tech && x.scheduled_date === day) {
      if (x.status !== 'scheduled') throw conflict('stop_started', { no: x.no });
      await setStatus(t, c, x, 'to_schedule', { technician_id: null, scheduled_date: null, arrived_at: null, claimed_by: null, claimed_at: null });
    } else history.push(o.ticket_id);
  }
  for (const id of ids) if (typeof prep[id] === 'string') await t`update tickets set prep_note = ${str(prep, id, { opt: true, max: 500 })} where id = ${id}`;
  await t`delete from itinerary_stops where itinerary_id = ${it.id}`;
  for (const [i, id] of [...ids, ...history].entries()) await t`insert into itinerary_stops values (${it.id}, ${id}, ${i + 1})`;
  await t`update itineraries set updated_by = ${by}, updated_at = now() where id = ${it.id}`;
  await audit(t, c, 'itinerary_saved', 'itinerary', it.id, { stops: old.map(o => o.no) }, { date: day, technician_id: tech, stops: nos });
}
tickets.put('/itineraries', need('admin'), async c => {
  const b = await body(c), day = date(b, 'date'), tech = uuid(b, 'technician_id'), ids = uuids(b, 'ticket_ids', 30), prep = b.prep && typeof b.prep === 'object' ? b.prep : {};
  await tx(t => saveItinerary(t, c, day, tech, ids, prep));
  return c.json({ ok: true });
});

/** 自动派工：把某一天该跑的普通单派给该区负责的师傅（没指定而只有一位师傅时就派给他），并排好大概路线。已经排好的次序不动，只接在后面。 */
export async function autoDispatch(c: Context | null, day: string) {
  return tx(async t => {
    await t`select pg_advisory_xact_lock(hashtext('auto_dispatch'))`;
    const techs = (await t`select id, name from users where role = 'technician' and status = 'active'`), only = techs.length === 1 ? techs[0].id : null;
    const rows = await t`select k.id, z.technician_id, z.daily_cap, z.id zone_id from tickets k join units x on x.id = k.unit_id join zones z on z.id = x.zone_id
      where k.status = 'to_schedule' and k.service = 'normal' and k.target_date <= ${day} and z.active and z.weekday = extract(isodow from ${day}::date)
        and not exists (select 1 from approvals a where a.ticket_id = k.id and a.status = 'pending') order by k.target_date, k.created_at`;
    const plan = new Map<string, string[]>(); let skipped = 0;
    for (const r of rows) { const who = techs.some(x => x.id === r.technician_id) ? r.technician_id : only; if (!who) { skipped++; continue; } plan.set(who, [...(plan.get(who) ?? []), r.id]); }
    let assigned = 0;
    for (const [who, add] of plan) {
      const now = (await t`select p.ticket_id id from itinerary_stops p join itineraries i on i.id = p.itinerary_id join tickets k on k.id = p.ticket_id where i.date = ${day} and i.technician_id = ${who} and k.technician_id = ${who} and k.scheduled_date = ${day} order by p.position`).map(x => x.id);
      const take = add.slice(0, Math.max(0, 30 - now.length)); skipped += add.length - take.length; if (!take.length) continue;
      const route = (await suggestRoute(t, day, who, take)).ticket_ids;
      await saveItinerary(t, c, day, who, [...now, ...route]); assigned += route.length;
    }
    return { assigned, skipped };
  });
}
tickets.post('/itineraries/auto', need('admin'), async c => c.json(await autoDispatch(c, date(await body(c), 'date'))));

/** 师傅设定当天的出发地和结束地 */
tickets.put('/itineraries/places', need('technician'), async c => {
  const b = await body(c), day = date(b, 'date'), u = me(c);
  await tx(async t => {
    const it = await getItinerary(t, day, u.id, u.id);
    const n = place(b);
    await t`update itineraries set ${t({ ...n, updated_by: u.id })}, updated_at = now() where id = ${it.id}`;
    await audit(t, c, 'itinerary_places_set', 'itinerary', it.id, { start: it.start_address, end: it.end_address }, { date: day, start: n.start_address, end: n.end_address });
  });
  return c.json({ ok: true });
});

type P = { lat: number; lng: number };
const km = (a: P, b: P) => {
  const r = Math.PI / 180, h = Math.sin((b.lat - a.lat) * r / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin((b.lng - a.lng) * r / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};
/** 直线距离排序：最近邻 + 2-opt。没有接地图路线 API，不是即时路况。 */
export function orderByDistance<T extends P>(pts: T[], start: P | null, end: P | null): { order: T[]; km: number } {
  const len = (o: T[]) => { const full: P[] = [...(start ? [start] : []), ...o, ...(end ? [end] : [])]; return full.slice(1).reduce((a, p, i) => a + km(full[i], p), 0); };
  let best: T[] | null = null;
  for (const first of start ? [null] : pts) {
    const left = [...pts], o: T[] = []; let cur: P | null = start;
    if (first) { o.push(first); left.splice(left.indexOf(first), 1); cur = first; }
    while (left.length) { left.sort((a, b) => km(cur!, a) - km(cur!, b)); cur = left.shift()!; o.push(cur as T); }
    for (let go = true; go;) {
      go = false;
      for (let i = 0; i < o.length - 1; i++) for (let j = i + 1; j < o.length; j++) {
        const n = [...o.slice(0, i), ...o.slice(i, j + 1).reverse(), ...o.slice(j + 1)];
        if (len(n) < len(o) - 1e-9) { o.splice(0, o.length, ...n); go = true; }
      }
    }
    if (!best || len(o) < len(best)) best = o;
  }
  return { order: best ?? [], km: len(best ?? []) };
}
async function suggestRoute(t: Sql, day: string, tech: string, ids: string[]) {
  const rows = await t`select t.id, t.no, x.area, x.postcode, x.lat, x.lng from tickets t join units x on x.id = t.unit_id where t.id = any(${ids}::uuid[])`;
  const [from] = await t`select coalesce(i.start_lat, u.start_lat) start_lat, coalesce(i.start_lng, u.start_lng) start_lng, coalesce(i.end_lat, u.end_lat) end_lat, coalesce(i.end_lng, u.end_lng) end_lng
    from users u left join itineraries i on i.technician_id = u.id and i.date = ${day} where u.id = ${tech}`;
  const has = rows.filter(r => r.lat != null && r.lng != null) as any[], none = rows.filter(r => r.lat == null || r.lng == null);
  const pt = (a: any, z: any) => (a != null && z != null ? { lat: a, lng: z } : null);
  const r = orderByDistance(has, pt(from?.start_lat, from?.start_lng), pt(from?.end_lat, from?.end_lng));
  // 没有座标的：放在同地区工单后面；找不到同区就排在最后（按地区、邮编）
  const out: any[] = [...r.order];
  for (const n of [...none].sort((a, z) => (a.area + a.postcode).localeCompare(z.area + z.postcode))) {
    let at = -1; out.forEach((o, i) => { if (o.area === n.area) at = i; });
    at < 0 ? out.push(n) : out.splice(at + 1, 0, n);
  }
  return { ticket_ids: out.map(o => o.id) as string[], straight_km: none.length || !has.length ? null : Math.round(r.km * 10) / 10, no_coords: none.map(n => n.no), has_start: from?.start_lat != null };
}
tickets.post('/itineraries/suggest', need('admin'), async c => {
  const b = await body(c); return c.json(await suggestRoute(db(), date(b, 'date'), uuid(b, 'technician_id'), uuids(b, 'ticket_ids', 30)));
});

// ───────── 师傅 ─────────
tickets.post('/tickets/:id/claim', need('technician'), async c => {
  const id = pid(c), u = me(c);
  if (!(await setting(db(), 'technician_claim'))) throw forbidden('claim_off');
  await tx(async t => {
    const [x] = await t`select * from tickets where id = ${id} for update`;
    if (!x) throw notFound();
    if (x.status !== 'to_schedule') throw conflict('already_taken');
    if ((await t`select 1 from approvals where ticket_id = ${id} and status = 'pending'`).length) throw conflict('quote_pending');
    const [{ d }] = await t`select today() d`;
    const it = await getItinerary(t, d, u.id, u.id);
    await setStatus(t, c, x, 'scheduled', { technician_id: u.id, scheduled_date: d, claimed_by: u.id, claimed_at: new Date() }, '师傅自行接手', 'ticket_claimed');
    await t`insert into itinerary_stops select ${it.id}, ${id}, coalesce(max(position), 0) + 1 from itinerary_stops where itinerary_id = ${it.id} on conflict do nothing`;
  });
  return c.json({ ok: true });
});
tickets.post('/tickets/:id/start', need('technician'), async c => {
  const id = pid(c);
  await tx(async t => {
    const x = await lockTicket(t, c, id);
    if (x.status !== 'scheduled' && !(x.status === 'returned' && x.returned_to === 'technician')) throw conflict('wrong_status', { status: x.status });
    if ((await t`select 1 from approvals where ticket_id = ${id} and kind = 'special_quote' and status = 'pending'`).length) throw conflict('quote_pending');
    await setStatus(t, c, x, 'in_progress', { started_at: x.started_at ?? new Date(), arrived_at: x.arrived_at ?? new Date() });
  });
  return c.json({ ok: true });
});

/** 师傅按「到场」：开始计算等候时间。只可在安排的日子（或之后）按，重复按不会重新计时。 */
tickets.post('/tickets/:id/arrive', need('technician'), async c => {
  const id = pid(c);
  await tx(async t => {
    const x = await lockTicket(t, c, id);
    if (x.status !== 'scheduled') throw conflict('wrong_status', { status: x.status });
    if (x.scheduled_date > await today(t)) throw conflict('not_today');
    if (x.arrived_at) return;
    await t`update tickets set arrived_at = now() where id = ${id}`;
    await audit(t, c, 'technician_arrived', 'ticket', id, null, { no: x.no });
  });
  return c.json({ ok: true });
});

/** 填写维修项目和材料。工钱由价目表决定；材料累计超过上限会自动向屋主要求同意 */
tickets.put('/tickets/:id/items', need('technician', 'admin'), async c => {
  const b = await body(c), id = pid(c), u = me(c);
  return c.json(await tx(async t => {
    const x = await lockTicket(t, c, id);
    u.role === 'admin' ? mustBe(x, 'in_progress', 'pending_review', 'completed') : mustBe(x, 'in_progress');
    if (x.is_warranty) throw conflict('warranty_no_charge');
    if (x.job === 'inspection') throw conflict('wrong_status');
    const cap = x.inspection_id ? await agreedLabor(t, x.inspection_id) : null;
    if ((await t`select 1 from bills where ticket_id = ${id} and status <> 'void'`).length) throw conflict('already_billed');
    const before = await t`select kind, name, qty, unit_sen from ticket_items where ticket_id = ${id}`;
    await t`delete from ticket_items where ticket_id = ${id}`;
    const labor = Array.isArray(b.labor) ? b.labor.slice(0, 30) : [], mats = Array.isArray(b.materials) ? b.materials.slice(0, 30) : [];
    for (const l of labor) {
      const [p] = await t`select * from price_items where id = ${uuid(l ?? {}, 'price_item_id')} and active`;
      if (!p) throw bad('field_invalid', { field: 'price_item_id' });
      const qty = int(l, 'qty', 1, 100), a = cap?.get(p.id);
      if (cap) { if (!a || qty > a.qty) throw conflict('over_agreed'); p.labor_sen = a.unit; }   // 照屋主同意的价钱
      await t`insert into ticket_items ${t({ ticket_id: id, kind: 'labor', price_item_id: p.id, name: p.name_zh, qty, unit_sen: p.labor_sen, amount_sen: p.labor_sen * qty, added_by: u.id })}`;
    }
    for (const m of mats) {
      const qty = int(m ?? {}, 'qty', 1, 1000), unit_sen = int(m, 'unit_sen', 1);
      await t`insert into ticket_items ${t({ ticket_id: id, kind: 'material', name: str(m, 'name', { max: 120 }), qty, unit_sen, amount_sen: unit_sen * qty, added_by: u.id, paid_by: m.paid_by === 'company' ? 'company' : 'technician' })}`;
    }
    let k = await costs(t, id);
    const live = k.pending.find(p => p.kind === 'material');
    let asked = false;
    if (k.consentOk) { if (live) await t`update approvals set status = 'superseded' where id = ${live.id}`; }
    else if (!live || live.material_sen !== k.material) {
      if (live) await t`update approvals set status = 'superseded' where id = ${live.id}`;
      const names = k.items.filter(i => i.kind === 'material').map(i => `${i.name} × ${i.qty}`).join('、');
      await t`insert into approvals ${t({ ticket_id: id, kind: 'material', description: names, material_sen: k.material, requested_by: u.id })}`;
      asked = true;
    }
    await audit(t, c, 'ticket_items_saved', 'ticket', id, { items: before }, { labor_sen: k.labor, material_sen: k.material, consent_required: !k.consentOk, items: k.items.map(i => ({ name: i.name, qty: i.qty, unit_sen: i.unit_sen })) });
    return { labor_sen: k.labor, material_sen: k.material, consent_ok: k.consentOk, consent_requested: asked };
  }));
});

/** 特殊报价（只有管理员可建立） */
tickets.post('/tickets/:id/quote', need('admin'), async c => {
  const b = await body(c), id = pid(c);
  await tx(async t => {
    const x = await lockTicket(t, c, id);
    mustBe(x, 'new', 'to_schedule', 'scheduled', 'in_progress', 'returned');
    if (x.job === 'inspection' || x.inspection_id) throw conflict('over_agreed');
    const labor_sen = int(b, 'labor_sen'), material_sen = int(b, 'material_sen');
    if (labor_sen + material_sen <= 0) throw bad('field_invalid', { field: 'labor_sen' });
    await t`update approvals set status = 'superseded' where ticket_id = ${id} and kind = 'special_quote' and status = 'pending'`;
    const [a] = await t`insert into approvals ${t({ ticket_id: id, kind: 'special_quote', description: str(b, 'description', { max: 1000 }), labor_sen, material_sen, requested_by: me(c).id })} returning *`;
    await audit(t, c, 'quote_created', 'approval', a.id, null, { ticket: x.no, labor_sen, material_sen });
  });
  return c.json({ ok: true });
});
tickets.post('/approvals/:id/decide', need('owner'), async c => {
  const b = await body(c), id = pid(c), u = me(c), ok = b.approve === true;
  if (typeof b.approve !== 'boolean') throw bad('field_invalid', { field: 'approve' });
  await tx(async t => {
    const [r] = await t`select ticket_id from approvals where id = ${id}`;
    if (!r) throw notFound();
    const x = await lockTicket(t, c, r.ticket_id);
    const [a] = await t`select * from approvals where id = ${id} for update`;
    if (a.status !== 'pending') throw conflict('wrong_status', { status: a.status });
    if (ok) await t`update approvals set status = 'superseded' where ticket_id = ${x.id} and kind = ${a.kind} and status = 'approved'`;
    const [n] = await t`update approvals set status = ${ok ? 'approved' : 'rejected'}, decided_by = ${u.id}, decided_at = now(), note = ${str(b, 'note', { opt: true, max: 500 })} where id = ${id} returning *`;
    await audit(t, c, ok ? 'approval_given' : 'approval_rejected', 'approval', id, { status: 'pending' },
      { ticket: x.no, kind: a.kind, labor_sen: a.labor_sen, material_sen: a.material_sen, decided_at: n.decided_at });
  });
  return c.json({ ok: true });
});

/** 师傅提交：完工，或到场但无法进入（空跑）。两种都必须有照片。 */
tickets.post('/tickets/:id/submit', need('technician'), async c => {
  const b = await body(c), id = pid(c), u = me(c), kind = oneOf(b, 'kind', ['repair', 'no_access']);
  await tx(async t => {
    const x = await lockTicket(t, c, id);
    kind === 'repair' ? mustBe(x, 'in_progress') : mustBe(x, 'scheduled', 'in_progress');
    const photos = uuids(b, 'file_ids', 10);
    if (!photos.length) throw bad('photo_required');
    if (kind === 'repair') {
      if (x.job === 'inspection') await checkComplete(t, id);
      const k = await checkConsent(t, id);
      if (!x.is_warranty && !k.items.length && !k.quote) throw bad('items_required');
    }
    if (kind === 'no_access') {   // 空单：要先到场、等满时间、联络过，才可以离开
      if (!x.arrived_at) throw conflict('arrive_first');
      const wait: number = await setting(t, 'no_access_wait_min'), left = Math.ceil(wait - (Date.now() - x.arrived_at.getTime()) / 60000);
      if (left > 0) throw conflict('wait_not_over', { left });
      if (b.called !== true) throw bad('call_required');
    }
    const [v] = await t`insert into visits ${t({ ticket_id: id, technician_id: u.id, kind, arrived_at: x.arrived_at, tech_bp: u.share_bp, note: str(b, 'note', { max: 1000 }) })} returning *`;
    await attach(t, u, photos, 'work', { ticket_id: id, visit_id: v.id });
    const advice = x.job === 'inspection' ? '' : str(b, 'replacement_advised', { opt: true, max: 500 });
    // 报修后才付清会员费的，也算会员价；报修时已是会员的不受影响
    const member = x.member || await isMember(t, x.unit_id); if (member !== x.member) await t`update tickets set member = ${member} where id = ${id}`;
    await setStatus(t, c, x, 'pending_review', advice ? { replacement_advised: advice, replacement_response: null } : {}, '', kind === 'repair' ? 'work_submitted' : 'no_access_submitted');
  });
  return c.json({ ok: true });
});

/** 管理员核对师傅提交的证明 */
tickets.post('/tickets/:id/verify', need('admin'), async c => {
  const b = await body(c), id = pid(c);
  if (typeof b.approve !== 'boolean') throw bad('field_invalid', { field: 'approve' });
  return c.json(await tx(async t => {
    const x = await lockTicket(t, c, id);
    mustBe(x, 'pending_review');
    const [v] = await t`select * from visits where ticket_id = ${id} and status = 'submitted'`;
    if (!v) throw conflict('wrong_status');
    const note = str(b, 'note', { opt: !!b.approve, max: 500 });
    await t`update visits set status = ${b.approve ? 'approved' : 'rejected'}, review_note = ${note}, reviewed_by = ${me(c).id}, reviewed_at = now() where id = ${v.id}`;
    if (!b.approve) await setStatus(t, c, x, 'returned', { returned_to: 'technician', note }, note, 'work_rejected');
    else if (v.kind === 'repair') {
      await checkConsent(t, id);
      await setStatus(t, c, x, 'completed', { completed_at: new Date() }, note, 'work_verified');
      if (x.job === 'inspection') { await sendReport(t, id); if (x.fee_sen > 0) return { visit_id: v.id, kind: v.kind, bill_no: (await billRepair(t, c, id)).no }; }
      else if (!x.is_warranty) await t`update tickets set warranty_until = (today() + make_interval(days => ${await setting(t, 'warranty_days')}))::date where id = ${id}`;
    } else {
      const next = oneOf(b, 'next', ['to_schedule', 'cancelled']);
      // 重新安排：自动排到该区下一次上门的日子
      const target_date = next === 'to_schedule' ? await planTicket(t, x) : null;
      await setStatus(t, c, x, next, { technician_id: null, scheduled_date: null, arrived_at: null, target_date, claimed_by: null, claimed_at: null, ...(next === 'cancelled' ? { note: note || '无法进入' } : {}) }, note, 'no_access_verified');
    }
    const bill = v.kind === 'no_access' && b.approve && b.charge === true ? await billNoAccess(t, c, v.id) : null;
    return { visit_id: v.id, kind: v.kind, bill_no: bill?.no ?? null };
  }));
});
