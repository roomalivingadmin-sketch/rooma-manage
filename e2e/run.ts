// 完整流程实测：真 Deno（Supabase Edge Function 用的执行环境）+ 真 PostgreSQL + 模拟 Supabase Storage + 真浏览器
import { execFile, spawn, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import postgres from 'postgres';
import { chromium } from 'playwright-core';
import type { Page } from 'playwright-core';
import { freshDb } from '../server/test/helper.ts';

const OUT = 'e2e/out'; mkdirSync(OUT, { recursive: true });
const DB = await freshDb('rooma_e2e'), KEY = 'sb_secret_test';
{ const s = postgres(DB, { onnotice: () => {} }); await s.unsafe(`create schema vault; create table vault.decrypted_secrets(name text, decrypted_secret text)`); await s`insert into vault.decrypted_secrets values ('rooma_data_key', ${Buffer.alloc(32, 3).toString('base64')})`; await s.end(); }
const objects = new Map<string, { d: Buffer; t: string }>();
const storage = createServer(async (q, r) => {
  // 直接上传和观看：只认有效的一次性网址
  r.setHeader('access-control-allow-origin', '*'); r.setHeader('access-control-allow-headers', '*'); r.setHeader('access-control-allow-methods', 'PUT, GET');
  if (q.method === 'OPTIONS') { r.writeHead(200).end(); return; }
  { const [p, tk] = q.url!.split('?token='), m = /^\/storage\/v1\/object\/(?:upload\/)?sign\/(.+)$/.exec(p);
    if (m && q.method === 'POST' && q.headers.apikey === KEY) { for await (const _ of q); const k = `${p.replace('/storage/v1', '')}?token=T`; r.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(p.includes('/upload/') ? { url: k } : { signedURL: k })); return; }
    if (m && tk !== 'T') { r.writeHead(400).end('{}'); return; }
    if (m && q.method === 'PUT') { const b: Buffer[] = []; for await (const c of q) b.push(c as Buffer); objects.set(m[1], { d: Buffer.concat(b), t: q.headers['content-type']! }); r.writeHead(200).end('{}'); return; }
    if (m && q.method === 'GET') { const o = objects.get(m[1]); if (!o) { r.writeHead(400).end('{}'); return; } const g = /bytes=(\d+)-(\d*)/.exec(q.headers.range ?? ''); if (!g) { r.writeHead(200, { 'content-type': o.t, 'accept-ranges': 'bytes' }).end(o.d); return; } const f = +g[1], e = g[2] ? Math.min(+g[2], o.d.length - 1) : o.d.length - 1; r.writeHead(206, { 'content-type': o.t, 'accept-ranges': 'bytes', 'content-range': `bytes ${f}-${e}/${o.d.length}` }).end(o.d.subarray(f, e + 1)); return; } }
  if (q.headers.apikey !== KEY || q.headers.authorization) { r.writeHead(403).end('{}'); return; }
  const k = q.url!.replace('/storage/v1/object/', '');
  if (q.method === 'POST') { const b: Buffer[] = []; for await (const c of q) b.push(c as Buffer); objects.set(k, { d: Buffer.concat(b), t: q.headers['content-type']! }); r.writeHead(200).end('{}'); }
  else if (q.method === 'GET') { const o = objects.get(k); o ? r.writeHead(200, { 'content-type': o.t }).end(o.d) : r.writeHead(400).end('{"statusCode":"404","error":"not_found"}'); }
  else { objects.delete(k); r.writeHead(200).end('{}'); }
}).listen(9911);
const web = createServer((q, r) => {
  const p = q.url!.split('?')[0]; if (p === '/config.js') { r.writeHead(200, { 'content-type': 'text/javascript' }).end("window.ROOMA_API='http://localhost:8788/api'"); return; }
  try { r.writeHead(200, { 'content-type': ({ '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' } as any)[extname(p)] ?? 'text/html' }).end(readFileSync(join('web/dist', p === '/' ? 'index.html' : p))); } catch { r.writeHead(404).end(); }
}).listen(5180);
const mails: any[] = [];
const deno = spawn('npx', ['deno', 'run', '-A', 'supabase/functions/api/index.js'], { detached: true, env: { ...process.env, DENO_SERVE_ADDRESS: 'tcp:127.0.0.1:8788', APP_ENV: 'development', DATABASE_URL: '', SUPABASE_DB_URL: DB,
  SUPABASE_URL: 'http://localhost:9911', SUPABASE_SECRET_KEYS: JSON.stringify({ default: KEY }), APP_URL: 'http://localhost:5180', ALLOWED_ORIGINS: 'http://localhost:5180', CRON_SECRET: 'c'.repeat(40) } });
deno.stdout.on('data', (d: Buffer) => { for (const l of d.toString().split('\n')) if (l.startsWith('MAIL ')) mails.push(JSON.parse(l.slice(5))); else if (l.trim()) console.log('[api]', l); });
deno.stderr.on('data', (d: Buffer) => { const s = d.toString(); if (!/Download|Listening|Warning|Initialize/.test(s)) console.log('[api!]', s.trim()); });
const sql = postgres(DB, { onnotice: () => {} });
const until = async (f: () => any, ms = 60000) => { const t = Date.now(); for (;;) { try { const x = await f(); if (x) return x; } catch { /* 再试 */ } if (Date.now() - t > ms) throw new Error('timeout'); await new Promise(r => setTimeout(r, 150)); } };
await until(async () => (await fetch('http://localhost:8788/api/health')).ok);

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox', '--no-proxy-server'] });
const errors: string[] = [], results: string[] = [];
let photo = `${OUT}/p.jpg`;
const mk = async (name: string, mobile: boolean, lang = 'zh') => {
  const c = await browser.newContext(mobile ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: 'zh-TW' } : { viewport: { width: 1366, height: 850 }, locale: 'zh-TW' });
  await c.addInitScript(l => { if (!localStorage.getItem('rm-lang')) localStorage.setItem('rm-lang', l); }, lang);
  const p = await c.newPage(); p.setDefaultTimeout(9000); p.on('pageerror', e => errors.push(`${name}: ${e.message}`));
  p.on('console', m => { if (m.type() === 'error' && !/status of 4\d\d/.test(m.text())) errors.push(`${name}: ${m.text()}`); });
  return p;
};
const shot = async (p: Page, n: string) => { await p.waitForTimeout(350); await p.screenshot({ path: `${OUT}/${n}.png`, fullPage: true });
  const cut = await p.evaluate(() => [...document.querySelectorAll('.kpi div')].filter(e => e.scrollWidth > e.clientWidth + 1).length); if (cut) errors.push(`${n}: 数字超出框`);
  const o = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth); if (o > 1) errors.push(`${n}: 页面横向超出 ${o}px`); };
const btn = (p: Page, n: string | RegExp) => p.getByRole('button', { name: n, exact: typeof n === 'string' });
const dlg = (p: Page) => p.locator('dialog');
const nav = async (p: Page, h: string) => { await p.goto('http://localhost:5180/#/' + h); };
const ok = (s: string) => { results.push(s); console.log('✓', s); };
const link = async (to: string, n = 1) => until(() => { const m = mails.filter(x => x.to === to); return m.length >= n && /http\S+/.exec(m.at(-1).text)![0]; });
const upload = async (p: Page, scope: any = p) => { await scope.locator('input[type=file]').setInputFiles(photo); await scope.locator('.photos img').last().waitFor(); };

try {
  { const p = await mk('gen', false); await p.setContent('<div style="width:900px;height:700px;background:linear-gradient(135deg,#789,#cba);font:60px sans-serif;padding:80px">TEST PHOTO</div>'); await p.screenshot({ path: photo, type: 'jpeg' }); await p.context().close(); }
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=15:duration=2', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-movflags', '+faststart', `${OUT}/v.mp4`]);
  const addVideo = async (p: Page, scope: any = p) => { await scope.locator('input[type=file]').setInputFiles(`${OUT}/v.mp4`); await scope.locator('.photos .vid').last().waitFor(); };
  const playVideo = async (p: Page, n: string) => { await p.locator('.photos .vid').first().click(); const v = p.locator('dialog video, .modal video, video').first(); await v.waitFor(); await p.waitForFunction(() => { const x = document.querySelector('video'); return !!x && x.readyState >= 2 && x.videoWidth === 640; }); await shot(p, n); };
  const A = await mk('admin', false), O = await mk('owner', true), O2 = await mk('owner2', false), T = await mk('tech', true, 'ms');
  const PW = 'Kuat-sekali-2027';
  const [{ l }] = await sql`select rooma.bootstrap_admin('admin@example.test', 'http://localhost:5180') l`;
  await A.goto(l); await A.getByLabel('密码').fill(PW); await A.getByLabel('姓名').fill('管理员测试'); await A.getByLabel('电话号码').fill('0123456789'); await btn(A, '保存').click(); await A.getByText('你好，').waitFor(); await shot(A, 'admin-home-empty');

  const signup = async (p: Page, mail: string, name: string, plan: string, ref = '') => {
    if (process.env.PRICE_SQL && !(await sql`select 1 from rooma.price_items where code = 'P01'`).length) { await sql.unsafe(readFileSync(process.env.PRICE_SQL, 'utf8')); await nav(A, 'prices'); await A.reload(); await A.getByText(/^24\d 项$/).waitFor(); await A.getByLabel('搜索编号或名称').fill('马桶'); await shot(A, 'admin-prices-search'); await A.getByLabel('搜索编号或名称').fill(''); await A.getByLabel('分类').selectOption('A'); await A.getByText('20 项', { exact: true }).waitFor(); }
  await nav(A, 'users'); await A.reload(); await btn(A, '建立注册链接').click(); await btn(A, '建立一次性链接').click(); const l = await dlg(A).locator('textarea').inputValue(); if (name === '屋主甲') await shot(A, 'admin-invite');
    await p.goto(l); await p.getByLabel('电话号码').fill(mail); await p.getByLabel('密码').fill(PW); await p.getByLabel('姓名').fill(name); await p.getByText(plan, { exact: true }).click(); if (ref) await p.getByLabel('介绍码').fill(ref);
    if (name === '屋主甲') await shot(p, 'owner-signup'); await btn(p, '保存').click(); await p.getByText('你好，').waitFor(); await nav(p, 'account');
    await p.locator('main').getByRole('button', { name: '登出', exact: true }).click(); await p.getByRole('link', { name: '忘记密码' }).waitFor(); if (name === '屋主甲') await shot(p, 'login'); await p.getByLabel('电话号码').fill('+6' + mail); await p.getByLabel('密码').fill(PW); await btn(p, '登入').click(); await p.getByText('你好，').waitFor();
  };
  await signup(O, '0177778888', '屋主甲', '12 个月'); ok('1 管理员建立一次性链接，屋主自己填电话、密码、配套后登入（手机尺寸）');

  { const F = await mk('forgot', true); await F.goto('http://localhost:5180/#/forgot'); await F.getByText('一次性链接给你').waitFor(); if (await F.locator('input').count()) throw new Error('忘记密码不应要 Email'); await shot(F, 'forgot'); await F.context().close(); }
  // 设定价目、收款资料
  await nav(A, 'prices'); await btn(A, '新增项目').click(); await dlg(A).getByLabel('编号').fill('TAP-01'); await dlg(A).getByLabel('中文').fill('换水龙头'); await dlg(A).getByLabel('Bahasa Melayu').fill('Tukar paip'); await dlg(A).getByLabel('English').fill('Replace tap'); await dlg(A).getByLabel('工钱 RM').fill('80'); await btn(A, '保存').click(); await A.getByText('TAP-01').first().waitFor();
  await A.getByLabel('收款银行资料').fill('测试银行 · 测试户口'); await A.locator('.card', { hasText: '规则和收款资料' }).getByLabel('修改原因').fill('设定'); await btn(A, '保存设定').click(); await A.getByText('已保存').waitFor(); await shot(A, 'admin-prices');

  // 两间单位
  const unit = async (p: Page, name: string, plan: string, start: string, access: string, map = '') => { await nav(p, 'units/new'); await p.getByLabel('单位名称').fill(name); await p.getByLabel('完整地址').fill(`${name}, Jalan Skudai, 80200 Johor Bahru`); await p.getByLabel('所属地区').selectOption({ label: '市中心：JB City, R&F, Danga Bay' }); await p.getByText('师傅每星期三到这一区').waitFor(); await p.getByLabel('花园或公寓').fill('Danga Bay'); if (map) await p.getByLabel('地图位置').fill(map); await p.getByLabel('联络人姓名').fill('租客小明'); await p.getByLabel('联络人电话').fill('0112223333'); await p.getByLabel('门锁／进门资料').fill(access); await p.getByText(plan, { exact: true }).click(); if (start) await p.getByLabel('服务开始日期').fill(start); if (name === 'A-01') await shot(p, 'owner-new-unit'); await btn(p, '新增单位并开配套账单').click(); await p.getByRole('heading', { name }).waitFor(); };
  await unit(O, 'A-01', '12 个月', '', '门锁 7788#', '1.4655, 103.7078'); await unit(O, 'B-02', '体验 3 个月', '2027-08-15', '管理处拿钥匙', '1.4900, 103.7400');
  await O.getByText('14/11/2027').waitFor(); if (await O.getByText('7788').count()) throw new Error('门锁外泄'); await shot(O, 'owner-units'); ok('2 两间单位，开始日和到期日各自独立');

  // 报修
  const report = async (p: Page, u: string, where: string) => { await nav(p, 'tickets/new'); await p.locator('form select').first().selectOption({ label: u }); await p.getByLabel('哪个地方').fill(where); await p.getByLabel('问题', { exact: true }).fill('漏水，关不紧'); await upload(p); if (where === '厨房水龙头') await addVideo(p); await p.getByText('每次维修要收上门服务费 RM80.00').waitFor(); await p.getByText('市中心路线每星期三上门').waitFor(); await p.getByText('最多等 10 分钟').waitFor(); if (where === '厨房水龙头') { const lk = decodeURIComponent((await p.getByRole('link', { name: '帮我联络' }).getAttribute('href'))!); if (!lk.includes('wa.me/60167144316') || !lk.includes('开锁')) throw new Error(lk); await shot(p, 'owner-report'); } await btn(p, '提交报修').click(); await p.getByRole('heading', { name: new RegExp(where) }).waitFor(); return p.url().split('/').at(-1)!; };
  const t1 = await report(O, 'A-01', '厨房水龙头'); await shot(O, 'owner-ticket');
  await signup(O2, '0177779999', '屋主乙', '6 个月'); await nav(O2, 'tickets/' + t1); await O2.getByText('找不到资料').waitFor(); await nav(O2, 'tickets'); await O2.getByText('没有符合的工单').waitFor(); await nav(O2, 'users'); await O2.getByText('你好，').waitFor(); ok('3 屋主提交维修和照片；另一屋主打开网址也看不到');

  // 师傅
  await nav(A, 'users'); await A.reload(); await btn(A, '建立注册链接').click(); await dlg(A).getByLabel('角色').selectOption('technician'); await dlg(A).getByLabel('姓名').fill('Ahmad'); await btn(A, '建立一次性链接').click(); const inv = await dlg(A).locator('textarea').inputValue();
  await T.goto(inv); await T.getByLabel('Nombor telefon').fill('0190001111'); await T.getByLabel('Kata laluan').fill(PW); await btn(T, 'Simpan').click(); await T.getByText('Hai, ').waitFor();
  const t2 = await report(O, 'B-02', '房间门');
  for (const t of [t1, t2]) { await nav(A, 'tickets/' + t); await btn(A, '接受，待安排').click(); await A.locator('.head .chip', { hasText: '待安排' }).waitFor(); }
  await A.getByText('预计上门：').waitFor(); await nav(O, 'tickets/' + t1); await O.reload(); await O.getByText('星期三').first().waitFor(); await shot(O, 'owner-planned'); await nav(A, 'tickets/' + t2); await shot(A, 'admin-ticket');
  await nav(A, 'dispatch'); await A.getByLabel('日期').fill(new Date(Date.now() + 288e5).toISOString().slice(0, 10)); await A.getByLabel('师傅', { exact: true }).selectOption({ label: 'Ahmad' });
  for (const u of ['B-02', 'A-01']) await A.locator('.stop', { hasText: u }).getByRole('button', { name: '加入', exact: true }).click();
  await A.locator('.stop', { hasText: 'A-01' }).getByLabel('要师傅准备什么').fill('水龙头 1 个、扳手'); await btn(A, '建议次序').click(); await A.getByText('按直线距离排序').waitFor(); await btn(A, '保存行程').click(); await A.getByText('最后调整').waitFor(); await shot(A, 'admin-dispatch');
  await A.getByRole('link', { name: '开 WhatsApp 通知师傅' }).waitFor(); { const u = decodeURIComponent((await A.getByRole('link', { name: '开 WhatsApp 通知师傅' }).getAttribute('href'))!); if (!u.includes('水龙头 1 个') || u.includes('7788')) throw new Error('WhatsApp 内容不对'); }
  await nav(T, 'day'); await T.getByText('Jalan Skudai').first().waitFor(); await shot(T, 'tech-day');
  await nav(T, 'tickets/' + t1); await btn(T, 'Papar maklumat masuk').click(); await T.getByText('门锁 7788#').waitFor(); await shot(T, 'tech-ticket'); ok('4 派工后师傅看到正确地址和进门资料');

  // 施工、材料同意
  const fill = async (price: string) => { await btn(T, 'Isi item').click(); if (!await dlg(T).getByLabel('Nama bahan').count()) { await btn(T, 'Tambah upah').click(); await dlg(T).getByLabel('Cari kod atau nama').fill('TAP'); if (process.env.PRICE_SQL) await shot(T, 'tech-pick'); await dlg(T).locator('.pickrow').first().click(); await btn(T, 'Tambah bahan').click(); await dlg(T).getByLabel('Nama bahan').fill('Paip'); } await dlg(T).getByLabel('Harga seunit').fill(price); if (price === '150.01') await shot(T, 'tech-items'); await btn(T, 'Simpan item').click(); await dlg(T).waitFor({ state: 'detached' }); };
  await btn(T, 'Tiba').click(); await T.getByText('tunggu lagi').waitFor(); if (await btn(T, 'Mula kerja').count() !== 1) throw new Error('到场后要可以开始'); await shot(T, 'tech-wait'); await btn(T, 'Mula kerja').click(); await btn(T, 'Isi item').waitFor(); await fill('150.01'); await T.getByText('Perlu persetujuan sebelum hantar').waitFor();
  const submit = async () => { await btn(T, 'Hantar kerja siap').click(); await upload(T, dlg(T)); await addVideo(T, dlg(T)); await dlg(T).getByLabel('Apa yang dibuat').fill('Siap ditukar'); await btn(T, 'Hantar untuk semakan').click(); };
  await submit(); await dlg(T).getByText('Perlu persetujuan pemilik').waitFor(); await btn(T, 'Tutup').click();
  await nav(O, ''); await O.getByText('维修费用等你同意').waitFor(); await shot(O, 'owner-home'); await nav(O, 'tickets/' + t1); await btn(O, '同意').click(); await btn(O, /^同意 RM150\.01/).click(); await O.getByText('屋主已同意').waitFor(); await shot(O, 'owner-agreed'); ok('7 材料 RM150.01：屋主同意前师傅不能提交，同意后记录时间和金额');
  await T.reload(); await btn(T, 'Hantar kerja siap').waitFor(); await submit(); await T.locator('.head .chip', { hasText: 'Menunggu semakan' }).waitFor(); if (await btn(T, 'Papar maklumat masuk').count()) throw new Error('完工后仍可看门锁');
  await nav(A, 'tickets/' + t1); await btn(A, '核对通过').click(); await dlg(A).locator('img').nth(1).waitFor(); if (await dlg(A).locator('.vid').count() !== 2) throw new Error('核对时要看到前后视频'); await shot(A, 'admin-verify'); await btn(A, '确认').click(); await btn(A, '开维修账单').click(); await btn(A, '开账单 RM310.01').click(); await A.locator('a', { hasText: 'INV-' }).first().click(); await A.getByRole('heading', { name: /维修 · A-01/ }).waitFor(); const bill = A.url().split('/').at(-1)!; await shot(A, 'admin-bill'); ok('5 师傅上传完工照片，管理员对比后开账单');
  const paySlip = async (id: string) => { await nav(O, 'bills/' + id); await O.getByText('测试银行').waitFor(); await upload(O); if (id === bill) await shot(O, 'owner-pay'); await btn(O, '提交收据').click(); await O.getByText('等管理员核对。').first().waitFor(); };
  const confirm = async (id: string, amt: string) => { await nav(A, 'bills/' + id); await A.reload(); await A.getByLabel('实际到款').fill(amt); await btn(A, '确认到款').click(); await A.locator('.head .chip', { hasText: '已付款' }).waitFor(); };
  await paySlip(bill); await nav(A, 'bills/' + bill); await A.reload(); await A.getByLabel('实际到款').fill('310'); await btn(A, '确认到款').click(); await A.getByText('到款金额和账单总额不同').waitFor(); await confirm(bill, '310.01'); await O.reload(); await O.locator('.head .chip', { hasText: '已付款' }).waitFor(); await shot(O, 'owner-paid'); ok('6 屋主上传收据，管理员核对后成为已付款；金额不同会挡住');

  // 空跑
  await nav(T, 'tickets/' + t2); await btn(T, 'Tiba').click(); await btn(T, 'Tidak dapat masuk').click(); await upload(T, dlg(T)); await dlg(T).locator('input[type=checkbox]').check(); await dlg(T).getByLabel('Apa yang berlaku').fill('Tiada orang'); await btn(T, 'Hantar untuk semakan').click(); await dlg(T).getByText(/Tunggu \d+ minit lagi/).waitFor(); await btn(T, 'Tutup').click(); await sql`update rooma.tickets set arrived_at = now() - interval '11 minutes' where id = ${t2}`; await T.reload(); await T.getByText('Sudah 10 minit').waitFor(); await btn(T, 'Tidak dapat masuk').click(); await upload(T, dlg(T)); await dlg(T).locator('input[type=checkbox]').check(); await shot(T, 'tech-noaccess'); await dlg(T).getByLabel('Apa yang berlaku').fill('Tiada orang'); await btn(T, 'Hantar untuk semakan').click(); await dlg(T).waitFor({ state: 'detached' });
  await nav(A, 'tickets/' + t2); await btn(A, '确认空单').click(); await shot(A, 'admin-noaccess'); await btn(A, '确认').click(); await A.getByText('预计上门：').waitFor(); await A.locator('a', { hasText: 'INV-' }).waitFor(); await A.getByText('RM30.00').first().waitFor();
  // 免费再上门：一次后用完；用「明天」的派工，师傅提前看到
  const day = (n: number) => new Date(Date.now() + 288e5 + n * 864e5).toISOString().slice(0, 10);
  const assign = async (n: number, text: string, prep: string) => { await nav(A, 'dispatch'); await A.reload(); await A.getByLabel('日期').fill(day(n)); await A.getByLabel('师傅', { exact: true }).selectOption({ label: 'Ahmad' }); const s = A.locator('.stop', { hasText: text }); await s.getByRole('button', { name: '加入', exact: true }).click(); await s.getByLabel('要师傅准备什么').last().fill(prep); await btn(A, '保存行程').click(); await A.getByText('最后调整').waitFor(); };
  await nav(T, ''); 
  for (let n = 1; n <= 1; n++) { await nav(O, 'tickets/' + t1); await O.reload(); await O.getByRole('link', { name: '同一地方又坏，免费再上门' }).click(); await O.getByLabel('问题', { exact: true }).fill('又漏'); await upload(O); await btn(O, '提交报修').click(); await O.locator('.head .chip', { hasText: '新报修' }).waitFor(); const id = O.url().split('/').at(-1)!;
    await nav(A, 'tickets/' + id); await btn(A, '接受，待安排').click(); await A.locator('.head .chip', { hasText: '待安排' }).waitFor(); await assign(1, '又漏', '密封胶带'); await nav(T, ''); await T.reload(); const tm = T.locator('.card', { hasText: 'Esok' }).or(T.locator('.card', { hasText: 'Kerja esok' })).first(); await tm.getByText('又漏').waitFor(); await tm.getByText('密封胶带').waitFor(); await tm.locator('img').first().waitFor(); if (n === 1) await shot(T, 'tech-home-tomorrow');
    await nav(A, 'tickets/' + id); await sql`update rooma.tickets set scheduled_date = rooma.today() where id = ${id}`; await nav(T, 'tickets/' + id); await btn(T, 'Tiba').click(); await btn(T, 'Mula kerja').click(); await btn(T, 'Hantar kerja siap').waitFor(); await submit(); await T.locator('.head .chip', { hasText: 'Menunggu semakan' }).waitFor(); await A.reload(); await btn(A, '核对通过').click(); await btn(A, '确认').click(); await A.locator('.head .chip', { hasText: '已完成' }).waitFor(); await nav(T, ''); }
  await nav(O, 'tickets/' + t1); await O.reload(); await O.getByText('免费次数已用完').waitFor(); if (await O.getByRole('link', { name: '同一地方又坏，免费再上门' }).count()) throw new Error('上限后仍可免费'); await shot(O, 'owner-warranty');
  // 逾期费：把账单日期拨前，让每日工作重跑
  const [nb] = await sql`update rooma.bills set issue_date = issue_date - 20, due_date = issue_date - 10 where kind = 'no_access' returning id`; await sql`delete from rooma.job_runs`;
  const cron = async () => (await fetch('http://localhost:8788/api/cron', { method: 'POST', headers: { 'x-cron-secret': 'c'.repeat(40) } })).json() as any; const c1 = await cron(); if (!c1.backup) throw new Error('自动备份失败');
  ok('8 到场等 10 分钟、空单费 RM30、15 天内免费再上门一次后提示用完（逾期费在 npm test 内测）');
  await nav(O, 'bills/' + nb.id); await O.getByRole('heading', { name: /空单费/ }).waitFor(); await shot(O, 'owner-callout');

  const assign2 = async () => { await A.setViewportSize({ width: 1366, height: 850 }); await nav(A, 'dispatch'); await A.reload(); await A.locator('.stop').first().waitFor(); const [t] = await sql`select id from rooma.users where role = 'technician'`; const [d] = await sql`select rooma.today() + 1 d`; await sql`update rooma.tickets set status = 'scheduled', technician_id = ${t.id}, scheduled_date = ${d.d}, prep_note = '带门锁和螺丝刀' where id = ${t2}`; };
  // 财务、报告、备份、纪录
  await nav(T, 'income'); await T.reload(); await T.getByText('TAP-01 换水龙头').waitFor(); await T.getByText('RM160.00 × 60%').waitFor(); await T.getByText('RM246.01').first().waitFor(); await shot(T, 'tech-income');
  await nav(A, 'wages'); await A.getByText('公司 RM64.00').waitFor(); await A.getByText('屋主已付，等公司付').first().waitFor(); await shot(A, 'admin-wages'); ok('工钱明细：每一笔的单位、做什么、师傅和公司各得多少');
  await nav(O, 'tickets/' + t1); await O.reload(); await O.locator('.photos .vid').first().waitFor(); await playVideo(O, 'owner-video'); await O.keyboard.press('Escape'); if (await O.locator('video').count()) await btn(O, '关闭').click(); ok('屋主和师傅上传视频，手机上可以播放；非会员账单有上门服务费 RM80');
  await nav(A, 'finance'); await A.reload(); await A.getByText('Ahmad · ').getByText('RM246.01').waitFor(); await A.getByText('RM160.00 × 60%').waitFor(); await shot(A, 'admin-finance'); await btn(A, '记为已付').click(); await btn(dlg(A) as any, '记为已付').click(); await A.getByText('-RM96.00').first().waitFor(); await A.getByText('-RM150.01').first().waitFor(); await T.reload(); await T.getByText('Sudah dibayar').first().waitFor();
  await nav(A, 'zones'); await btn(A, '修改').first().click(); await dlg(A).getByLabel('每天最多几单').fill('12'); await btn(A, '保存').click(); await A.getByText('每天最多 12 单').waitFor(); await shot(A, 'admin-zones'); { const nx = await A.locator('.card', { hasText: '市中心' }).textContent(); const [, dd, mm, yy] = /下一次有空位 (\d\d)\/(\d\d)\/(\d{4})/.exec(nx!)!; const day9 = `${yy}-${mm}-${dd}`; await sql`update rooma.tickets set status = 'to_schedule', technician_id = null, scheduled_date = null, target_date = ${day9}, service = 'normal' where id = ${t2}`; await nav(A, 'dispatch'); await A.reload(); await A.getByLabel('日期').fill(day9); await btn(A, '系统自动安排这一天').click(); await A.getByText('已派 1 单并排好路线。').waitFor(); await A.locator('.stop .n').first().waitFor(); await shot(A, 'admin-auto'); ok('系统自动派工：派给师傅并排好路线'); }
  await nav(A, 'users'); await A.locator('.card', { hasText: 'Ahmad' }).getByRole('button', { name: '改比例' }).click(); await dlg(A).getByLabel('师傅得 %').fill('70'); await dlg(A).getByLabel('原因').fill('合伙人'); await btn(A, '保存').click(); await A.getByText('师傅 70% · 公司 30%').waitFor(); ok('师傅分账 6／4、材料归还、一次付清；师傅看到自己的收入；地区和比例可以改');
  await nav(A, 'report'); await A.getByLabel('屋主', { exact: true }).selectOption({ label: '屋主甲' }); await A.getByText('Repairs total').waitFor(); await shot(A, 'admin-report'); await nav(O, 'report'); await O.getByText('Repairs total').waitFor(); await shot(O, 'owner-report-month');
  const pdf = async (p: Page, n: string) => { const [d] = await Promise.all([p.waitForEvent('download', { timeout: 30000 }), btn(p, '下载 PDF').click()]); await d.saveAs(`${OUT}/${n}.pdf`); if (readFileSync(`${OUT}/${n}.pdf`).subarray(0, 5).toString() !== '%PDF-') throw new Error(n); };
  await pdf(O, 'statement'); await nav(O, 'bills/' + bill); await O.getByRole('link', { name: '正式账单 PDF' }).click(); await O.getByText('INVOICE', { exact: true }).waitFor(); await O.getByText('Replace tap').waitFor(); await shot(O, 'doc-invoice-phone'); await pdf(O, 'invoice'); await nav(O, 'bills/' + bill); await O.getByRole('link', { name: /正式收据 PDF/ }).click(); await O.getByText('OFFICIAL RECEIPT').waitFor(); await pdf(O, 'receipt'); await nav(O, 'doc/' + nb.id); await O.getByText('TOTAL DUE').waitFor(); await pdf(O, 'invoice-unpaid'); await nav(O2, 'doc/' + bill); await O2.getByText('找不到资料').waitFor();
  { await nav(O, 'units'); const m1 = await O.locator('.card', { hasText: 'A-01' }).locator('.insts a.chip').first().getAttribute('href'); await paySlip(m1!.split('/').at(-1)!); await confirm(m1!.split('/').at(-1)!, '1200'); await nav(O, 'units'); await O.reload(); await O.locator('.card', { hasText: 'A-01' }).locator('.insts a.chip.green').waitFor(); await shot(O, 'owner-units-paid'); }
  ok('英文正式账单、收据、月报：手机下载 PDF 成功；其他屋主打不开；会员费一次付清后生效');
  await nav(A, 'bank'); await btn(A, '设定期初余额').click(); await dlg(A).getByLabel('余额 RM').fill('1000'); await dlg(A).getByLabel('说明').fill('期初'); await btn(A, '保存').click(); await A.getByText('还没有输入。').waitFor(); await btn(A, '输入银行实际余额').click(); await dlg(A).getByLabel('月底实际余额 RM').fill('800'); await btn(A, '保存').click(); await A.getByText('相差').waitFor(); await A.locator('tbody input[type=checkbox]').first().click(); await A.locator('tbody input:checked').first().waitFor(); await shot(A, 'admin-bank');
  { const k = await A.locator('.kpi div').allTextContents(), v = k.map(x => Math.round(Number(x.replace(/[^\d.-]/g, '')) * 100)); if (v[0] + v[1] - v[2] !== v[3] || v[0] !== 100000) throw new Error('对账数字 ' + k.join()); } ok('对账：期初＋进账－出账＝应有余额，和银行比较出差额');
  await sql`update rooma.bills set issue_date = rooma.today() - 9, due_date = rooma.today() - 2 where status = 'awaiting_payment' and kind = 'no_access'`; await nav(A, 'reminders'); const wl = A.getByRole('link', { name: '开 WhatsApp' }).first(); const wh = decodeURIComponent((await wl.getAttribute('href'))!); if (!wh.startsWith('https://wa.me/60177778888?text=')) throw new Error(wh); await A.context().route('https://wa.me/**', x => x.fulfill({ body: 'ok' })); const [pop] = await Promise.all([A.context().waitForEvent('page'), wl.click()]); await pop.close(); await A.getByText('上次打开').first().waitFor(); await shot(A, 'admin-reminders'); ok('到期提醒：一键打开 WhatsApp，写好讯息');
  await nav(A, 'news'); await btn(A, '发公告').click(); await dlg(A).getByLabel('标题', { exact: true }).fill('新年休息通知'); await dlg(A).getByLabel('内容', { exact: true }).fill('1 月 1 日休息一天。'); await upload(A, dlg(A)); await btn(A, '保存').click(); await A.getByText('0／2 位屋主已读').waitFor(); await nav(O, ''); await O.reload(); await O.getByText('新年休息通知').waitFor(); await O.locator('.photos img').first().waitFor(); await shot(O, 'owner-news'); await btn(O, '知道了').click(); await O.getByText('新年休息通知').waitFor({ state: 'detached' }); await A.reload(); await A.getByText('1／2 位屋主已读').waitFor(); await shot(A, 'admin-news'); ok('公告：屋主首页看到，按知道了就收起');
  // 退房检查：屋主预约 → 派工 → 师傅检查 → 管理员定价 → 屋主同意 → 自动开维修单
  await nav(O, ''); await O.getByRole('link', { name: '退房检查', exact: true }).click(); await O.getByText('RM35.00 一次').waitFor(); await O.locator('form select').first().selectOption({ label: 'B-02' }); await O.getByText('会排在租客搬走之后').waitFor(); await shot(O, 'inspect-book'); await O.getByText('= RM115.00').waitFor(); await btn(O, '预约检查 RM115.00').click(); await O.getByRole('heading', { name: 'B-02 · 退房检查' }).waitFor(); const ti = O.url().split('/').pop()!;
  await nav(A, 'tickets/' + ti); await btn(A, '接受，待安排').click(); await A.locator('.head .chip', { hasText: '待安排' }).waitFor(); await nav(A, 'dispatch'); await A.reload(); await A.getByLabel('日期').fill(new Date(Date.now() + 288e5).toISOString().slice(0, 10)); await A.getByLabel('师傅', { exact: true }).selectOption({ label: 'Ahmad' }); await A.locator('.stop', { hasText: '退房检查' }).getByRole('button', { name: '加入', exact: true }).click(); await btn(A, '保存行程').click(); await A.getByText('最后调整').waitFor();
  await sql`update rooma.users set lang = 'zh' where role = 'technician'`; await T.evaluate(() => localStorage.setItem('rm-lang', 'zh')); await nav(T, 'tickets/' + ti); await T.reload(); await btn(T, '到场').click(); await btn(T, '开始处理').click(); await T.getByText('0／17').waitFor();
  const chk = (n: string) => T.locator('.chk', { hasText: n }); for (const n of ['灯和风扇', '冷气', '发霉发黑', '天花板', '地板和瓷砖', '门、锁和钥匙', '窗和窗帘', '水龙头和花洒', '马桶', '排水', '厨房和橱柜', '家私', '电器', '清洁和垃圾']) await chk(n).getByRole('button', { name: '正常' }).click(); await chk('热水器').getByRole('button', { name: '没有这项' }).click();
  await chk('插座和开关').getByRole('button', { name: '有问题' }).click(); await dlg(T).getByLabel('哪个地方').fill('客厅'); await dlg(T).getByLabel('什么问题').fill('插座松脱，有烧黑'); await upload(T, dlg(T)); await btn(T, '从价目表选').click(); await dlg(T).locator('.pickrow').first().click(); await dlg(T).getByLabel('要用的材料').fill('插座'); await dlg(T).getByLabel('材料大约多少钱').fill('15'); await shot(T, 'inspect-fault'); await btn(T, '保存这个问题').click(); await T.getByText('16／17').waitFor();
  await chk('墙面油漆').getByRole('button', { name: '有问题' }).click(); await dlg(T).getByLabel('哪个地方').fill('主人房'); await dlg(T).getByLabel('什么问题').fill('墙面发黑，要重新油漆'); await upload(T, dlg(T)); await btn(T, '保存这个问题').click(); await T.getByText('17／17').waitFor(); await T.reload(); await T.getByText('17／17').waitFor(); await shot(T, 'inspect-check'); await btn(T, '提交检查报告').click(); await upload(T, dlg(T)); await btn(T, '提交给管理员核对').click(); await T.locator('.head .chip', { hasText: '待管理员核对' }).waitFor();
  await nav(O, 'tickets/' + ti); await O.reload(); await O.getByText('B-02').first().waitFor(); if (await O.getByText('墙面发黑').count()) throw new Error('核对前屋主不应看到报告');
  await nav(A, 'tickets/' + ti); await A.reload(); await A.getByText('还没定价').waitFor(); await A.locator('.fault', { hasText: '墙面发黑' }).getByRole('button', { name: '改价钱或内容' }).click(); await dlg(A).getByLabel('或者自己定工钱').fill('150'); await btn(A, '保存这个问题').click(); await A.getByText('RM150.00').first().waitFor(); await shot(A, 'inspect-admin'); await btn(A, '核对通过，给屋主看报告').click(); await btn(A, '确认').click(); await A.getByText('等屋主看报告和同意').waitFor();
  { const w = decodeURIComponent((await A.getByRole('link', { name: '开 WhatsApp 给屋主' }).getAttribute('href'))!); if (!w.includes('2 个问题') || !/RM\d/.test(w)) throw new Error(w); }
  await nav(O, ''); await O.reload(); await O.getByText('退房检查报告等你看').waitFor(); await nav(O, 'tickets/' + ti); await O.getByText('发现 2 个问题').waitFor(); await O.locator('.fault img').nth(1).waitFor(); await O.getByText('上门服务费（会员免收）').waitFor(); await shot(O, 'inspect-report'); await O.getByRole('button', { name: /^同意维修 RM/ }).click(); await O.getByText('已同意，维修进行中').waitFor(); await O.getByText('已同意，维修进行中').getByRole('link').click(); await O.getByRole('heading', { name: 'B-02 · 退房后维修' }).waitFor(); await O.getByText('来自退房检查').waitFor(); await shot(O, 'inspect-repair');
  { const tr = O.url().split('/').pop()!; await sql`update rooma.tickets set status = 'completed', completed_at = now() where id = ${tr}`; await nav(O, 'tickets/' + ti); await O.reload(); await O.getByText('可以直接进新租客').waitFor(); await shot(O, 'inspect-ready'); await sql`update rooma.tickets set status = 'to_schedule', completed_at = null where id = ${tr}`; }
  await sql`update rooma.users set lang = 'ms' where role = 'technician'`; ok('退房检查：预约、检查表、定价、屋主同意、自动开维修单、可以进新租客');
  await nav(A, 'backups'); await btn(A, '备份照片').click(); await A.getByText('剩 0 张').waitFor(); await btn(A, '校验照片').click(); await A.getByText(/损坏 0/).waitFor(); await btn(A, '立即备份').click(); await A.getByText('备份完成并已校验').waitFor(); await shot(A, 'admin-backups');
  await nav(A, 'audit'); await A.getByText('建立备份').first().waitFor(); await A.locator('details').nth(3).click(); await shot(A, 'admin-audit');
  await nav(A, 'backups'); await A.locator('.stop', { hasText: '手动' }).first().getByRole('button', { name: '还原', exact: true }).click(); await dlg(A).getByLabel('你的密码').fill(PW); await dlg(A).getByLabel('原因').fill('演习'); A.once('dialog', d => d.accept()); await btn(A, '还原到这个时间').click(); await A.getByRole('heading', { name: '登入' }).waitFor(); await A.getByLabel('电话号码').fill('0123456789'); await A.getByLabel('密码').fill(PW); await btn(A, '登入').click(); await A.getByRole('heading', { name: '备份还原' }).waitFor(); await nav(A, ''); await A.getByText('你好，').waitFor(); await shot(A, 'admin-home'); ok('9 报告、收支、余额、备份、还原、操作纪录');

  { const run = async () => (await promisify(execFile)('node', ['scripts/download-backup.mjs', 'http://localhost:8788/api', OUT + '/download'], { env: { ...process.env, ROOMA_PHONE: '0123456789', ROOMA_PASSWORD: PW }, encoding: 'utf8' })).stdout;
    const a = await run(), b = await run(); if (!/失败 0/.test(a) || !/新下载 0/.test(b)) throw new Error(a + b); ok('备份和照片下载到电脑，逐个校验'); }
  // 手机版管理员 + 深色 + 三语
  await A.setViewportSize({ width: 390, height: 844 }); for (const h of ['', 'tickets', 'dispatch', 'bills', 'units', 'users', 'zones', 'wages', 'finance', 'reminders', 'news', 'bank', 'report', 'prices', 'rewards', 'backups', 'audit', 'account', 'tickets/' + t1]) { await nav(A, h); await A.locator('main h1').waitFor(); await shot(A, 'm-admin-' + (h.split('/').join('-').slice(0, 14) || 'home')); }
  await btn(A, '更多').click(); await A.locator('.drawer').getByRole('link', { name: '对账' }).waitFor(); await A.screenshot({ path: `${OUT}/m-drawer.png` }); await A.locator('.drawer').getByRole('link', { name: '对账' }).click(); await A.getByRole('heading', { name: '对账' }).waitFor(); if (await A.locator('.drawer').count()) throw new Error('选单没有收起');
  await A.setViewportSize({ width: 760, height: 900 }); for (const h of ['', 'dispatch', 'bank', 'report']) { await nav(A, h); await A.locator('main h1').waitFor(); await shot(A, 'mid-' + (h || 'home')); }
  await A.setViewportSize({ width: 1366, height: 850 }); await nav(A, 'account'); await btn(A, '改用暗色').click(); await btn(A, 'EN').click(); await A.getByRole('heading', { name: 'My account' }).waitFor(); await A.reload(); await A.getByRole('heading', { name: 'My account' }).waitFor(); await nav(A, 'tickets/' + t1); await A.locator('.photos img').first().waitFor(); await shot(A, 'dark-ticket');
  // 屋主、师傅的画面（手机和电脑），再从选单登出
  await assign2(); 
  for (const [p, n, more, out] of [[O, 'owner', '更多', '登出'], [T, 'tech', '更多', '登出']] as [Page, string, string, string][]) { await sql`update rooma.users set lang = 'zh' where role = 'technician'`; await p.evaluate(() => { localStorage.setItem('rm-lang', 'zh'); }); await nav(p, ''); await p.reload(); await p.getByRole('heading', { name: '登入' }).waitFor(); await p.getByLabel('电话号码').fill(n === 'tech' ? '0190001111' : '0177778888'); await p.getByLabel('密码').fill(PW); await btn(p, '登入').click();
    await p.getByText('你好，').waitFor(); await p.waitForTimeout(600); await p.screenshot({ path: `${OUT}/view-${n}-phone.png` });
    await btn(p, more).click(); await p.locator('.drawer').waitFor(); await p.waitForTimeout(300); await p.screenshot({ path: `${OUT}/view-${n}-more.png` }); await p.locator('.drawer').getByRole('button', { name: '关闭' }).click();
    await p.setViewportSize({ width: 1280, height: 800 }); await p.waitForTimeout(500); await p.screenshot({ path: `${OUT}/view-${n}-pc.png` }); await p.setViewportSize({ width: 390, height: 844 });
    await btn(p, more).click(); await p.locator('.drawer').getByRole('button', { name: out }).click(); await p.getByRole('heading', { name: '登入' }).waitFor(); }
  await btn(A, 'Log out').first().click(); await A.getByRole('heading', { name: 'Log in' }).waitFor(); ok('三种角色都可从选单登出');
  ok('10 屋主、师傅（手机尺寸）和管理员（桌面、手机尺寸）完整流程');
} catch (e: any) { errors.push('流程中断：' + e.message); for (const [i, c] of browser.contexts().entries()) for (const p of c.pages()) await p.screenshot({ path: `${OUT}/fail-${i}.png`, fullPage: true }).catch(() => {}); }
finally { await browser.close(); await sql.end(); try { process.kill(-deno.pid!); } catch { /* 已停 */ } storage.close(); web.close(); }
writeFileSync(`${OUT}/result.txt`, [...results, ...errors.map(e => '✗ ' + e)].join('\n'));
console.log('\n' + results.length + ' 通过；问题 ' + errors.length); errors.forEach(e => console.log('✗', e)); process.exit(errors.length ? 1 : 0);
