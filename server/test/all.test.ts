import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { gunzipSync, gzipSync } from 'node:zlib';
import { boot } from './helper.ts';
import type { T } from './helper.ts';
import { orderByDistance } from '../src/tickets.ts';

let h: T, A: string, O1: any, O2: any, T1: any, T2: any, item: any, U1: any;
before(async () => { h = await boot('rooma_test'); });
after(async () => { await h.core.closeDb(); });
const db = () => h.core.db();
const eq: (a: unknown, b: unknown, m?: string) => void = assert.equal;
const code = async (p: Promise<any>, c: string) => eq((await p).error, c);

/** 走到「已完成」：排程 → 开始 → 填项目 → 完工照片 → 核对 */
async function finish(tid: string, items: any = null, t = T1) {
  const x = await h.call(A, 'GET', '/tickets/' + tid);
  if (x.status === 'new') await h.call(A, 'POST', `/tickets/${tid}/review`, { action: 'accept' });
  const day = await h.today(), cur = (await h.call(A, 'GET', `/itineraries?date=${day}&technician_id=${t.id}`))[0]?.stops.filter((s: any) => s.current).map((s: any) => s.ticket_id) ?? [];
  await h.call(A, 'PUT', '/itineraries', { date: day, technician_id: t.id, ticket_ids: [...new Set([...cur, tid])] });
  await h.call(t.tok, 'POST', `/tickets/${tid}/start`);
  if (items) await h.call(t.tok, 'PUT', `/tickets/${tid}/items`, items);
  await h.call(t.tok, 'POST', `/tickets/${tid}/submit`, { kind: 'repair', note: '修好', file_ids: [await h.photo(t.tok, 'work')] });
  await h.call(A, 'POST', `/tickets/${tid}/verify`, { approve: true });
}

test('首位管理员：一次性链接；已有管理员后不能再用', async () => {
  A = await h.admin(); await db()`update settings set value = '0' where key = 'non_member_sen'`;   // 其他测试的单位多数还没付款；加价另外测
  await assert.rejects(db()`select bootstrap_admin('x@test.my', 'https://a')`);
});

test('验收 1：管理员建立一次性链接 → 屋主填电话、密码、配套 → 直接可用', async () => {
  await h.call(null, 'POST', '/auth/register', { email: 'x@test.my' }, 401);   // 不开放自行注册
  await h.call(null, 'POST', '/users/invite', { role: 'owner' }, 401);
  const { link } = await h.call(A, 'POST', '/users/invite', { role: 'owner', name: 'Owner One' }), tok = h.linkToken(link);
  eq((await h.call(null, 'POST', '/auth/link', { token: tok })).role, 'owner');
  const b = { token: tok, password: h.PW, name: 'Owner One', phone: h.ph('o1@test.my'), lang: 'zh', plan: 'M12' };
  await code(h.call(null, 'POST', '/auth/set-password', { ...b, password: 'short' }, 400), 'password_weak');
  await code(h.call(null, 'POST', '/auth/set-password', { ...b, phone: '+60' + h.ph('boss@test.my').slice(1) }, 409), 'phone_exists');  // 填错不会浪费链接
  const r = await h.call(null, 'POST', '/auth/set-password', { ...b, role: 'admin', status: 'x' });
  eq(r.user.role, 'owner'); eq(r.user.status, 'active'); eq(r.user.phone, h.ph('o1@test.my'));
  for (const bad of ['123', '81234567', 'abc', '12345678901234567']) await code(h.call(null, 'POST', '/auth/set-password', { ...b, token: h.linkToken((await h.call(A, 'POST', '/users/invite', { role: 'owner' })).link), phone: bad }, 400), 'phone_invalid');
  await code(h.call(null, 'POST', '/auth/set-password', { ...b, phone: '0198887777' }, 400), 'link_invalid');   // 只能用一次
  O1 = { tok: await h.login('o1@test.my'), id: r.user.id, code: r.user.referral_code };
  await h.call(O1.tok, 'GET', '/units');
  // 同一个号码的不同写法都可登入
  const n = h.ph('o1@test.my').replace(/\D/g, ''); for (const p of [n, '6' + n, '+6' + n, `+60 ${n.slice(1, 3)}-${n.slice(3)}`]) eq((await h.call(null, 'POST', '/auth/login', { phone: p, password: h.PW })).user.id, O1.id);
  await h.call(null, 'POST', '/auth/login', { phone: 'boss@test.my', password: h.PW });   // 旧管理员仍可用 Email
  for (const p of ['@', '-', '0', '%']) await h.call(null, 'POST', '/auth/login', { phone: p, password: h.PW }, 401);
});

test('邀请：同时两条空白链接互不影响；过期无效；重设密码后旧登入失效', async () => {
  const l1 = (await h.call(A, 'POST', '/users/invite', { role: 'owner' })).link, l2 = (await h.call(A, 'POST', '/users/invite', { role: 'owner' })).link;
  for (const l of [l1, l2]) await h.call(null, 'POST', '/auth/link', { token: h.linkToken(l) });
  await db()`update email_tokens set expires_at = now() - interval '1 second' where email = '' and used_at is null`;
  await code(h.call(null, 'POST', '/auth/link', { token: h.linkToken(l1) }, 400), 'link_invalid');
  const reset = async () => h.linkToken((await h.call(A, 'POST', `/users/${O1.id}/reset-link`)).link), k1 = await reset(), k2 = await reset();
  await code(h.call(null, 'POST', '/auth/link', { token: k1 }, 400), 'link_invalid'); eq((await h.call(null, 'POST', '/auth/link', { token: k2 })).phone, h.ph('o1@test.my'));   // 新链接一出，旧的失效
  const old = O1.tok, r = await h.call(null, 'POST', '/auth/set-password', { token: k2, password: h.PW });
  await code(h.call(old, 'GET', '/me', undefined, 401), 'login_required'); O1.tok = r.token;
  // 换号码：不能用别人的；换了就用新号码登入
  const m = { name: 'Owner One', lang: 'zh' }; await code(h.call(O1.tok, 'PATCH', '/me', { ...m, phone: h.ph('boss@test.my') }, 409), 'phone_exists');
  await h.call(O1.tok, 'PATCH', '/me', { ...m, phone: '+65 8123 4567' }); await h.call(null, 'POST', '/auth/login', { phone: '6581234567', password: h.PW }); await h.call(null, 'POST', '/auth/login', { phone: h.ph('o1@test.my'), password: h.PW }, 401);
  await h.call(O1.tok, 'PATCH', '/me', { ...m, phone: h.ph('o1@test.my') });
});

test('密码错误有次数限制；停用即登出', async () => {
  const e = await h.owner('evil@test.my', A, 'T3');
  for (let i = 0; i < 10; i++) await h.call(null, 'POST', '/auth/login', { phone: h.ph('evil@test.my'), password: 'wrong' }, 401);
  await code(h.call(null, 'POST', '/auth/login', { phone: h.ph('evil@test.my'), password: h.PW }, 429), 'too_many_attempts');
  await h.call(A, 'POST', `/users/${e.id}/status`, { status: 'disabled', reason: 'test' });
  await h.call(e.tok, 'GET', '/me', undefined, 401);
  O2 = await h.owner('o2@test.my', A, 'M12', O1.code);
  T1 = await h.tech('t1@test.my', A); T2 = await h.tech('t2@test.my', A);
});

test('验收 2：两间单位各自的开始日和到期日', async () => {
  const d = await h.today(), y = Number(d.slice(0, 4)) + 1;
  U1 = await h.unit(O1.tok, { name: 'U1', plan: 'M12' });
  const u2 = await h.unit(O1.tok, { name: 'U2', plan: 'T3', start_date: `${y}-03-15` });
  eq(u2.end_date, `${y}-06-14`);
  const list = await h.call(O1.tok, 'GET', '/units');
  assert.notEqual(list[0].periods[0].end_date, list[1].periods[0].end_date);
  assert.ok(!JSON.stringify(list).includes('PIN 4321#'), '屋主清单不回显门锁');
  eq((await db()`select period_end('2027-01-31', 1) a, period_end('2027-01-01', 12) b, period_end('2028-02-29', 12) c`)[0].a, '2027-02-28');
  eq((await db()`select period_end('2027-01-01', 12) b`)[0].b, '2027-12-31');
  await assert.rejects(h.unit(O1.tok, { start_date: '2020-01-01' }), /400 .*start_in_past/);
});

test('管理员改服务合约日期：不能重叠，有纪录；屋主不能改', async () => {
  const u = (await h.call(O1.tok, 'GET', '/units'))[1], p = u.periods[0], url = `/units/${u.id}/periods/${p.id}`;
  await h.call(O1.tok, 'PATCH', url, { start_date: '2028-01-01', end_date: '2028-03-31', reason: 'x' }, 403);
  await h.call(A, 'PATCH', url, { start_date: '2028-01-01', end_date: '2027-03-31', reason: 'x' }, 400);
  await h.call(A, 'PATCH', url, { start_date: '2028-01-01', end_date: '2028-03-31', reason: '屋主要求' });
  eq((await h.call(O1.tok, 'GET', '/units'))[1].periods[0].end_date, '2028-03-31');
  eq((await db()`select reason from audit_logs where action = 'period_changed'`)[0].reason, '屋主要求');
});

test('配套全部一次付清：12 个月 RM1,200、6 个月 RM780、体验 3 个月 RM250；改价保留纪录，不影响已开账单', async () => {
  const ps = await h.call(null, 'GET', '/public/plans');
  assert.deepEqual(ps.map((p: any) => [p.code, p.billing, p.monthly_sen, p.total_sen]), [['T3', 'once', 0, 25000], ['M12', 'once', 10000, 120000], ['M6', 'once', 13000, 78000]]);
  const bills = await h.call(O1.tok, 'GET', '/bills');
  eq(bills.find((b: any) => b.no === U1.bill_no).total_sen, 120000); eq(bills.find((b: any) => b.unit_name === 'U2').total_sen, 25000);
  await h.call(A, 'PATCH', '/plans/M12', { price_sen: 130000, reason: '测试' });
  eq((await h.call(O1.tok, 'GET', '/bills')).find((b: any) => b.no === U1.bill_no).total_sen, 120000);
  await h.call(A, 'PATCH', '/plans/M12', { price_sen: 120000, reason: '还原' });
  await h.call(A, 'PATCH', '/plans/T3', { price_sen: 26000, reason: 'x' }); await h.call(A, 'PATCH', '/plans/T3', { price_sen: 25000, reason: 'x' });
  eq((await h.call(null, 'GET', '/public/plans'))[0].total_sen, 25000); eq((await h.call(A, 'GET', '/price-history')).length, 4);
  await assert.rejects(h.unit(O1.tok, { plan: 'M3' }), /400/); await assert.rejects(h.unit(O1.tok, { plan: 'M1' }), /400/);
});

test('一次付清：付款后整个期间都是会员，不会再开第二张', async () => {
  const o = await h.owner('once@test.my', A, 'M12'), u = await h.unit(o.tok), get = async () => (await h.call(o.tok, 'GET', '/units'))[0]; eq((await get()).member, false);
  await h.pay(o.tok, A, (await get()).periods[0].bills[0].id); await db()`update service_periods set start_date = (start_date - interval '5 months')::date where unit_id = ${u.id}`; await h.core.tx(t => h.units.monthlyBills(t));
  const x = await get(); eq(x.member, true); eq(x.periods[0].bills.length, 1); eq(x.periods[0].bills[0].total_sen, 120000);
});

test('每月会员费（目前停用，保留功能）：第一期付款后才生效；之后每月自动开一张；不重复；作废一期只免一个月；退出后停止', async () => {
  await db()`update plans set billing = 'monthly' where code = 'M6'`;
  const o = await h.owner('monthly@test.my', A, 'M6'), d = await h.today(), run = () => h.core.tx(t => h.units.monthlyBills(t));
  const u = await h.unit(o.tok, { name: 'MM', plan: 'M6', start_date: d }), get = async () => (await h.call(o.tok, 'GET', '/units')).find((x: any) => x.id === u.id);
  await run(); eq((await get()).periods[0].bills.length, 1, '第一期未付款，不会累积账单'); eq((await get()).in_service, false);
  await h.pay(o.tok, A, (await get()).periods[0].bills[0].id);
  let x = await get(); eq(x.in_service, true); eq(x.periods[0].bills.length, 1);
  const pid = x.periods[0].id;
  // 往前推 2 个月 → 第 2、3 期到期；同时执行也不会重复
  await db()`update service_periods set start_date = (start_date - interval '2 months')::date, end_date = period_end((start_date - interval '2 months')::date, 6) where id = ${pid}`;
  await run(); await run(); x = await get(); const bs = x.periods[0].bills;
  eq(bs.map((b: any) => b.installment).join(), '1,2,3'); eq(bs.every((b: any) => b.total_sen === 13000), true); assert.ok(bs[1].due_date > d && bs[2].due_date >= d);
  const [chk] = await db()`select bool_and(b.cover_from = (p.start_date + make_interval(months => b.installment - 1))::date and b.cover_to = (p.start_date + make_interval(months => b.installment))::date - 1) ok from bills b join service_periods p on p.id = b.period_id where p.id = ${pid} and b.installment > 1`; eq(chk.ok, true);
  await h.call(A, 'POST', `/bills/${bs[1].id}/void`, { reason: '免一个月' }); await run(); x = await get();
  eq(x.periods[0].status, 'active'); eq(x.periods[0].bills.filter((b: any) => b.installment === 2).length, 1);
  await db()`update bills set issue_date = issue_date - 9, due_date = ${d}::date - 1 where id = ${bs[2].id}`; eq((await get()).fee_overdue, true);
  await h.call(A, 'POST', `/units/${u.id}/terminate`, { reason: '退出' });
  await db()`update service_periods set start_date = (start_date - interval '1 month')::date where id = ${pid}`; await run(); eq((await get()).periods[0].bills.length, 3);
  // 满 6 期就停止
  const v = await h.unit(o.tok, { name: 'M2', plan: 'M6', start_date: d }), g2 = async () => (await h.call(o.tok, 'GET', '/units')).find((y: any) => y.id === v.id).periods[0];
  await h.pay(o.tok, A, (await g2()).bills[0].id); await db()`update service_periods set start_date = (start_date - interval '9 months')::date, end_date = period_end((start_date - interval '9 months')::date, 6) where id = ${(await g2()).id}`; await run(); eq((await g2()).bills.length, 6);
  await db()`update plans set billing = 'once' where code = 'M6'`;
});

test('体验配套：每间单位只可用一次', async () => {
  const o = await h.owner('trial@test.my', A, 'T3'), u = await h.unit(o.tok, { name: 'T', plan: 'T3' }), p = (await h.call(o.tok, 'GET', '/units'))[0].periods[0];
  await h.pay(o.tok, A, p.bills[0].id);
  await code(h.call(o.tok, 'POST', `/units/${u.id}/renew`, { plan: 'T3' }, 409), 'trial_used');
  const r = await h.call(o.tok, 'POST', `/units/${u.id}/renew`, { plan: 'M12' });
  eq(r.start_date, (await db()`select ${p.end_date}::date + 1 d`)[0].d); eq((await h.call(o.tok, 'GET', '/units'))[0].periods[0].bills[0].due_date, r.start_date, '提早续约，到新服务期开始才到期');
});

test('验收 3：报修有照片；其他屋主、师傅看不见', async () => {
  await code(h.call(O1.tok, 'POST', '/tickets', { unit_id: U1.id, location: 'a', description: 'b', contact_name: 'c', contact_phone: 'd' }, 400), 'photo_required');
  const t = await h.ticket(O1.tok, U1.id);
  assert.match(t.no, /^WO-\d+$/); eq(t.status, 'new');
  const f = (await h.call(O1.tok, 'GET', '/tickets/' + t.id)).files[0].id;
  await h.call(O1.tok, 'GET', '/files/' + f);
  for (const x of [O2, T1]) { await h.call(x.tok, 'GET', '/tickets/' + t.id, undefined, 404); await h.call(x.tok, 'GET', '/files/' + f, undefined, 404); }
  await h.call(null, 'GET', '/files/' + f, undefined, 401);
  eq((await h.call(O2.tok, 'GET', '/tickets')).length, 0);
  await h.call(O2.tok, 'PATCH', '/units/' + U1.id, { name: 'hack' }, 404);
  await h.call(O2.tok, 'POST', '/tickets', { unit_id: U1.id, location: 'a', description: 'b', contact_name: 'c', contact_phone: 'd', file_ids: [await h.photo(O2.tok, 'issue')] }, 404);
  // 不能把别人的照片连到自己的工单
  const u = await h.unit(O2.tok); await h.call(O2.tok, 'POST', '/tickets', { unit_id: u.id, location: 'a', description: 'b', contact_name: 'c', contact_phone: 'd', file_ids: [f] }, 400);
});

test('每个管理员 API 都拒绝屋主和师傅', async () => {
  const id = crypto.randomUUID();
  const list: [string, string][] = [['GET', '/users'], ['POST', '/users/invite'], ['POST', `/users/${id}/status`], ['POST', `/users/${id}/reset-link`], ['POST', `/units/${id}/access`], ['POST', `/units/${id}/terminate`], ['PATCH', '/plans/M12'],
    ['POST', '/price-items'], ['PATCH', `/price-items/${id}`], ['GET', '/price-history'], ['POST', `/tickets/${id}/review`], ['PUT', '/itineraries'], ['POST', '/itineraries/suggest'], ['POST', '/itineraries/auto'], ['POST', `/tickets/${id}/quote`], ['POST', `/tickets/${id}/verify`],
    ['POST', '/bills'], ['PATCH', `/bills/${id}`], ['POST', `/bills/${id}/void`], ['POST', `/payments/${id}/review`], ['POST', `/payments/${id}/reverse`], ['GET', '/ledger?month=2027-01'], ['POST', '/ledger'], ['POST', `/ledger/${id}/reverse`],
    ['GET', '/finance/payouts'], ['POST', '/finance/payouts/pay'], ['PATCH', `/users/${id}/share`], ['POST', '/zones'], ['PATCH', `/zones/${id}`], ['POST', `/tickets/${id}/plan`], ['GET', '/settings'], ['PATCH', '/settings'], ['GET', '/audit'], ['GET', '/bank?month=2027-01'], ['PUT', '/bank/opening'], ['PUT', '/bank/check'], ['POST', '/bank/match'], ['GET', '/reminders'], ['POST', '/reminders'], ['POST', '/announcements'], ['PATCH', `/announcements/${id}`],
    ['GET', '/backups'], ['POST', '/backups'], ['POST', '/backups/copy-files'], ['POST', '/backups/verify-files'], ['POST', `/backups/${id}/verify`], ['GET', `/backups/${id}/download`], ['POST', '/backups/import'], ['POST', `/backups/${id}/restore`]];
  for (const [m, p] of list) for (const x of [O1, T1]) await h.call(x.tok, m, p, m === 'GET' ? undefined : {}, 403);
  for (const [m, p] of list) await h.call(null, m, p, m === 'GET' ? undefined : {}, 401);
  for (const p of ['/bills', '/units', '/rewards', '/reports/owner?month=2027-01']) await h.call(T1.tok, 'GET', p, undefined, 403);
  for (const p of ['/tickets/pool', '/itineraries?date=2027-01-01', '/price-items']) await h.call(O1.tok, 'GET', p, undefined, 403);
});

test('验收 4：派工后师傅看到地址和门锁；其他师傅看不到；完工后立即收回', async () => {
  item = await h.call(A, 'POST', '/price-items', { code: 'TAP', name_zh: '换水龙头', labor_sen: 8001 });
  const t = await h.ticket(O1.tok, U1.id, { access: '密码 9988' });
  await h.call(A, 'POST', `/tickets/${t.id}/review`, { action: 'accept' });
  const d = await h.today();
  await h.call(A, 'PUT', '/itineraries', { date: d, technician_id: T1.id, ticket_ids: [t.id] });
  const x = await h.call(T1.tok, 'GET', '/tickets/' + t.id);
  eq(x.address, 'Jalan Test 1, Johor Bahru'); eq(x.contact_phone, '0111'); eq(x.owner_name, undefined); eq(x.bills, undefined);
  assert.ok(!JSON.stringify(x).includes('密码 9988') && !('access_enc' in x));
  eq((await h.call(T1.tok, 'POST', `/tickets/${t.id}/access`)).access, '密码 9988');
  eq((await h.call(A, 'POST', `/tickets/${t.id}/access`)).access, '密码 9988');
  await h.call(T2.tok, 'POST', `/tickets/${t.id}/access`, undefined, 404);
  await h.call(O1.tok, 'POST', `/tickets/${t.id}/access`, undefined, 403);
  eq((await h.call(T1.tok, 'GET', `/itineraries?date=${d}`))[0].stops.length, 1);
  eq((await h.call(T2.tok, 'GET', `/itineraries?date=${d}`)).length, 0);
  // 资料库和操作纪录都没有明文
  assert.ok(!(await db()`select access_enc a from tickets where id = ${t.id}`)[0].a.includes('密码 9988'));
  eq((await db()`select count(*)::int n from audit_logs where after::text like '%密码 9988%' or before::text like '%密码 9988%' or reason like '%密码 9988%'`)[0].n, 0);
  assert.ok((await db()`select 1 from audit_logs where action = 'access_viewed' and object_id = ${t.id}`).length >= 2);

  // 验收 5、6
  await code(h.call(A, 'POST', '/bills', { kind: 'repair', ticket_id: t.id }, 409), 'not_verified');
  await h.call(T1.tok, 'POST', `/tickets/${t.id}/start`);
  await h.call(T1.tok, 'PUT', `/tickets/${t.id}/items`, { labor: [{ price_item_id: item.id, qty: 1, unit_sen: 999999 }], materials: [{ name: '水龙头', qty: 1, unit_sen: 5000 }] });
  eq((await h.call(T1.tok, 'GET', '/tickets/' + t.id)).labor_sen, 8001, '师傅不能改价');
  await code(h.call(T1.tok, 'POST', `/tickets/${t.id}/submit`, { kind: 'repair', note: 'x' }, 400), 'photo_required');
  await h.call(T1.tok, 'POST', `/tickets/${t.id}/submit`, { kind: 'repair', note: '完成', file_ids: [await h.photo(T1.tok, 'work')] });
  await h.call(T1.tok, 'POST', `/tickets/${t.id}/access`, undefined, 404);
  eq((await h.call(T1.tok, 'GET', '/tickets/' + t.id)).contact_phone, undefined);
  await h.call(A, 'POST', `/tickets/${t.id}/verify`, { approve: false, note: '照片不清楚' });
  await h.call(T1.tok, 'POST', `/tickets/${t.id}/start`);
  await h.call(T1.tok, 'POST', `/tickets/${t.id}/submit`, { kind: 'repair', note: '补照片', file_ids: [await h.photo(T1.tok, 'work')] });
  await h.call(A, 'POST', `/tickets/${t.id}/verify`, { approve: true });
  const b = await h.call(A, 'POST', '/bills', { kind: 'repair', ticket_id: t.id });
  eq(b.total_sen, 13001);
  await h.call(A, 'POST', '/bills', { kind: 'repair', ticket_id: t.id }, 409);
  await h.call(O2.tok, 'GET', '/bills/' + b.id, undefined, 404);
  await code(h.call(O1.tok, 'POST', `/bills/${b.id}/payments`, { paid_on: d }, 400), 'receipt_required');
  await h.call(O1.tok, 'POST', `/bills/${b.id}/payments`, { file_ids: [await h.photo(O1.tok, 'receipt')], paid_on: d });
  const f = await h.call(A, 'GET', '/bills/' + b.id), p = f.payments[0];
  for (const x of [O2, T1]) await h.call(x.tok, 'GET', '/files/' + p.files[0].id, undefined, 404);
  eq((await h.call(O1.tok, 'GET', '/tickets/' + t.id)).status, 'payment_review');
  await code(h.call(A, 'POST', `/payments/${p.id}/review`, { approve: true, received_sen: 13000, received_on: d }, 400), 'amount_mismatch');
  await h.call(A, 'POST', `/payments/${p.id}/review`, { approve: true, received_sen: 13001, received_on: d });
  await h.call(A, 'POST', `/payments/${p.id}/review`, { approve: true, received_sen: 13001, received_on: d }, 409);
  eq((await h.call(O1.tok, 'GET', '/bills/' + b.id)).status, 'paid'); eq((await h.call(O1.tok, 'GET', '/tickets/' + t.id)).status, 'paid');
  eq((await h.call(A, 'GET', '/ledger?month=' + d.slice(0, 7))).entries.filter((e: any) => e.bill_id === b.id).reduce((a: number, e: any) => a + e.amount_sen, 0), 13001);
});

test('验收 7：材料刚好 RM150 不用同意；RM150.01 必须先同意；拆单、加价都不能绕过', async () => {
  const t = await h.ticket(O1.tok, U1.id), d = await h.today();
  await h.call(A, 'POST', `/tickets/${t.id}/review`, { action: 'accept' });
  await h.call(A, 'PUT', '/itineraries', { date: d, technician_id: T2.id, ticket_ids: [t.id] });
  await h.call(T2.tok, 'POST', `/tickets/${t.id}/start`);
  const put = (m: any[]) => h.call(T2.tok, 'PUT', `/tickets/${t.id}/items`, { labor: [{ price_item_id: item.id, qty: 1 }], materials: m });
  const go = async (s = 200) => h.call(T2.tok, 'POST', `/tickets/${t.id}/submit`, { kind: 'repair', note: 'x', file_ids: [await h.photo(T2.tok, 'work')] }, s);
  eq((await put([{ name: 'a', qty: 1, unit_sen: 15000 }])).consent_ok, true);
  const r = await put([{ name: 'a', qty: 1, unit_sen: 10000 }, { name: 'b', qty: 1, unit_sen: 5001 }]);
  eq(r.consent_ok, false); eq(r.consent_requested, true);
  await code(go(409), 'material_consent_required');
  const a = (await h.call(O1.tok, 'GET', '/tickets/' + t.id)).approvals[0];
  await h.call(O2.tok, 'POST', `/approvals/${a.id}/decide`, { approve: true }, 404);
  await h.call(A, 'POST', `/approvals/${a.id}/decide`, { approve: true }, 403);
  await h.call(O1.tok, 'POST', `/approvals/${a.id}/decide`, { approve: false, note: '太贵' });
  await code(go(409), 'material_consent_required');
  await put([{ name: 'b', qty: 1, unit_sen: 20000 }]);
  const a2 = (await h.call(O1.tok, 'GET', '/tickets/' + t.id)).approvals.find((x: any) => x.status === 'pending');
  await h.call(O1.tok, 'POST', `/approvals/${a2.id}/decide`, { approve: true });
  eq((await put([{ name: 'b', qty: 1, unit_sen: 20001 }])).consent_ok, false);  // 同意后加价要再同意
  await code(go(409), 'material_consent_required');
  eq((await put([{ name: 'b', qty: 1, unit_sen: 20000 }])).consent_ok, true);
  await go();
  const log = (await h.call(O1.tok, 'GET', '/tickets/' + t.id)).approvals.find((x: any) => x.status === 'approved');
  eq(log.material_sen, 20000); assert.ok(log.decided_at);
});

test('特殊报价：屋主同意前不能施工；账单按报价', async () => {
  const t = await h.ticket(O1.tok, U1.id);
  await h.call(A, 'POST', `/tickets/${t.id}/review`, { action: 'accept' });
  await h.call(A, 'POST', `/tickets/${t.id}/quote`, { description: '重做防水', labor_sen: 90000, material_sen: 60000 });
  await h.call(A, 'PUT', '/itineraries', { date: '2027-07-01', technician_id: T2.id, ticket_ids: [t.id] });
  await code(h.call(T2.tok, 'POST', `/tickets/${t.id}/start`, undefined, 409), 'quote_pending');
  const a = (await h.call(O1.tok, 'GET', '/tickets/' + t.id)).approvals[0];
  await h.call(O1.tok, 'POST', `/approvals/${a.id}/decide`, { approve: true });
  await h.call(T2.tok, 'POST', `/tickets/${t.id}/start`);
  await h.call(T2.tok, 'POST', `/tickets/${t.id}/submit`, { kind: 'repair', note: 'x', file_ids: [await h.photo(T2.tok, 'work')] });
  await h.call(A, 'POST', `/tickets/${t.id}/verify`, { approve: true });
  eq((await h.call(A, 'POST', '/bills', { kind: 'repair', ticket_id: t.id })).total_sen, 150000);
});

test('验收 8a：空跑费 RM30 要有到场照片并经管理员核对，每次到场只收一次', async () => {
  const t = await h.ticket(O1.tok, U1.id), d = await h.today();
  await h.call(A, 'POST', `/tickets/${t.id}/review`, { action: 'accept' });
  await code(h.call(T1.tok, 'POST', `/tickets/${t.id}/claim`, undefined, 403), 'claim_off'); await code(h.call(T1.tok, 'GET', '/tickets/pool', undefined, 403), 'claim_off');   // 师傅接单目前关闭
  await db()`update settings set value = 'true' where key = 'technician_claim'`;
  await h.call(T1.tok, 'POST', `/tickets/${t.id}/claim`);
  await code(h.call(T1.tok, 'POST', `/tickets/${t.id}/submit`, { kind: 'no_access', note: '没人' }, 400), 'photo_required');
  const go = async (o: any = {}, st = 200) => h.call(T1.tok, 'POST', `/tickets/${t.id}/submit`, { kind: 'no_access', note: '没人', called: true, file_ids: [await h.photo(T1.tok, 'work')], ...o }, st);
  await code(go({}, 409), 'arrive_first');
  await h.call(T1.tok, 'POST', `/tickets/${t.id}/arrive`); let e = await go({}, 409); eq(e.error, 'wait_not_over'); eq(e.left, 10);
  await db()`update tickets set arrived_at = now() - interval '9 minutes' where id = ${t.id}`; await h.call(T1.tok, 'POST', `/tickets/${t.id}/arrive`); e = await go({}, 409); eq(e.left, 1, '重复按到场不会重新计时');
  await db()`update tickets set arrived_at = now() - interval '10 minutes' where id = ${t.id}`; await code(go({ called: false }, 400), 'call_required'); await go();
  const v = (await h.call(A, 'GET', '/tickets/' + t.id)).visits[0];
  await code(h.call(A, 'POST', '/bills', { kind: 'no_access', visit_id: v.id }, 409), 'not_verified');
  await h.call(A, 'POST', `/tickets/${t.id}/verify`, { approve: true, next: 'to_schedule' });
  const b = await h.call(A, 'POST', '/bills', { kind: 'no_access', visit_id: v.id });
  eq(b.total_sen, 3000);
  await code(h.call(A, 'POST', '/bills', { kind: 'no_access', visit_id: v.id }, 409), 'already_billed');
  eq((await h.call(O1.tok, 'GET', '/tickets/' + t.id)).status, 'to_schedule');
  await h.call(O1.tok, 'POST', `/tickets/${t.id}/cancel`, { reason: '不修了' });
});

test('验收 8b：修好后 15 天内免费再上门 1 次；用完或过期就要另外收费', async () => {
  const t = await h.ticket(O1.tok, U1.id);
  await finish(t.id, { labor: [{ price_item_id: item.id, qty: 1 }], materials: [] });
  const claim = async (s = 200, tok = O1.tok) => h.call(tok, 'POST', `/tickets/${t.id}/warranty`, { description: '又漏', contact_name: 'Ali', contact_phone: '0111', file_ids: [await h.photo(tok, 'issue')] }, s);
  const w0 = (await h.call(O1.tok, 'GET', '/tickets/' + t.id)).warranty;
  eq(w0.until, (await db()`select (today() + 15)::text d`)[0].d); eq(w0.free, 1); eq(w0.used, 0);
  await claim(404, O2.tok);
  await db()`update tickets set warranty_until = today() where id = ${t.id}`;   // 第 15 天当天还可以
  const r1 = await claim();
  await code(claim(409), 'warranty_limit');
  await finish(r1.id);
  await code(h.call(A, 'POST', '/bills', { kind: 'repair', ticket_id: r1.id }, 409), 'nothing_to_bill');
  await db()`update tickets set replacement_advised = '建议换新' where id = ${t.id}`;
  await h.call(O1.tok, 'POST', `/tickets/${t.id}/replacement`, { accept: false });
  const x = await h.call(O1.tok, 'GET', '/tickets/' + t.id);
  eq(x.warranty.limit_reached, true); eq(x.warranty.visits, 2); eq(x.returns.length, 1);
  await code(claim(409), 'warranty_limit');
  const t2 = await h.ticket(O1.tok, U1.id); await finish(t2.id, { labor: [{ price_item_id: item.id, qty: 1 }] });
  await db()`update tickets set warranty_until = today() - 1 where id = ${t2.id}`;
  await code(h.call(O1.tok, 'POST', `/tickets/${t2.id}/warranty`, { description: 'x', contact_name: 'a', contact_phone: 'b', file_ids: [await h.photo(O1.tok, 'issue')] }, 409), 'warranty_expired');
});

test('验收 8c：逾期费每张只加一次 RM10；同时执行也不重复；到期当天不加；待核对不加', async () => {
  const t = await h.ticket(O1.tok, U1.id); await finish(t.id, { labor: [{ price_item_id: item.id, qty: 1 }] });
  const b = await h.call(A, 'POST', '/bills', { kind: 'repair', ticket_id: t.id });
  const run = () => h.core.tx(x => h.money.applyLateFees(x));
  await db()`update bills set issue_date = today() - 10, due_date = today() where id = ${b.id}`; await run();
  eq((await h.call(O1.tok, 'GET', '/bills/' + b.id)).total_sen, 8001);
  await db()`update bills set due_date = today() - 1, status = 'payment_review' where id = ${b.id}`; await run();
  eq((await h.call(O1.tok, 'GET', '/bills/' + b.id)).total_sen, 8001);
  await db()`update bills set status = 'awaiting_payment' where id = ${b.id}`;
  await Promise.all([run(), run(), run()]); await run();
  const x = await h.call(O1.tok, 'GET', '/bills/' + b.id);
  eq(x.total_sen, 9001); const fee = x.items.filter((i: any) => i.kind === 'late_fee'); eq(fee.length, 1);
  eq(fee[0].calc.applied_on, await h.today()); assert.match(fee[0].description, /到期日/);
});

test('自行接手：清单最多 10 张、没有地址门锁；两位师傅同时抢只有一位成功', async () => {
  const ids: string[] = [];
  for (let i = 0; i < 12; i++) { const t = await h.ticket(O1.tok, U1.id); ids.push(t.id); await h.call(A, 'POST', `/tickets/${t.id}/review`, { action: 'accept' }); }
  const pool = await h.call(T1.tok, 'GET', '/tickets/pool');
  eq(pool.length, 10); assert.ok(!('address' in pool[0]) && !('contact_phone' in pool[0]) && !JSON.stringify(pool).includes('Jalan'));
  const r = await Promise.all([T1, T2].map(t => h.app.request(`/api/tickets/${pool[0].id}/claim`, { method: 'POST', headers: { authorization: 'Bearer ' + t.tok } })));
  eq(r.map(x => x.status).sort().join(), '200,409');
  const x = await h.call(A, 'GET', '/tickets/' + pool[0].id); assert.ok(x.claimed_by_name && x.claimed_at);
  for (const id of ids) if (id !== pool[0].id) await h.call(A, 'POST', `/tickets/${id}/cancel`, { reason: 'clean' });
});

test('路线：直线距离建议、缺座标的说明、管理员可改次序；移除已开始的工单会被拒', async () => {
  const mk = async (lat: number | null, area: string) => { const u = await h.unit(O1.tok, { name: area + lat, lat, lng: lat == null ? null : 103.7, area }); const t = await h.ticket(O1.tok, u.id); await h.call(A, 'POST', `/tickets/${t.id}/review`, { action: 'accept' }); return t.id; };
  const c = await mk(1.60, 'C'), a = await mk(1.46, 'A'), b = await mk(1.50, 'B'), n = await mk(null, 'A'), day = '2027-06-01';
  await h.call(T1.tok, 'PUT', '/itineraries/places', { date: day, start_address: '家', start_lat: 1.45, start_lng: 103.7 });
  const s = await h.call(A, 'POST', '/itineraries/suggest', { date: day, technician_id: T1.id, ticket_ids: [c, a, b, n] });
  assert.deepEqual(s.ticket_ids, [a, n, b, c]); eq(s.straight_km, null); eq(s.no_coords.length, 1);
  await h.call(A, 'PUT', '/itineraries', { date: day, technician_id: T1.id, ticket_ids: [b, a, n] });
  await h.call(A, 'PUT', '/itineraries', { date: day, technician_id: T1.id, ticket_ids: [a, b] });
  const it = (await h.call(T1.tok, 'GET', '/itineraries?date=' + day))[0];
  assert.deepEqual(it.stops.map((x: any) => x.ticket_id), [a, b]); eq(it.start_address, '家'); eq(it.updated_by_name, 'Boss');
  eq((await h.call(A, 'GET', '/tickets/' + n)).status, 'to_schedule');
  await h.call(T1.tok, 'POST', `/tickets/${a}/start`);
  await code(h.call(A, 'PUT', '/itineraries', { date: day, technician_id: T1.id, ticket_ids: [b] }, 409), 'stop_started');
  await h.call(A, 'PUT', '/itineraries', { date: day, technician_id: T2.id, ticket_ids: [b] });          // 改派
  eq((await h.call(T1.tok, 'GET', '/itineraries?date=' + day))[0].stops.length, 1);
  await h.call(T1.tok, 'GET', '/tickets/' + b, undefined, 404);
  const r = orderByDistance([{ lat: 3, lng: 0 }, { lat: 1, lng: 0 }, { lat: 2, lng: 0 }], { lat: 0, lng: 0 }, { lat: 4, lng: 0 }); eq(r.order.map(x => x.lat).join(), '1,2,3');
});

test('介绍奖励：一年配套到款后才发；只发一次；只能用在自己的有效单位；延长一个月', async () => {
  const u = (await h.call(O2.tok, 'GET', '/units'))[0];
  eq((await h.call(O1.tok, 'GET', '/rewards')).length, 0);
  const pid = await h.pay(O2.tok, A, u.periods[0].bills[0].id);
  let r = await h.call(O1.tok, 'GET', '/rewards'); eq(r.length, 1); eq(r[0].status, 'available');
  await h.call(A, 'POST', `/payments/${pid}/reverse`, { reason: '核对错' }); eq((await h.call(O1.tok, 'GET', '/rewards'))[0].status, 'void');
  await h.pay(O2.tok, A, u.periods[0].bills[0].id);
  const u2 = await h.unit(O2.tok, { name: 'second' }); await h.pay(O2.tok, A, (await h.call(O2.tok, 'GET', '/units')).find((x: any) => x.id === u2.id).periods[0].bills[0].id);
  r = await h.call(O1.tok, 'GET', '/rewards'); eq(r.length, 1); eq(r[0].status, 'available');
  await code(h.call(O1.tok, 'POST', `/rewards/${r[0].id}/use`, { unit_id: U1.id }, 409), 'no_active_period');
  await h.call(O1.tok, 'POST', `/rewards/${r[0].id}/use`, { unit_id: u.id }, 404); await h.call(O2.tok, 'POST', `/rewards/${r[0].id}/use`, { unit_id: u.id }, 404);
  const mine = (await h.call(O1.tok, 'GET', '/units')).find((x: any) => x.id === U1.id); await h.pay(O1.tok, A, mine.periods[0].bills[0].id);
  const e = await h.call(O1.tok, 'POST', `/rewards/${r[0].id}/use`, { unit_id: U1.id });
  eq(e.end_date, (await db()`select period_end(${U1.end_date}::date + 1, 1) d`)[0].d);
  await code(h.call(O1.tok, 'POST', `/rewards/${r[0].id}/use`, { unit_id: U1.id }, 409), 'reward_used');
  const rn = await h.call(O1.tok, 'POST', `/units/${U1.id}/renew`, { plan: 'M6' }); eq(rn.start_date, (await db()`select ${e.end_date}::date + 1 d`)[0].d);
});

test('财务：师傅 60%（除不尽也不差 1 仙）、材料全数归还、冲销更正、账目不可改删', async () => {
  const d = await h.today(), mth = d.slice(0, 7);
  const list = async () => (await h.call(A, 'GET', '/finance/payouts')) as any[];
  const t = await h.ticket(O1.tok, U1.id); await finish(t.id, { labor: [{ price_item_id: item.id, qty: 1 }], materials: [{ name: 'm', qty: 1, unit_sen: 1000 }, { name: '公司买的', qty: 1, unit_sen: 700, paid_by: 'company' }] });
  const b = await h.call(A, 'POST', '/bills', { kind: 'repair', ticket_id: t.id }); assert.ok(!(await list()).some(p => p.bill_no === b.no), '屋主付款前不算');
  const pay = await h.pay(O1.tok, A, b.id), mine = (await list()).filter(p => p.bill_no === b.no);
  eq(mine.map(p => [p.kind, p.amount_sen].join(':')).sort().join(), 'tech_labor:4801,tech_material:1000'); const lab = [mine.find(p => p.kind === 'tech_labor')]; eq(lab[0].calc.company_sen, 3200); eq(lab[0].calc.base_sen, 8001);
  const bal = (await h.call(A, 'GET', '/ledger?month=' + mth)).balance_sen;
  await h.call(A, 'POST', '/finance/payouts/pay', { ids: [lab[0].id], paid_on: d }); await h.call(A, 'POST', '/finance/payouts/pay', { ids: [lab[0].id], paid_on: d }, 409);
  await code(h.call(A, 'POST', `/payments/${pay}/reverse`, { reason: 'x' }, 409), 'payout_paid');
  await h.call(A, 'POST', '/ledger', { direction: 'out', category: 'other', amount_sen: 9999, description: '打字错', entry_date: d });
  let l = await h.call(A, 'GET', '/ledger?month=' + mth); const wrong = l.entries.find((e: any) => e.amount_sen === 9999);
  await h.call(A, 'POST', `/ledger/${wrong.id}/reverse`, { reason: '金额错', correct_amount_sen: 999 }); await h.call(A, 'POST', `/ledger/${wrong.id}/reverse`, { reason: 'x' }, 409);
  l = await h.call(A, 'GET', '/ledger?month=' + mth);
  eq(l.balance_sen, bal - lab[0].amount_sen - 999); eq(l.by_category.find((x: any) => x.category === 'other' && x.direction === 'out').amount_sen, 999);
  assert.ok(l.by_category.some((x: any) => x.category === 'membership') && l.by_category.some((x: any) => x.category === 'repair_labor'));
  await code(h.call(A, 'POST', `/ledger/${l.entries.find((e: any) => e.payment_id && !e.reverses_id).id}/reverse`, { reason: 'x' }, 409), 'reverse_from_bill');
  for (const q of ['update rooma.ledger_entries set amount_sen = 1', 'delete from rooma.ledger_entries', 'truncate rooma.ledger_entries', 'delete from rooma.audit_logs', 'truncate rooma.audit_logs']) await assert.rejects(db().unsafe(q), /append-only|cannot truncate/);
});

test('师傅提前看到明天的工单、问题、照片和要准备的东西；屋主看不到备注', async () => {
  const t = await h.ticket(O1.tok, U1.id, { description: '冷气不冷' }), d = (await db()`select today() + 1 d`)[0].d;
  await h.call(A, 'PUT', '/itineraries', { date: d, technician_id: T2.id, ticket_ids: [t.id], prep: { [t.id]: '带冷气清洗泵和梯子' } });
  const j = (await h.call(T2.tok, 'GET', '/dashboard')).jobs.find((x: any) => x.id === t.id);
  eq(j.days, 1); eq(j.description, '冷气不冷'); eq(j.prep_note, '带冷气清洗泵和梯子'); eq(j.photos.length, 1); await h.call(T2.tok, 'GET', '/files/' + j.photos[0].id); assert.ok(!('access_enc' in j));
  assert.ok(!(await h.call(T1.tok, 'GET', '/dashboard')).jobs.some((x: any) => x.id === t.id));
  assert.ok(!JSON.stringify(await h.call(O1.tok, 'GET', '/tickets/' + t.id)).includes('梯子')); assert.ok(!JSON.stringify(await h.call(O1.tok, 'GET', '/tickets')).includes('梯子'));
  await h.call(A, 'POST', `/tickets/${t.id}/cancel`, { reason: 'clean' });
});

test('正式收据：核对到款才有编号，每张不同；冲销后重新核对用新编号；公司资料给单据用', async () => {
  const ps = await db()`select receipt_no, status from payments`; assert.ok(ps.every(p => (p.status === 'approved' || p.status === 'reversed') === !!p.receipt_no));
  const nos = ps.map(p => p.receipt_no).filter(Boolean); eq(new Set(nos).size, nos.length); assert.match(nos[0], /^RCP-\d{5}$/);
  const b = (await h.call(O1.tok, 'GET', '/bills')).find((x: any) => x.status === 'paid'), f = await h.call(O1.tok, 'GET', '/bills/' + b.id);
  eq(f.company.company_reg_no, '202604002568 (LLP0047813-LGN)'); assert.ok(f.payments[0].receipt_no);
});

test('对账：期初 + 进账 − 出账 = 应有余额；冲销不夸大；记下银行实际余额和差额', async () => {
  const d = await h.today(), m = d.slice(0, 7), get = () => h.call(A, 'GET', '/bank?month=' + m);
  let r = await get(); eq(r.closing_sen, null, '未设期初不计算');
  await h.call(A, 'PUT', '/bank/opening', { date: m + '-01', amount_sen: 500000, reason: '期初' });
  r = await get(); const led = await h.call(A, 'GET', '/ledger?month=' + m);
  eq(r.opening_sen, 500000); eq(r.in_sen, led.in_sen); eq(r.out_sen, led.out_sen); eq(r.closing_sen, 500000 + led.balance_sen);
  await h.call(A, 'POST', '/ledger', { direction: 'out', category: 'other', amount_sen: 7777, description: 'x', entry_date: d }); const w = (await h.call(A, 'GET', '/ledger?month=' + m)).entries.find((e: any) => e.amount_sen === 7777);
  await h.call(A, 'POST', `/ledger/${w.id}/reverse`, { reason: 'x' }); const r2 = await get(); eq(r2.in_sen, r.in_sen); eq(r2.out_sen, r.out_sen); eq(r2.closing_sen, r.closing_sen);
  await h.call(A, 'PUT', '/bank/check', { month: m, actual_sen: r.closing_sen - 100, note: '银行费' }); eq((await get()).diff_sen, -100);
  await h.call(A, 'POST', '/bank/match', { entry_id: w.id, matched: true }); eq((await get()).unmatched, r2.entries.length - 1);
  const nm = (await db()`select to_char(today() + interval '1 month', 'YYYY-MM') m, to_char(today() - interval '2 months', 'YYYY-MM') p`)[0]; eq((await h.call(A, 'GET', '/bank?month=' + nm.m)).opening_sen, r.closing_sen, '下个月期初 = 本月应有余额'); eq((await h.call(A, 'GET', '/bank?month=' + nm.p)).closing_sen, null);
});

test('到期提醒：30 天内到期、逾期、快到期；记下打开过 WhatsApp 的时间', async () => {
  const o = await h.owner('remind@test.my', A, 'M12'), u = await h.unit(o.tok, { name: 'RR' }), p = (await h.call(o.tok, 'GET', '/units'))[0].periods[0], d = await h.today();
  let r = await h.call(A, 'GET', '/reminders'); assert.ok(r.due_soon.some((b: any) => b.id === p.bills[0].id));
  await h.pay(o.tok, A, p.bills[0].id); await db()`update service_periods set start_date = ${d}::date - 335, end_date = ${d}::date + 30 where id = ${p.id}`;
  r = await h.call(A, 'GET', '/reminders'); const x = r.expiring.find((e: any) => e.id === u.id); eq(x.days, 30); eq(x.opened_at, null); eq(x.owner_phone, h.ph('remind@test.my'));
  await h.call(A, 'POST', '/reminders', { kind: 'expiring', ref: u.id }); assert.ok((await h.call(A, 'GET', '/reminders')).expiring.find((e: any) => e.id === u.id).opened_at);
  await db()`update service_periods set end_date = ${d}::date + 31 where id = ${p.id}`; assert.ok(!(await h.call(A, 'GET', '/reminders')).expiring.some((e: any) => e.id === u.id));
  await db()`update service_periods set end_date = ${d}::date + 5 where id = ${p.id}`; await h.call(o.tok, 'POST', `/units/${u.id}/renew`, { plan: 'M12' }); assert.ok(!(await h.call(A, 'GET', '/reminders')).expiring.some((e: any) => e.id === u.id), '已续约不再提醒');
  const b = (await h.call(o.tok, 'GET', '/units'))[0].periods[0].bills[0]; await db()`update bills set issue_date = issue_date - 9, due_date = ${d}::date - 2 where id = ${b.id}`; r = await h.call(A, 'GET', '/reminders'); eq(r.overdue.find((e: any) => e.id === b.id).days, -2);
});

test('公告：屋主看得到、按已读就收起；停用或过期就看不到；师傅看不到', async () => {
  const f = await h.photo(A, 'announcement'), { id } = await h.call(A, 'POST', '/announcements', { title: '新年休息', body: '1/1 休息一天', title_en: 'New Year', body_en: 'Closed on 1 Jan', file_ids: [f] });
  eq((await h.call(O2.tok, 'GET', '/dashboard')).news[0].title, '新年休息'); await h.call(O2.tok, 'GET', '/files/' + f); await h.call(T1.tok, 'GET', '/files/' + f, undefined, 404);
  await h.call(O2.tok, 'POST', `/announcements/${id}/read`); eq((await h.call(O2.tok, 'GET', '/dashboard')).news.length, 0); eq((await h.call(O2.tok, 'GET', '/announcements')).length, 1);
  const a = (await h.call(A, 'GET', '/announcements'))[0]; eq(a.read_count, 1); assert.ok(a.owner_count > 1); await h.call(T1.tok, 'GET', '/announcements', undefined, 403); await h.call(O2.tok, 'POST', '/announcements', { title: 'x', body: 'x' }, 403);
  await h.call(A, 'PATCH', '/announcements/' + id, { title: '新年休息', body: 'x', expires_on: (await db()`select today() - 1 d`)[0].d }); eq((await h.call(O1.tok, 'GET', '/dashboard')).news.length, 0); await h.call(O1.tok, 'GET', '/files/' + f, undefined, 404);
});

test('空单费 RM30 师傅 6 你 4；各师傅比例不同；改比例不影响已提交的工单；师傅只看到自己的收入', async () => {
  const d = await h.today(), list = async () => (await h.call(A, 'GET', '/finance/payouts')) as any[];
  await h.call(A, 'PATCH', `/users/${T2.id}/share`, { share_bp: 5000, reason: '新师傅' });
  for (const [T, want] of [[T1, 1800], [T2, 1500]] as const) {
    const t = await h.ticket(O1.tok, U1.id); await h.call(A, 'POST', `/tickets/${t.id}/review`, { action: 'accept' });
    await h.call(A, 'PUT', '/itineraries', { date: d, technician_id: T.id, ticket_ids: [...(await db()`select p.ticket_id id from itinerary_stops p join itineraries i on i.id = p.itinerary_id join tickets k on k.id = p.ticket_id where i.date = ${d} and i.technician_id = ${T.id} and k.technician_id = ${T.id} and k.scheduled_date = ${d} order by p.position`).map(x => x.id), t.id] });
    await h.call(T.tok, 'POST', `/tickets/${t.id}/arrive`); await db()`update tickets set arrived_at = now() - interval '11 minutes' where id = ${t.id}`;
    await h.call(T.tok, 'POST', `/tickets/${t.id}/submit`, { kind: 'no_access', note: '没人', called: true, file_ids: [await h.photo(T.tok, 'work')] });
    if (T === T2) await h.call(A, 'PATCH', `/users/${T2.id}/share`, { share_bp: 6000, reason: '改回' });
    const v = await h.call(A, 'POST', `/tickets/${t.id}/verify`, { approve: true, next: 'cancelled', charge: true }); assert.match(v.bill_no, /^INV-/);
    const [bill] = await db()`select id, total_sen from bills where no = ${v.bill_no}`; eq(bill.total_sen, 3000); await h.pay(O1.tok, A, bill.id);
    const p = (await list()).find(x => x.bill_no === v.bill_no); eq(p.kind, 'tech_no_access'); eq(p.amount_sen, want); eq(p.calc.company_sen, 3000 - want);
  }
  const mth = d.slice(0, 7), all = await h.call(A, 'GET', '/wages?month=' + mth), m1 = await h.call(T1.tok, 'GET', `/wages?month=${mth}&technician_id=${T2.id}`);
  assert.ok(m1.rows.length && m1.rows.every((x: any) => x.technician_name === 't1')); assert.ok(all.rows.length > m1.rows.length); await h.call(O1.tok, 'GET', '/wages?month=' + mth, undefined, 403);
  for (const x of all.rows) eq(x.share_sen + x.company_sen, x.base_sen); eq(all.share_sen, all.rows.reduce((a: number, x: any) => a + x.share_sen, 0)); eq(all.paid_sen + all.due_sen + all.waiting_sen, all.share_sen + all.material_sen);
  eq(all.owed_sen, (await list()).filter(p => p.status === 'pending').reduce((a, p) => a + p.amount_sen, 0));
  const one = all.rows.find((x: any) => x.items.length && x.state === 'due'); assert.ok(one.unit_name && one.items[0].code === 'TAP' && one.bill_no);
  const mix = [(await list()).find(p => p.technician_id === T1.id && p.status === 'pending').id, (await list()).find(p => p.technician_id === T2.id && p.status === 'pending').id];
  await h.call(A, 'POST', '/finance/payouts/pay', { ids: mix, paid_on: d }, 400);
  const own = (await list()).filter(p => p.technician_id === T1.id && p.status === 'pending'), r = await h.call(A, 'POST', '/finance/payouts/pay', { ids: own.map(p => p.id), paid_on: d }); eq(r.total_sen, own.reduce((a, p) => a + p.amount_sen, 0));
});

test('分地区：接受后自动排到该区下一次上门日；满了排下星期；紧急单不排；改上门日会跟着改', async () => {
  const o = await h.owner('zone@test.my', A, 'M12'), z = (await h.call(o.tok, 'GET', '/service-info')).zones; eq(z.length, 6); eq(z[0].name_zh, '东部'); eq(z.map((x: any) => x.weekday).join(''), '123456');
  const u = await h.unit(o.tok, { zone_id: z[0].id }), mk = async (x: any = {}) => { const t = await h.ticket(o.tok, u.id, x); await h.call(A, 'POST', `/tickets/${t.id}/review`, { action: 'accept' }); return (await h.call(o.tok, 'GET', '/tickets/' + t.id)); };
  const [{ d1, d2 }] = await db()`select min(d)::date d1, (min(d) + interval '7 days')::date d2 from generate_series(today() + 1, today() + 7, interval '1 day') d where extract(isodow from d) = 1`;
  const a = await mk(); eq(a.target_date, d1); eq(a.zone_zh, '东部');
  await h.call(A, 'PATCH', '/zones/' + z[0].id, { ...z[0], daily_cap: 2 }); eq((await mk()).target_date, d1); const c3 = await mk(); eq(c3.target_date, d2, '满了排下星期'); eq((await h.call(o.tok, 'GET', '/service-info')).zones[0].next_date, d2);
  const em = await mk({ service: 'emergency' }); eq(em.target_date, null); eq(em.service, 'emergency'); eq((await h.call(A, 'GET', '/dashboard')).emergency, 1);
  await h.call(A, 'POST', `/tickets/${em.id}/plan`, { service: 'normal' }); eq((await h.call(o.tok, 'GET', '/tickets/' + em.id)).target_date, d2);
  await h.call(A, 'POST', `/tickets/${a.id}/plan`, { service: 'normal', target_date: d2 }); await h.call(o.tok, 'POST', `/tickets/${a.id}/plan`, { service: 'normal' }, 403);
  await h.call(A, 'PATCH', '/zones/' + z[0].id, { ...z[0], weekday: 2, daily_cap: 15 });
  const ds = await db()`select distinct extract(isodow from t.target_date)::int w from tickets t where t.owner_id = ${o.id}`; eq(ds.map(x => x.w).join(), '2');
  // 两张同时接受也不会超过上限
  await h.call(A, 'PATCH', '/zones/' + z[1].id, { ...z[1], daily_cap: 1 }); const u2 = await h.unit(o.tok, { name: 'Z2', zone_id: z[1].id }), ts = await Promise.all([1, 2, 3].map(() => h.ticket(o.tok, u2.id)));
  await Promise.all(ts.map(t => h.call(A, 'POST', `/tickets/${t.id}/review`, { action: 'accept' }))); eq(new Set((await db()`select target_date from tickets where unit_id = ${u2.id}`).map(x => x.target_date)).size, 3);
});

test('非会员加收：没付会员费就加 RM80，付清后恢复会员价；免费再上门不加；和工钱一样按比例分给师傅', async () => {
  await h.call(A, 'PATCH', '/settings', { non_member_sen: 8000, reason: '测试' });
  const o = await h.owner('member@test.my', A, 'M12'), u = await h.unit(o.tok), get = async () => (await h.call(o.tok, 'GET', '/units'))[0], lab = { labor: [{ price_item_id: item.id, qty: 1 }] };
  eq((await get()).member, false);
  const bill = async (tid: string) => h.call(A, 'POST', '/bills', { kind: 'repair', ticket_id: tid });
  const t1 = await h.ticket(o.tok, u.id); eq((await h.call(o.tok, 'GET', '/tickets/' + t1.id)).surcharge_sen, 8000);
  await finish(t1.id, lab); const b1 = await bill(t1.id); eq(b1.total_sen, 16001);
  const full = await h.call(o.tok, 'GET', '/bills/' + b1.id); eq(full.items.find((i: any) => i.kind === 'non_member').amount_sen, 8000);
  await h.pay(o.tok, A, b1.id); eq((await h.call(A, 'GET', '/finance/payouts')).filter((p: any) => p.bill_no === b1.no).map((p: any) => p.kind + p.amount_sen).join(), 'tech_labor9601');
  { const w = (await h.call(A, 'GET', '/wages?month=' + (await h.today()).slice(0, 7))).rows.find((x: any) => x.bill_no === b1.no); eq([w.labor_sen, w.visit_sen, w.base_sen, w.share_sen, w.company_sen].join(), '8001,8000,16001,9601,6400'); }
  assert.ok((await h.call(A, 'GET', '/ledger?month=' + (await h.today()).slice(0, 7))).by_category.some((x: any) => x.category === 'non_member'));
  const rt = await h.call(o.tok, 'POST', `/tickets/${t1.id}/warranty`, { description: '又漏', contact_name: 'Ali', contact_phone: '0111', file_ids: [await h.photo(o.tok, 'issue')] }); eq((await h.call(o.tok, 'GET', '/tickets/' + rt.id)).surcharge_sen, 0);
  // 报修时未付，完工前付清 → 会员价
  const t2 = await h.ticket(o.tok, u.id); await h.pay(o.tok, A, (await get()).periods[0].bills[0].id); eq((await get()).member, true); await finish(t2.id, lab); eq((await bill(t2.id)).total_sen, 8001);
  // 报修时已是会员，之后逾期也不受影响；逾期后新报的才加
  const t3 = await h.ticket(o.tok, u.id); const [mb] = await db()`select id from bills where unit_id = ${u.id} and kind = 'membership' limit 1`;
  await db()`update bills set status = 'awaiting_payment', issue_date = issue_date - 20, due_date = today() - 5 where id = ${mb.id}`; eq((await get()).member, false);
  await finish(t3.id, lab); eq((await bill(t3.id)).total_sen, 8001); const t4 = await h.ticket(o.tok, u.id); eq((await h.call(A, 'GET', '/tickets/' + t4.id)).member, false);
  await db()`update bills set status = 'paid' where id = ${mb.id}`; await h.call(A, 'PATCH', '/settings', { non_member_sen: 0, reason: '测试完' });
});

test('退房检查：RM35、每项都要检查、管理员补价、屋主选择要修的、自动开维修单、不能超过同意的钱、修好才算可以进新租客', async () => {
  await h.call(A, 'PATCH', '/settings', { non_member_sen: 8000, reason: '测试' });
  const o = await h.owner('moveout@test.my', A, 'M12'), zs = (await h.call(A, 'GET', '/service-info')), u = await h.unit(o.tok, { zone_id: zs.zones[3].id }); eq(zs.inspection_sen, 3500);
  const d = await h.today(), later = (await db()`select (today() + 20)::text d`)[0].d, book = (x: any = {}, s = 200, tok = o.tok) => h.call(tok, 'POST', '/inspections', { unit_id: u.id, ready_from: later, contact_name: '管理处', contact_phone: '0111', ...x }, s);
  await book({}, 404, O2.tok); await book({}, 403, T1.tok); await book({ ready_from: '' }, 400);
  const ins = await book(); await code(book({}, 409), 'inspection_open');
  await h.call(A, 'PATCH', '/settings', { inspection_sen: 5000, reason: '改价' });   // 已预约的照旧价
  await h.call(A, 'POST', `/tickets/${ins.id}/review`, { action: 'accept' }); const planned = (await h.call(o.tok, 'GET', '/tickets/' + ins.id)); assert.ok(planned.target_date >= later); eq(planned.surcharge_sen, 8000, '非会员另收'); eq(planned.labor_sen, 3500);
  await h.call(A, 'PATCH', '/settings', { inspection_sen: 3500, reason: '还原' });
  const cur = (await h.call(A, 'GET', `/itineraries?date=${d}&technician_id=${T1.id}`))[0]?.stops.filter((x: any) => x.current).map((x: any) => x.ticket_id) ?? [];
  await h.call(A, 'PUT', '/itineraries', { date: d, technician_id: T1.id, ticket_ids: [...cur, ins.id] }); await h.call(T1.tok, 'POST', `/tickets/${ins.id}/start`);
  const put = (rows: any[], s = 200, tok = T1.tok) => h.call(tok, 'PUT', `/tickets/${ins.id}/inspection`, { rows }, s), done = async (s = 200) => h.call(T1.tok, 'POST', `/tickets/${ins.id}/submit`, { kind: 'repair', note: '检查完', file_ids: [await h.photo(T1.tok, 'work')] }, s);
  const checks: string[] = (await h.call(T1.tok, 'GET', '/tickets/' + ins.id)).inspection.checks, f = { result: 'bad', qty: 1, material_sen: 0 };
  await put([{ item: 'power', result: 'ok' }]); const inc = await done(409); eq(inc.error, 'inspection_incomplete'); eq(inc.left, checks.length - 1);
  await code(put([{ item: 'power', ...f, place: '客厅', note: '插座松' }], 400), 'photo_required'); await put([{ item: 'x', result: 'ok' }], 400); await put([{ item: 'power', result: 'ok' }], 404, T2.tok); await put([], 403, o.tok);
  const pic = await h.photo(T1.tok, 'work'), pic2 = await h.photo(T1.tok, 'work'), other = await h.photo(T2.tok, 'work');
  await code(put([{ item: 'power', ...f, place: 'a', note: 'b', file_ids: [other] }], 400), 'file_not_usable');
  const rows = [{ item: 'power', ...f, place: '客厅', note: '插座松', qty: 2, price_item_id: item.id, labor_sen: 1, file_ids: [pic] }, { item: 'power', ...f, place: '主人房', note: '开关坏', price_item_id: item.id, material_sen: 1500, material_name: '开关', file_ids: [pic] },
    { item: 'paint', ...f, place: '主人房', note: '墙面发黑', labor_sen: 99999, file_ids: [pic2] }, ...checks.filter(k => !['power', 'paint'].includes(k)).map(k => ({ item: k, result: k === 'heater' ? 'na' : 'ok' }))];
  await put(rows); let x = await h.call(T1.tok, 'GET', '/tickets/' + ins.id); eq(x.inspection.rows[0].labor_sen, 16002, '照价目表算'); eq(x.inspection.rows[2].labor_sen, 0, '师傅不能自己定价');
  await done(); eq((await h.call(o.tok, 'GET', '/tickets/' + ins.id)).inspection.rows.length, 0, '核对前屋主看不到');
  await code(h.call(A, 'POST', `/tickets/${ins.id}/verify`, { approve: true }, 409), 'inspection_price_missing');
  await put(rows.map((r: any) => (r.item === 'paint' ? { ...r, labor_sen: 12000 } : r)), 200, A); eq((await h.call(A, 'GET', '/tickets/' + ins.id)).status, 'pending_review');
  const v = await h.call(A, 'POST', `/tickets/${ins.id}/verify`, { approve: true }), bill = (await h.call(o.tok, 'GET', '/bills')).find((b: any) => b.no === v.bill_no); eq(bill.total_sen, 11500);
  await h.pay(o.tok, A, bill.id); eq((await h.call(A, 'GET', '/finance/payouts')).filter((p: any) => p.bill_no === bill.no).map((p: any) => p.amount_sen).join(), '6900');
  { const w = (await h.call(A, 'GET', '/wages?month=' + d.slice(0, 7))).rows.find((r: any) => r.ticket_id === ins.id); eq([w.labor_sen, w.visit_sen, w.share_sen, w.items[0].name].join(), '3500,8000,6900,退房检查'); }
  eq((await h.call(o.tok, 'GET', '/dashboard')).reports, 1); eq((await h.call(A, 'GET', '/dashboard')).reports, 1);
  // 屋主只修第 2、3 项
  x = await h.call(o.tok, 'GET', '/tickets/' + ins.id); eq(x.warranty, null); eq(x.inspection.surcharge_sen, 8000); const bad = x.inspection.rows.filter((r: any) => r.result === 'bad'), dec = (ids: string[], s = 200, tok = o.tok) => h.call(tok, 'POST', `/tickets/${ins.id}/inspection/decide`, { item_ids: ids }, s);
  await dec([bad[0].id], 404, O2.tok); await dec([bad[0].id], 403, A); await dec([x.inspection.rows.find((r: any) => r.result === 'ok').id], 400);
  const rep = await dec([bad[1].id, bad[2].id]); await dec([bad[1].id], 409);
  const k = await h.call(A, 'GET', '/tickets/' + rep.id); eq([k.status, k.labor_sen, k.material_sen, k.consent_ok, k.inspection.from.id].join(), ['to_schedule', 20001, 1500, true, ins.id].join()); assert.ok(k.target_date >= later);
  // 维修单带上检查照片；换另一位师傅去修也看得到，但只看到同意要修的
  eq(k.files.filter((f: any) => f.kind === 'issue').map((f: any) => f.id).sort().join(), [pic, pic2].sort().join());
  await h.call(T2.tok, 'GET', '/files/' + pic2, undefined, 404); await h.call(A, 'PUT', '/itineraries', { date: later, technician_id: T2.id, ticket_ids: [rep.id] }); await h.call(T2.tok, 'GET', '/files/' + pic2);
  eq((await h.call(T2.tok, 'GET', '/dashboard')).jobs.find((j: any) => j.id === rep.id).photos.length, 2); await h.call(A, 'PUT', '/itineraries', { date: later, technician_id: T2.id, ticket_ids: [] }); await h.call(T2.tok, 'GET', '/files/' + pic2, undefined, 404);
  await h.call(A, 'POST', `/tickets/${rep.id}/quote`, { description: 'x', labor_sen: 1, material_sen: 0 }, 409);
  await h.call(A, 'PUT', '/itineraries', { date: d, technician_id: T1.id, ticket_ids: [...cur, ins.id, rep.id] }); await h.call(T1.tok, 'POST', `/tickets/${rep.id}/start`);
  const its = (qty: number, sen: number, s = 200) => h.call(T1.tok, 'PUT', `/tickets/${rep.id}/items`, { labor: [{ price_item_id: item.id, qty }], materials: [{ name: '开关', qty: 1, unit_sen: sen }] }, s);
  await code(its(2, 1500, 409), 'over_agreed'); eq((await its(1, 1600)).consent_ok, false, '材料比报告贵要再问'); eq((await its(1, 1200)).consent_ok, true);
  await h.call(T1.tok, 'POST', `/tickets/${rep.id}/submit`, { kind: 'repair', note: '修好', file_ids: [await h.photo(T1.tok, 'work')] }); await h.call(A, 'POST', `/tickets/${rep.id}/verify`, { approve: true });
  eq((await h.call(A, 'POST', '/bills', { kind: 'repair', ticket_id: rep.id })).total_sen, 8001 + 12000 + 1200 + 8000);
  x = await h.call(o.tok, 'GET', '/tickets/' + ins.id); eq([x.inspection.fixed, x.inspection.skipped, x.inspection.ready].join(), 'true,1,false');
  // 全部正常 → 直接可以进新租客
  await h.pay(o.tok, A, (await h.call(o.tok, 'GET', '/units'))[0].periods[0].bills[0].id);
  const i2 = await book({ ready_from: d }); await h.call(A, 'PUT', '/itineraries', { date: d, technician_id: T1.id, ticket_ids: [...cur, ins.id, rep.id, i2.id] }); await h.call(T1.tok, 'POST', `/tickets/${i2.id}/start`);
  await h.call(T1.tok, 'PUT', `/tickets/${i2.id}/inspection`, { rows: checks.map(k => ({ item: k, result: 'ok' })) }); await h.call(T1.tok, 'POST', `/tickets/${i2.id}/submit`, { kind: 'repair', note: '好', file_ids: [await h.photo(T1.tok, 'work')] }); await h.call(A, 'POST', `/tickets/${i2.id}/verify`, { approve: true });
  eq((await h.call(o.tok, 'GET', '/tickets/' + i2.id)).inspection.ready, true); eq((await h.call(o.tok, 'GET', '/tickets/' + i2.id)).bills[0].total_sen, 3500, '会员只付 RM35'); await h.call(A, 'PATCH', '/settings', { non_member_sen: 0, reason: '测试完' });
});

test('视频：直接上传、核对内容、只有本人和有关的人可以看；假视频和太大的不收', async () => {
  const mp4 = new Uint8Array([0, 0, 0, 24, ...new TextEncoder().encode('ftypisom....video')]), key = async (id: string) => (await db()`select key from pending_uploads where id = ${id}`)[0].key;
  const up = async (tok: string, kind: string, d: Uint8Array, s = 200) => { const p = await h.call(tok, 'POST', '/files/video', { kind, size: d.length }), k = await key(p.id); eq(p.url, 'mem:' + k); await h.stores.main.put(k, d); return { k, r: await h.call(tok, 'POST', '/files/video/finish', { id: p.id }, s) }; };
  const { r } = await up(O1.tok, 'issue', mp4); eq(r.mime, 'video/mp4');
  const t = await h.call(O1.tok, 'POST', '/tickets', { unit_id: U1.id, location: '厨房', description: '漏水', contact_name: 'Ali', contact_phone: '0111', file_ids: [r.id] });
  for (const x of [O1.tok, A]) assert.match((await h.call(x, 'GET', `/files/${r.id}/link`)).url, /^mem:/);
  await h.call(O2.tok, 'GET', `/files/${r.id}/link`, undefined, 404); await h.call(T1.tok, 'GET', `/files/${r.id}/link`, undefined, 404); await h.call(null, 'GET', `/files/${r.id}/link`, undefined, 401);
  await h.call(A, 'PUT', '/itineraries', { date: '2027-03-03', technician_id: T1.id, ticket_ids: [t.id] }); await h.call(T1.tok, 'GET', `/files/${r.id}/link`);
  const bad = await up(O1.tok, 'issue', new TextEncoder().encode('<html>not a video</html>'), 400); eq(bad.r.error, 'video_type'); eq(await h.stores.main.get(bad.k), null);
  const heic = await up(O1.tok, 'issue', new Uint8Array([0, 0, 0, 24, ...new TextEncoder().encode('ftypheic....')]), 400); eq(heic.r.error, 'video_type');
  await code(h.call(O1.tok, 'POST', '/files/video', { kind: 'issue', size: 51 * 1024 * 1024 }, 400), 'video_too_large');
  await h.call(O1.tok, 'POST', '/files/video', { kind: 'work', size: 10 }, 403); await h.call(T1.tok, 'POST', '/files/video', { kind: 'issue', size: 10 }, 403);
  const p = await h.call(O1.tok, 'POST', '/files/video', { kind: 'issue', size: 10 }); await h.call(O2.tok, 'POST', '/files/video/finish', { id: p.id }, 404);   // 别人不能代为完成
  await up(T1.tok, 'work', mp4);
});

test('自动派工：只派那一天那一区的单给负责的师傅；已排好的次序不动；紧急单不派；没有指定而有两位师傅就不乱派', async () => {
  const o = await h.owner('auto@test.my', A, 'M12'), zs = (await h.call(A, 'GET', '/service-info')).zones, z = zs[4], u = await h.unit(o.tok, { zone_id: z.id }), other = await h.unit(o.tok, { name: 'X-2', zone_id: zs[5].id });
  const mk = async (unit: string, x: any = {}) => { const t = await h.ticket(o.tok, unit, x); await h.call(A, 'POST', `/tickets/${t.id}/review`, { action: 'accept' }); return t.id; };
  const a = await mk(u.id), b = await mk(u.id), far = await mk(other.id), em = await mk(u.id, { service: 'emergency' }); let day = (await h.call(A, 'GET', '/tickets/' + a)).target_date;
  day = (await db()`select ${day}::date + 21 d`)[0].d; await db()`update tickets set target_date = ${day} where id = any(${[a, b, em]}::uuid[])`;   // 用没有其他单的日子
  eq((await h.call(A, 'POST', '/itineraries/auto', { date: day })).assigned, 0);
  const { name_zh, name_en, areas, weekday, daily_cap } = z; await h.call(A, 'PATCH', '/zones/' + z.id, { name_zh, name_en, areas, weekday, daily_cap, active: true, technician_id: T2.id });
  const oz = (await h.call(o.tok, 'GET', '/service-info')).zones[4]; eq(oz.technician_name, undefined);   // 屋主看不到内部安排
  await h.call(A, 'PUT', '/itineraries', { date: day, technician_id: T2.id, ticket_ids: [b] });
  const r = await h.call(A, 'POST', '/itineraries/auto', { date: day }); eq(r.assigned, 1); eq((await h.call(A, 'POST', '/itineraries/auto', { date: day })).assigned, 0);
  const st = (await h.call(T2.tok, 'GET', '/itineraries?date=' + day))[0].stops; eq(st.map((x: any) => x.ticket_id).join(), [b, a].join());
  for (const x of [far, em]) eq((await h.call(A, 'GET', '/tickets/' + x)).status, 'to_schedule');
  // 每晚由系统自动执行（没有登入的人）
  const c = await mk(u.id), { autoDispatch } = await import('../src/tickets.ts'); await db()`update tickets set target_date = ${day} where id = ${c}`; eq((await autoDispatch(null, day)).assigned, 1);
  const last = (await h.call(A, 'GET', '/itineraries?date=' + day)).find((x: any) => x.technician_id === T2.id); eq(last.stops.length, 3); eq(last.updated_by_name, null);
});

test('月报数字和明细一致；屋主不能看别人的', async () => {
  const m = (await h.today()).slice(0, 7), r = await h.call(O1.tok, 'GET', `/reports/owner?month=${m}&owner_id=${O2.id}`);
  eq(r.owner.id, O1.id);
  const rep = r.bills.filter((b: any) => b.kind !== 'membership'), s = (k: string) => rep.reduce((a: number, b: any) => a + b[k], 0);
  eq(r.repair_total_sen, s('total_sen')); eq(s('total_sen'), s('labor_sen') + s('material_sen') + s('other_sen'));
  eq(r.submitted, (await db()`select count(*)::int n from tickets where owner_id = ${O1.id} and to_char(created_at at time zone 'Asia/Kuala_Lumpur', 'YYYY-MM') = ${m}`)[0].n);
  assert.ok(r.completed > 0 && r.material_total_sen > 0);
  eq(r.paid_total_sen, r.payments.reduce((a: number, p: any) => a + p.amount_sen, 0)); assert.ok(r.payments.every((p: any) => p.receipt_no));
  eq(r.outstanding_sen, (await db()`select sum(total_sen)::int n from bills where owner_id = ${O1.id} and status in ('awaiting_payment','payment_review')`)[0].n);
});

test('验收 9：备份、校验、还原；损坏备份被拒；照片可由备份修复；排程要密钥', async () => {
  const b = await h.call(A, 'POST', '/backups'), before = await db()`select count(*)::int n, sum(amount_sen)::int s from ledger_entries`;
  await h.call(A, 'POST', `/backups/${b.id}/verify`);
  while ((await h.call(A, 'POST', '/backups/copy-files')).remaining);
  eq((await db()`select count(*)::int n from files where backed_up_at is null or secondary_at is null`)[0].n, 0);
  const k = [...h.stores.main.m.keys()]; h.stores.main.m.delete(k[0]); h.stores.main.m.set(k[1], new Uint8Array([1]));
  let after: string | null = null, fixed = 0; do { const v = await h.call(A, 'POST', '/backups/verify-files', { after }); fixed += v.repaired.length; eq(v.broken.length, 0); after = v.next; } while (after);
  eq(fixed, 2); eq(h.stores.main.m.get(k[1])!.length > 1, true);
  const extra = await h.ticket(O1.tok, U1.id); const [{ n: logs }] = await db()`select count(*)::int n from audit_logs`;
  await code(h.call(A, 'POST', `/backups/${b.id}/restore`, { password: 'nope', reason: 'x' }, 403), 'password_wrong');
  const file = await h.call(A, 'GET', `/backups/${b.id}/download`);
  await h.call(A, 'POST', `/backups/${b.id}/restore`, { password: h.PW, reason: '演习' });
  await h.call(A, 'GET', '/me', undefined, 401);                                           // 还原后全部人重新登入
  A = await h.login('boss@test.my'); O1.tok = await h.login('o1@test.my');
  await h.call(A, 'GET', '/tickets/' + extra.id, undefined, 404);
  const now = await db()`select count(*)::int n, sum(amount_sen)::int s from ledger_entries`; assert.deepEqual({ ...now[0] }, { ...before[0] });
  assert.ok((await db()`select count(*)::int n from audit_logs`)[0].n > logs, '操作纪录保留');
  assert.ok((await h.ticket(O1.tok, U1.id)).no > extra.no, '号码不重用');
  await assert.rejects(db()`delete from ledger_entries`, /append-only/);
  const pre = (await h.call(A, 'GET', '/backups')).backups.find((x: any) => x.kind === 'pre_restore');
  await h.call(A, 'POST', `/backups/${pre.id}/restore`, { password: h.PW, reason: '回到还原前' });
  A = await h.login('boss@test.my'); await h.call(A, 'GET', '/tickets/' + extra.id);
  // 旧版本的备份（没有新表、新栏位）也能还原；还原到号码较小的资料库不会撞号
  { const j = JSON.parse(gunzipSync(file).toString()); for (const t of ['zones', 'announcements', 'announcement_reads', 'bank_checks', 'bank_matches', 'reminders']) delete j.tables[t];
    j.tables.files = j.tables.files.filter((f: any) => !f.announcement_id); for (const f of j.tables.files) delete f.announcement_id;
    for (const p of j.tables.payments) delete p.receipt_no; for (const x of j.tables.tickets) delete x.prep_note, delete x.service; for (const x of j.tables.units) delete x.zone_id; for (const x of j.tables.users) delete x.share_bp; j.tables.settings = j.tables.settings.filter((s: any) => !/^(company_|bank_opening|technician)/.test(s.key));
    const old = await h.call(A, 'POST', '/backups/import', new Uint8Array(gzipSync(JSON.stringify(j)))); await db()`select setval('rooma.bill_no', 1)`;
    await h.call(A, 'POST', `/backups/${old.id}/restore`, { password: h.PW, reason: '旧版本' });
    A = await h.login('boss@test.my'); eq((await h.call(A, 'GET', '/settings')).company_name, 'ROOMA LIVING PLT'); eq((await h.call(A, 'GET', '/service-info')).zones.length, 6);
    const [{ mx, seq }] = await db()`select max(substr(no, 5)::int) mx, (select last_value::int from bill_no) seq from bills`; assert.ok(seq >= mx);
    await h.call(A, 'POST', `/backups/${pre.id}/restore`, { password: h.PW, reason: '回来' }); A = await h.login('boss@test.my'); }
  // 由下载档汇入
  const imp = await h.call(A, 'POST', '/backups/import', file); await h.call(A, 'POST', `/backups/${imp.id}/verify`);
  await code(h.call(A, 'POST', '/backups/import', new Uint8Array([1, 2, 3]), 400), 'backup_invalid');
  // 主备份损坏 → 用第二位置；两份都坏 → 拒绝
  const [{ key }] = await db()`select key from backups where id = ${b.id}`; h.stores.backup.m.set(key, new Uint8Array([0])); await h.call(A, 'POST', `/backups/${b.id}/verify`);
  h.stores.second.m.delete(key); await code(h.call(A, 'POST', `/backups/${b.id}/verify`, undefined, 409), 'backup_damaged');
  await h.call(null, 'POST', '/cron', undefined, 403);
  const cron = async () => (await h.app.request('/api/cron', { method: 'POST', headers: { 'x-cron-secret': 'x'.repeat(40) } })).json() as any;
  assert.ok((await cron()).backup); eq((await cron()).backup, null);
});

test('安全：匿名角色读不到资料库；档案伪装、SQL 注入字串、CORS', async () => {
  for (const r of ['anon', 'authenticated']) await assert.rejects(db().begin(async (t: any) => { await t.unsafe('set local role ' + r); await t.unsafe('select * from rooma.users'); }), /permission denied/);
  eq((await db()`select count(*)::int n from pg_tables where schemaname = 'rooma' and not rowsecurity`)[0].n, 0);
  await code(h.call(A, 'POST', '/files?kind=issue', new TextEncoder().encode('<script>alert(1)</script>'), 400), 'file_type');
  await h.call(A, 'GET', `/audit?q=${encodeURIComponent("'; drop table users;--")}`); await h.call(A, 'GET', "/tickets/1'or'1'='1", undefined, 404);
  const cors = async (o: string) => (await h.app.request('/api/health', { headers: { origin: o } })).headers.get('access-control-allow-origin');
  eq(await cors('https://app.test'), 'https://app.test'); eq(await cors('https://evil.test'), null);
  assert.ok((await h.call(A, 'GET', '/audit')).length > 20);
  for (const x of ['admin', 'owner']) await h.call(x === 'admin' ? A : (O1.tok = await h.login('o1@test.my')), 'GET', '/dashboard');
  T1.tok = await h.login('t1@test.my'); await h.call(T1.tok, 'GET', '/dashboard'); await h.call(T1.tok, 'GET', '/tickets');
});

test('没有环境变数时由 Vault 读取钥匙；没有钥匙就拒绝保存门锁资料', async () => {
  await db().unsafe(`create schema vault; create table vault.decrypted_secrets(name text, decrypted_secret text)`);
  const old = process.env.CRON_SECRET; delete process.env.CRON_SECRET;
  eq(await h.core.secret('CRON_SECRET'), '');
  await h.call(null, 'POST', '/cron', undefined, 403);
  await db()`insert into vault.decrypted_secrets values ('rooma_cron_secret', ${'v'.repeat(64)})`;
  eq((await h.app.request('/api/cron', { method: 'POST', headers: { 'x-cron-secret': 'v'.repeat(64) } })).status, 200);
  process.env.CRON_SECRET = old;
});

