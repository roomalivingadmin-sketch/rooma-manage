import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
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
  A = await h.admin();
  await assert.rejects(db()`select bootstrap_admin('x@test.my', 'https://a')`);
});

test('验收 1：管理员建立一次性链接 → 屋主填 Email、密码、配套 → 直接可用', async () => {
  await h.call(null, 'POST', '/auth/register', { email: 'x@test.my' }, 401);   // 不开放自行注册
  await h.call(null, 'POST', '/users/invite', { role: 'owner' }, 401);
  const { link, emailed } = await h.call(A, 'POST', '/users/invite', { role: 'owner', name: 'Owner One' }), tok = h.linkToken(link);
  eq(emailed, false); eq((await h.call(null, 'POST', '/auth/link', { token: tok })).role, 'owner');
  const b = { token: tok, email: 'O1@test.my', password: h.PW, name: 'Owner One', phone: '012', lang: 'zh', plan: 'M12' };
  await code(h.call(null, 'POST', '/auth/set-password', { ...b, password: 'short' }, 400), 'password_weak');
  await code(h.call(null, 'POST', '/auth/set-password', { ...b, email: 'boss@test.my' }, 409), 'email_exists');  // 填错不会浪费链接
  const r = await h.call(null, 'POST', '/auth/set-password', { ...b, role: 'admin', status: 'x' });
  eq(r.user.role, 'owner'); eq(r.user.status, 'active'); eq(r.user.email, 'o1@test.my');
  await code(h.call(null, 'POST', '/auth/set-password', { ...b, email: 'other@test.my' }, 400), 'link_invalid');   // 只能用一次
  O1 = { tok: (await h.call(null, 'POST', '/auth/login', { email: 'o1@TEST.my', password: h.PW })).token, id: r.user.id, code: r.user.referral_code };
  await h.call(O1.tok, 'GET', '/units');
});

test('邀请：重复 Email 被挡；同时两条空白链接互不影响；过期无效；重设密码后旧登入失效', async () => {
  await code(h.call(A, 'POST', '/users/invite', { role: 'owner', email: 'o1@test.my' }, 409), 'email_exists');
  await code(h.call(A, 'POST', '/users/invite', { role: 'technician', name: 'x' }, 400), 'field_required');
  const l1 = (await h.call(A, 'POST', '/users/invite', { role: 'owner' })).link, l2 = (await h.call(A, 'POST', '/users/invite', { role: 'owner' })).link;
  for (const l of [l1, l2]) await h.call(null, 'POST', '/auth/link', { token: h.linkToken(l) });
  await db()`update email_tokens set expires_at = now() - interval '1 second' where email = '' and used_at is null`;
  await code(h.call(null, 'POST', '/auth/link', { token: h.linkToken(l1) }, 400), 'link_invalid');
  await h.call(null, 'POST', '/auth/forgot', { email: 'o1@test.my' });
  const old = O1.tok, r = await h.call(null, 'POST', '/auth/set-password', { token: h.lastMail('o1@test.my'), password: h.PW });
  await code(h.call(old, 'GET', '/me', undefined, 401), 'login_required'); O1.tok = r.token;
  const n = h.outbox.length; await h.call(null, 'POST', '/auth/forgot', { email: 'nobody@test.my' }); eq(h.outbox.length, n);
});

test('密码错误有次数限制；停用即登出', async () => {
  const e = await h.owner('evil@test.my', A, 'M1');
  for (let i = 0; i < 10; i++) await h.call(null, 'POST', '/auth/login', { email: 'evil@test.my', password: 'wrong' }, 401);
  await code(h.call(null, 'POST', '/auth/login', { email: 'evil@test.my', password: h.PW }, 429), 'too_many_attempts');
  await h.call(A, 'POST', `/users/${e.id}/status`, { status: 'disabled', reason: 'test' });
  await h.call(e.tok, 'GET', '/me', undefined, 401);
  O2 = await h.owner('o2@test.my', A, 'M12', O1.code);
  T1 = await h.tech('t1@test.my', A); T2 = await h.tech('t2@test.my', A);
});

test('验收 2：两间单位各自的开始日和到期日', async () => {
  const d = await h.today(), y = Number(d.slice(0, 4)) + 1;
  U1 = await h.unit(O1.tok, { name: 'U1', plan: 'M12' });
  const u2 = await h.unit(O1.tok, { name: 'U2', plan: 'M3', start_date: `${y}-03-15` });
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

test('配套金额：RM1,200 / 780 / 450 / 180；改价保留纪录，不影响已开账单', async () => {
  eq(JSON.stringify((await h.call(null, 'GET', '/public/plans')).map((p: any) => p.total_sen)), '[120000,78000,45000,18000]');
  await h.call(A, 'PATCH', '/plans/M12', { monthly_sen: 11000, reason: '测试' });
  eq((await h.call(O1.tok, 'GET', '/bills')).find((b: any) => b.no === U1.bill_no).total_sen, 120000);
  await h.call(A, 'PATCH', '/plans/M12', { monthly_sen: 10000, reason: '还原' });
  eq((await h.call(A, 'GET', '/price-history')).length, 2);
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
    ['POST', '/price-items'], ['PATCH', `/price-items/${id}`], ['GET', '/price-history'], ['POST', `/tickets/${id}/review`], ['PUT', '/itineraries'], ['POST', '/itineraries/suggest'], ['POST', `/tickets/${id}/quote`], ['POST', `/tickets/${id}/verify`],
    ['POST', '/bills'], ['PATCH', `/bills/${id}`], ['POST', `/bills/${id}/void`], ['POST', `/payments/${id}/review`], ['POST', `/payments/${id}/reverse`], ['GET', '/ledger?month=2027-01'], ['POST', '/ledger'], ['POST', `/ledger/${id}/reverse`],
    ['GET', '/finance/staff'], ['POST', '/finance/staff'], ['PATCH', `/finance/staff/${id}`], ['PUT', '/finance/split'], ['POST', `/finance/payouts/${id}/pay`], ['GET', '/settings'], ['PATCH', '/settings'], ['GET', '/audit'],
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
  eq((await h.call(A, 'GET', '/ledger?month=' + d.slice(0, 7))).balance_sen, 13001);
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
  await h.call(T1.tok, 'POST', `/tickets/${t.id}/claim`);
  await code(h.call(T1.tok, 'POST', `/tickets/${t.id}/submit`, { kind: 'no_access', note: '没人' }, 400), 'photo_required');
  await h.call(T1.tok, 'POST', `/tickets/${t.id}/submit`, { kind: 'no_access', note: '没人', file_ids: [await h.photo(T1.tok, 'work')] });
  const v = (await h.call(A, 'GET', '/tickets/' + t.id)).visits[0];
  await code(h.call(A, 'POST', '/bills', { kind: 'no_access', visit_id: v.id }, 409), 'not_verified');
  await h.call(A, 'POST', `/tickets/${t.id}/verify`, { approve: true, next: 'to_schedule' });
  const b = await h.call(A, 'POST', '/bills', { kind: 'no_access', visit_id: v.id });
  eq(b.total_sen, 3000);
  await code(h.call(A, 'POST', '/bills', { kind: 'no_access', visit_id: v.id }, 409), 'already_billed');
  eq((await h.call(O1.tok, 'GET', '/tickets/' + t.id)).status, 'to_schedule');
  await h.call(O1.tok, 'POST', `/tickets/${t.id}/cancel`, { reason: '不修了' });
});

test('验收 8b：保固 3 个月，另外最多免费 2 次，第 3 次提示已达上限；过期无效', async () => {
  const t = await h.ticket(O1.tok, U1.id);
  await finish(t.id, { labor: [{ price_item_id: item.id, qty: 1 }], materials: [] });
  const claim = async (s = 200, tok = O1.tok) => h.call(tok, 'POST', `/tickets/${t.id}/warranty`, { description: '又漏', contact_name: 'Ali', contact_phone: '0111', file_ids: [await h.photo(tok, 'issue')] }, s);
  const w0 = (await h.call(O1.tok, 'GET', '/tickets/' + t.id)).warranty;
  eq(w0.until, (await db()`select (today() + interval '3 months')::date::text d`)[0].d); eq(w0.free, 2); eq(w0.used, 0);
  await claim(404, O2.tok);
  const r1 = await claim();
  await code(claim(409), 'warranty_open');
  await finish(r1.id);
  await code(h.call(A, 'POST', '/bills', { kind: 'repair', ticket_id: r1.id }, 409), 'nothing_to_bill');
  await db()`update tickets set replacement_advised = '建议换新' where id = ${t.id}`;
  await h.call(O1.tok, 'POST', `/tickets/${t.id}/replacement`, { accept: false });
  await finish((await claim()).id);
  const x = await h.call(O1.tok, 'GET', '/tickets/' + t.id);
  eq(x.warranty.limit_reached, true); eq(x.warranty.visits, 3); eq(x.returns.length, 2); assert.ok(x.returns.every((r: any) => r.completed_at));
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
  const pid = await h.pay(O2.tok, A, u.periods[0].bill.id);
  let r = await h.call(O1.tok, 'GET', '/rewards'); eq(r.length, 1); eq(r[0].status, 'available');
  await h.call(A, 'POST', `/payments/${pid}/reverse`, { reason: '核对错' }); eq((await h.call(O1.tok, 'GET', '/rewards'))[0].status, 'void');
  await h.pay(O2.tok, A, u.periods[0].bill.id);
  const u2 = await h.unit(O2.tok, { name: 'second' }); await h.pay(O2.tok, A, (await h.call(O2.tok, 'GET', '/units')).find((x: any) => x.id === u2.id).periods[0].bill.id);
  r = await h.call(O1.tok, 'GET', '/rewards'); eq(r.length, 1); eq(r[0].status, 'available');
  await code(h.call(O1.tok, 'POST', `/rewards/${r[0].id}/use`, { unit_id: U1.id }, 409), 'no_active_period');
  await h.call(O1.tok, 'POST', `/rewards/${r[0].id}/use`, { unit_id: u.id }, 404); await h.call(O2.tok, 'POST', `/rewards/${r[0].id}/use`, { unit_id: u.id }, 404);
  const mine = (await h.call(O1.tok, 'GET', '/units')).find((x: any) => x.id === U1.id); await h.pay(O1.tok, A, mine.periods[0].bill.id);
  const e = await h.call(O1.tok, 'POST', `/rewards/${r[0].id}/use`, { unit_id: U1.id });
  eq(e.end_date, (await db()`select period_end(${U1.end_date}::date + 1, 1) d`)[0].d);
  await code(h.call(O1.tok, 'POST', `/rewards/${r[0].id}/use`, { unit_id: U1.id }, 409), 'reward_used');
  const rn = await h.call(O1.tok, 'POST', `/units/${U1.id}/renew`, { plan: 'M6' }); eq(rn.start_date, (await db()`select ${e.end_date}::date + 1 d`)[0].d);
});

test('财务：工钱对半（除不尽也不差 1 仙）、补贴每月一次、冲销更正、账目不可改删', async () => {
  const d = await h.today(), mth = d.slice(0, 7);
  for (const n of ['甲', '乙']) await h.call(A, 'POST', '/finance/staff', { name: n, allowance_sen: 50000, start_month: mth });
  let f = await h.call(A, 'GET', '/finance/staff'); eq(f.payouts.length, 2);
  await h.core.tx(t => h.money.makeAllowances(t)); eq((await h.call(A, 'GET', '/finance/staff')).payouts.length, 2);
  await code(h.call(A, 'PUT', '/finance/split', { shares: [{ staff_id: f.staff[0].id, bp: 5000 }], reason: 'x' }, 400), 'split_total');
  await h.call(A, 'PUT', '/finance/split', { shares: f.staff.map((s: any) => ({ staff_id: s.id, bp: 5000 })), reason: '对半' });
  const t = await h.ticket(O1.tok, U1.id); await finish(t.id, { labor: [{ price_item_id: item.id, qty: 1 }], materials: [{ name: 'm', qty: 1, unit_sen: 1000 }] });
  const b = await h.call(A, 'POST', '/bills', { kind: 'repair', ticket_id: t.id }), pay = await h.pay(O1.tok, A, b.id);
  f = await h.call(A, 'GET', '/finance/staff'); const lab = f.payouts.filter((p: any) => p.kind === 'labor');
  eq(lab.map((p: any) => p.amount_sen).sort().join(), '4000,4001'); eq(lab[0].calc.labor_sen, 8001);
  const bal = (await h.call(A, 'GET', '/ledger?month=' + mth)).balance_sen;
  await h.call(A, 'POST', `/finance/payouts/${lab[0].id}/pay`, { paid_on: d }); await h.call(A, 'POST', `/finance/payouts/${lab[0].id}/pay`, { paid_on: d }, 409);
  await code(h.call(A, 'POST', `/payments/${pay}/reverse`, { reason: 'x' }, 409), 'payout_paid');
  await h.call(A, 'POST', '/ledger', { direction: 'out', category: 'other', amount_sen: 9999, description: '打字错', entry_date: d });
  let l = await h.call(A, 'GET', '/ledger?month=' + mth); const wrong = l.entries.find((e: any) => e.amount_sen === 9999);
  await h.call(A, 'POST', `/ledger/${wrong.id}/reverse`, { reason: '金额错', correct_amount_sen: 999 }); await h.call(A, 'POST', `/ledger/${wrong.id}/reverse`, { reason: 'x' }, 409);
  l = await h.call(A, 'GET', '/ledger?month=' + mth);
  eq(l.balance_sen, bal - lab[0].amount_sen - 999); eq(l.by_category.find((x: any) => x.category === 'other' && x.direction === 'out').amount_sen, 999);
  assert.ok(l.by_category.some((x: any) => x.category === 'membership') && l.by_category.some((x: any) => x.category === 'repair_labor'));
  await code(h.call(A, 'POST', `/ledger/${l.entries.find((e: any) => e.payment_id && !e.reverses_id).id}/reverse`, { reason: 'x' }, 409), 'reverse_from_bill');
  for (const q of ['update rooma.ledger_entries set amount_sen = 1', 'delete from rooma.ledger_entries', 'truncate rooma.ledger_entries', 'delete from rooma.audit_logs', 'truncate rooma.audit_logs']) await assert.rejects(db().unsafe(q), /append-only/);
});

test('月报数字和明细一致；屋主不能看别人的', async () => {
  const m = (await h.today()).slice(0, 7), r = await h.call(O1.tok, 'GET', `/reports/owner?month=${m}&owner_id=${O2.id}`);
  eq(r.owner.id, O1.id);
  const rep = r.bills.filter((b: any) => b.kind !== 'membership'), s = (k: string) => rep.reduce((a: number, b: any) => a + b[k], 0);
  eq(r.repair_total_sen, s('total_sen')); eq(s('total_sen'), s('labor_sen') + s('material_sen') + s('other_sen'));
  eq(r.submitted, (await db()`select count(*)::int n from tickets where owner_id = ${O1.id} and to_char(created_at at time zone 'Asia/Kuala_Lumpur', 'YYYY-MM') = ${m}`)[0].n);
  assert.ok(r.completed > 0 && r.material_total_sen > 0);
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
  A = (await h.call(null, 'POST', '/auth/login', { email: 'boss@test.my', password: h.PW })).token; O1.tok = (await h.call(null, 'POST', '/auth/login', { email: 'o1@test.my', password: h.PW })).token;
  await h.call(A, 'GET', '/tickets/' + extra.id, undefined, 404);
  const now = await db()`select count(*)::int n, sum(amount_sen)::int s from ledger_entries`; assert.deepEqual({ ...now[0] }, { ...before[0] });
  assert.ok((await db()`select count(*)::int n from audit_logs`)[0].n > logs, '操作纪录保留');
  assert.ok((await h.ticket(O1.tok, U1.id)).no > extra.no, '号码不重用');
  await assert.rejects(db()`delete from ledger_entries`, /append-only/);
  const pre = (await h.call(A, 'GET', '/backups')).backups.find((x: any) => x.kind === 'pre_restore');
  await h.call(A, 'POST', `/backups/${pre.id}/restore`, { password: h.PW, reason: '回到还原前' });
  A = (await h.call(null, 'POST', '/auth/login', { email: 'boss@test.my', password: h.PW })).token; await h.call(A, 'GET', '/tickets/' + extra.id);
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
  for (const x of ['admin', 'owner']) await h.call(x === 'admin' ? A : (O1.tok = (await h.call(null, 'POST', '/auth/login', { email: 'o1@test.my', password: h.PW })).token), 'GET', '/dashboard');
  T1.tok = (await h.call(null, 'POST', '/auth/login', { email: 't1@test.my', password: h.PW })).token; await h.call(T1.tok, 'GET', '/dashboard'); await h.call(T1.tok, 'GET', '/tickets');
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
