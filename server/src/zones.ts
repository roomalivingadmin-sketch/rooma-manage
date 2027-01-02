import { Hono } from 'hono';
import { audit, body, db, int, me, need, notFound, pid, setting, str, tx, uuid } from './core.ts';
import type { Body, Sql } from './core.ts';

export const zones = new Hono();

/** 该区下一次上门的日子：最快明天，当天满了就排再下一个星期 */
export async function nextZoneDate(t: Sql, zoneId: string | null, except: string | null = null, from: string | null = null): Promise<string | null> {
  if (!zoneId) return null;
  const [r] = await t`with z as (select * from zones where id = ${zoneId} and active)
    select d::date d from z, generate_series(greatest(today() + 1, ${from}::date), greatest(today() + 1, ${from}::date) + 181, interval '1 day') d
    where extract(isodow from d) = z.weekday and (select count(*) from tickets t join units x on x.id = t.unit_id
      where x.zone_id = z.id and t.service = 'normal' and t.status <> 'cancelled' and (${except}::uuid is null or t.id <> ${except}::uuid) and coalesce(t.scheduled_date, t.target_date) = d::date) < z.daily_cap
    order by d limit 1`;
  return r?.d ?? null;
}
/** 排期前先锁住该区，两张单同时接受也不会超过每天上限 */
export async function planTicket(t: Sql, x: any) {
  if (x.service !== 'normal') return null;
  const [u] = await t`select zone_id from units where id = ${x.unit_id}`;
  if (!u.zone_id) return null;
  await t`select 1 from zones where id = ${u.zone_id} for update`;
  return nextZoneDate(t, u.zone_id, x.id, x.ready_from ?? null);
}

/** 屋主报修前要知道的：各区上门日、等候规则、公司电话（开锁转介用） */
zones.get('/service-info', need('admin', 'owner', 'technician'), async c => {
  const t = db(), zs = await t`select id, name_zh, name_en, areas, weekday, daily_cap, active${me(c).role === 'admin' ? t`, technician_id, (select name from users u where u.id = zones.technician_id) technician_name` : t``} from zones ${me(c).role === 'admin' ? t`` : t`where active`} order by active desc, sort, weekday`;
  const out = [];
  for (const z of zs) out.push({ ...z, ...(me(c).role === 'technician' ? {} : { next_date: await nextZoneDate(t, z.id) }) });
  return c.json({ zones: out, no_access_sen: await setting(t, 'no_access_sen'), non_member_sen: await setting(t, 'non_member_sen'), inspection_sen: await setting(t, 'inspection_sen'), warranty_days: await setting(t, 'warranty_days'), warranty_free_visits: await setting(t, 'warranty_free_visits'), wait_min: await setting(t, 'no_access_wait_min'), company_phone: await setting(t, 'company_phone') });
});
const read = (b: Body) => ({ name_zh: str(b, 'name_zh', { max: 40 }), name_en: str(b, 'name_en', { opt: true, max: 40 }), areas: str(b, 'areas', { opt: true, max: 300 }), weekday: int(b, 'weekday', 1, 7), daily_cap: int(b, 'daily_cap', 1, 30), technician_id: b.technician_id ? uuid(b, 'technician_id') : null, active: b.active !== false });
zones.post('/zones', need('admin'), async c => {
  const n = read(await body(c));
  return c.json(await tx(async t => {
    const [z] = await t`insert into zones ${t({ ...n, sort: 99 })} returning *`;
    await audit(t, c, 'zone_created', 'zone', z.id, null, z); return { id: z.id };
  }));
});
zones.patch('/zones/:id', need('admin'), async c => {
  const n = read(await body(c)), id = pid(c);
  await tx(async t => {
    const [o] = await t`select * from zones where id = ${id} for update`; if (!o) throw notFound();
    await t`update zones set ${t(n)} where id = ${id}`;
    // 上门日改了：还没派给师傅的单跟着改到新的日子
    let moved = 0;
    if (o.weekday !== n.weekday || !n.active) for (const x of await t`select t.* from tickets t join units u on u.id = t.unit_id where u.zone_id = ${id} and t.status = 'to_schedule' and t.service = 'normal' and t.target_date > today() order by t.target_date, t.created_at`) {
      await t`update tickets set target_date = null where id = ${x.id}`;
      await t`update tickets set target_date = ${await nextZoneDate(t, id, x.id)} where id = ${x.id}`; moved++;
    }
    await audit(t, c, 'zone_updated', 'zone', id, o, { ...o, ...n, moved_tickets: moved });
  });
  return c.json({ ok: true });
});
