// 完整流程實測：真 Deno（Supabase Edge Function 用的執行環境）+ 真 PostgreSQL + 模擬 Supabase Storage + 真瀏覽器
import { execFile, spawn } from 'node:child_process';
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
  if (q.headers.apikey !== KEY || q.headers.authorization) { r.writeHead(403).end('{}'); return; }
  const k = q.url!.replace('/storage/v1/object/', '');
  if (q.method === 'POST') { const b: Buffer[] = []; for await (const c of q) b.push(c as Buffer); objects.set(k, { d: Buffer.concat(b), t: q.headers['content-type']! }); r.writeHead(200).end('{}'); }
  else if (q.method === 'GET') { const o = objects.get(k); o ? r.writeHead(200, { 'content-type': o.t }).end(o.d) : r.writeHead(400).end('{"statusCode":"404","error":"not_found"}'); }
  else { objects.delete(k); r.writeHead(200).end('{}'); }
}).listen(9911);
const web = createServer((q, r) => {
  const p = q.url!.split('?')[0]; if (p === '/config.js') { r.writeHead(200, { 'content-type': 'text/javascript' }).end("window.ROOMA_API='http://localhost:8788/api'"); return; }
  try { r.writeHead(200, { 'content-type': ({ '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' } as any)[extname(p)] ?? 'text/html' }).end(readFileSync(join('web/dist', p === '/' ? 'index.html' : p))); } catch { r.writeHead(404).end(); }
}).listen(5180);
const mails: any[] = [];
const deno = spawn('npx', ['deno', 'run', '-A', 'supabase/functions/api/index.js'], { detached: true, env: { ...process.env, DENO_SERVE_ADDRESS: 'tcp:127.0.0.1:8788', APP_ENV: 'development', EMAIL_MODE: 'capture', EMAIL_LOG: '1', DATABASE_URL: '', SUPABASE_DB_URL: DB,
  SUPABASE_URL: 'http://localhost:9911', SUPABASE_SECRET_KEYS: JSON.stringify({ default: KEY }), APP_URL: 'http://localhost:5180', ALLOWED_ORIGINS: 'http://localhost:5180', CRON_SECRET: 'c'.repeat(40) } });
deno.stdout.on('data', (d: Buffer) => { for (const l of d.toString().split('\n')) if (l.startsWith('MAIL ')) mails.push(JSON.parse(l.slice(5))); else if (l.trim()) console.log('[api]', l); });
deno.stderr.on('data', (d: Buffer) => { const s = d.toString(); if (!/Download|Listening|Warning|Initialize/.test(s)) console.log('[api!]', s.trim()); });
const sql = postgres(DB, { onnotice: () => {} });
const until = async (f: () => any, ms = 60000) => { const t = Date.now(); for (;;) { try { const x = await f(); if (x) return x; } catch { /* 再試 */ } if (Date.now() - t > ms) throw new Error('timeout'); await new Promise(r => setTimeout(r, 150)); } };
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
  const o = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth); if (o > 1) errors.push(`${n}: 頁面橫向超出 ${o}px`); };
const btn = (p: Page, n: string | RegExp) => p.getByRole('button', { name: n, exact: typeof n === 'string' });
const dlg = (p: Page) => p.locator('dialog');
const nav = async (p: Page, h: string) => { await p.goto('http://localhost:5180/#/' + h); };
const ok = (s: string) => { results.push(s); console.log('✓', s); };
const link = async (to: string, n = 1) => until(() => { const m = mails.filter(x => x.to === to); return m.length >= n && /http\S+/.exec(m.at(-1).text)![0]; });
const upload = async (p: Page, scope: any = p) => { await scope.locator('input[type=file]').setInputFiles(photo); await scope.locator('.photos img').last().waitFor(); };

try {
  { const p = await mk('gen', false); await p.setContent('<div style="width:900px;height:700px;background:linear-gradient(135deg,#789,#cba);font:60px sans-serif;padding:80px">TEST PHOTO</div>'); await p.screenshot({ path: photo, type: 'jpeg' }); await p.context().close(); }
  const A = await mk('admin', false), O = await mk('owner', true), O2 = await mk('owner2', false), T = await mk('tech', true, 'ms');
  const PW = 'Kuat-sekali-2027';
  const [{ l }] = await sql`select rooma.bootstrap_admin('admin@example.test', 'http://localhost:5180') l`;
  await A.goto(l); await A.getByLabel('密碼').fill(PW); await A.getByLabel('姓名').fill('管理員測試'); await A.getByLabel('電話').fill('0123456789'); await btn(A, '儲存').click(); await A.getByText('你好，').waitFor(); await shot(A, 'admin-home-empty');

  const signup = async (p: Page, mail: string, name: string, plan: string, ref = '') => {
    await nav(p, 'register'); await p.getByLabel('Email').fill(mail); await btn(p, '寄出連結').click(); await p.getByText('請檢查 Email').waitFor();
    await p.goto(await link(mail)); await p.getByLabel('密碼').fill(PW); await p.getByLabel('姓名').fill(name); await p.getByLabel('電話').fill('0177778888'); await p.getByText(plan, { exact: true }).click(); if (ref) await p.getByLabel('介紹碼').fill(ref);
    if (name === '屋主甲') await shot(p, 'owner-signup'); await btn(p, '儲存').click(); await p.getByText('等待審核').waitFor();
    await nav(A, 'users'); await A.reload(); await A.locator('.card', { hasText: mail }).getByRole('button', { name: '批准', exact: true }).click(); await A.getByText('已批准').waitFor();
    await btn(p, '登出').click(); await p.getByLabel('Email').fill(mail); await p.getByLabel('密碼').fill(PW); await btn(p, '登入').click(); await p.getByText('你好，').waitFor();
  };
  await signup(O, 'o1@example.test', '屋主甲', '一年'); ok('1 屋主驗證 Email、設密碼、選配套，批准後登入（手機尺寸）');

  // 設定價目、收款資料
  await nav(A, 'prices'); await btn(A, '新增項目').click(); await dlg(A).getByLabel('編號').fill('TAP-01'); await dlg(A).getByLabel('中文').fill('換水龍頭'); await dlg(A).getByLabel('Bahasa Melayu').fill('Tukar paip'); await dlg(A).getByLabel('工錢 RM').fill('80'); await btn(A, '儲存').click(); await A.getByText('TAP-01').first().waitFor();
  await A.getByLabel('收款銀行資料').fill('測試銀行 · 測試戶口'); await A.locator('.card', { hasText: '規則和收款資料' }).getByLabel('修改原因').fill('設定'); await btn(A, '儲存設定').click(); await A.getByText('已儲存').waitFor(); await shot(A, 'admin-prices');

  // 兩間單位
  const unit = async (p: Page, name: string, plan: string, start: string, access: string, map = '') => { await nav(p, 'units/new'); await p.getByLabel('單位名稱').fill(name); await p.getByLabel('完整地址').fill(`${name}, Jalan Skudai, 80200 Johor Bahru`); await p.getByLabel('地區').fill('Danga Bay'); if (map) await p.getByLabel('地圖位置').fill(map); await p.getByLabel('聯絡人姓名').fill('租客小明'); await p.getByLabel('聯絡人電話').fill('0112223333'); await p.getByLabel('門鎖／進門資料').fill(access); await p.getByText(plan, { exact: true }).click(); if (start) await p.getByLabel('服務開始日期').fill(start); if (name === 'A-01') await shot(p, 'owner-new-unit'); await btn(p, '新增單位並開配套帳單').click(); await p.getByRole('heading', { name }).waitFor(); };
  await unit(O, 'A-01', '一年', '', '門鎖 7788#', '1.4655, 103.7078'); await unit(O, 'B-02', '三個月', '2027-08-15', '管理處拿鑰匙', '1.4900, 103.7400');
  await O.getByText('14/11/2027').waitFor(); if (await O.getByText('7788').count()) throw new Error('門鎖外洩'); await shot(O, 'owner-units'); ok('2 兩間單位，開始日和到期日各自獨立');

  // 報修
  const report = async (p: Page, u: string, where: string) => { await nav(p, 'tickets/new'); await p.locator('form select').first().selectOption({ label: u }); await p.getByLabel('哪個地方').fill(where); await p.getByLabel('問題', { exact: true }).fill('漏水，關不緊'); await upload(p); if (where === '廚房水龍頭') await shot(p, 'owner-report'); await btn(p, '提交報修').click(); await p.getByRole('heading', { name: new RegExp(where) }).waitFor(); return p.url().split('/').at(-1)!; };
  const t1 = await report(O, 'A-01', '廚房水龍頭'); await shot(O, 'owner-ticket');
  await signup(O2, 'o2@example.test', '屋主乙', '一個月'); await nav(O2, 'tickets/' + t1); await O2.getByText('找不到資料').waitFor(); await nav(O2, 'tickets'); await O2.getByText('沒有符合的工單').waitFor(); await nav(O2, 'users'); await O2.getByText('你好，').waitFor(); ok('3 屋主提交維修和照片；另一屋主打開網址也看不到');

  // 師傅
  await nav(A, 'users'); await btn(A, '邀請師傅或管理員').click(); await dlg(A).getByLabel('姓名').fill('Ahmad'); await dlg(A).getByLabel('Email').fill('t@example.test'); await btn(A, '建立邀請').click(); const inv = await dlg(A).locator('textarea').inputValue();
  await T.goto(inv); await T.getByLabel('Kata laluan').fill(PW); await T.getByLabel('Telefon').fill('0190001111'); await btn(T, 'Simpan').click(); await T.getByText('Hai, ').waitFor();
  const t2 = await report(O, 'B-02', '房間門');
  for (const t of [t1, t2]) { await nav(A, 'tickets/' + t); await btn(A, '接受，待安排').click(); await A.locator('.head .chip', { hasText: '待安排' }).waitFor(); }
  await shot(A, 'admin-ticket');
  await nav(A, 'dispatch'); await A.getByLabel('日期').fill(new Date(Date.now() + 288e5).toISOString().slice(0, 10)); await A.getByLabel('師傅', { exact: true }).selectOption({ label: 'Ahmad' });
  for (const u of ['B-02', 'A-01']) await A.locator('.stop', { hasText: u }).getByRole('button', { name: '加入', exact: true }).click();
  await btn(A, '建議次序').click(); await A.getByText('按直線距離排序').waitFor(); await btn(A, '儲存行程').click(); await A.getByText('最後調整').waitFor(); await shot(A, 'admin-dispatch');
  await nav(T, 'day'); await T.getByText('Jalan Skudai').first().waitFor(); await shot(T, 'tech-day');
  await nav(T, 'tickets/' + t1); await btn(T, 'Papar maklumat masuk').click(); await T.getByText('門鎖 7788#').waitFor(); await shot(T, 'tech-ticket'); ok('4 派工後師傅看到正確地址和進門資料');

  // 施工、材料同意
  const fill = async (price: string) => { await btn(T, 'Isi item').click(); if (!await dlg(T).getByLabel('Nama bahan').count()) { await btn(T, 'Tambah upah').click(); await dlg(T).getByLabel('Item', { exact: true }).selectOption({ index: 1 }); await btn(T, 'Tambah bahan').click(); await dlg(T).getByLabel('Nama bahan').fill('Paip'); } await dlg(T).getByLabel('Harga seunit').fill(price); if (price === '150.01') await shot(T, 'tech-items'); await btn(T, 'Simpan item').click(); await dlg(T).waitFor({ state: 'detached' }); };
  await btn(T, 'Mula kerja').click(); await btn(T, 'Isi item').waitFor(); await fill('150.01'); await T.getByText('Perlu persetujuan sebelum hantar').waitFor();
  const submit = async () => { await btn(T, 'Hantar kerja siap').click(); await upload(T, dlg(T)); await dlg(T).getByLabel('Apa yang dibuat').fill('Siap ditukar'); await btn(T, 'Hantar untuk semakan').click(); };
  await submit(); await dlg(T).getByText('Perlu persetujuan pemilik').waitFor(); await btn(T, 'Tutup').click();
  await nav(O, ''); await O.getByText('維修費用等你同意').waitFor(); await shot(O, 'owner-home'); await nav(O, 'tickets/' + t1); await btn(O, '同意').click(); await btn(O, /^同意 RM150\.01/).click(); await O.getByText('屋主已同意').waitFor(); await shot(O, 'owner-agreed'); ok('7 材料 RM150.01：屋主同意前師傅不能提交，同意後記錄時間和金額');
  await T.reload(); await btn(T, 'Hantar kerja siap').waitFor(); await submit(); await T.locator('.head .chip', { hasText: 'Menunggu semakan' }).waitFor(); if (await btn(T, 'Papar maklumat masuk').count()) throw new Error('完工後仍可看門鎖');
  await nav(A, 'tickets/' + t1); await btn(A, '核對通過').click(); await dlg(A).locator('img').nth(1).waitFor(); await shot(A, 'admin-verify'); await btn(A, '確認').click(); await btn(A, '開維修帳單').click(); await btn(A, '開帳單 RM230.01').click(); await A.locator('a', { hasText: 'INV-' }).first().click(); await A.getByRole('heading', { name: /維修 · A-01/ }).waitFor(); const bill = A.url().split('/').at(-1)!; await shot(A, 'admin-bill'); ok('5 師傅上載完工照片，管理員對比後開帳單');
  const paySlip = async (id: string) => { await nav(O, 'bills/' + id); await O.getByText('測試銀行').waitFor(); await upload(O); if (id === bill) await shot(O, 'owner-pay'); await btn(O, '提交收據').click(); await O.getByText('等管理員核對。').first().waitFor(); };
  const confirm = async (id: string, amt: string) => { await nav(A, 'bills/' + id); await A.reload(); await A.getByLabel('實際到款').fill(amt); await btn(A, '確認到款').click(); await A.locator('.head .chip', { hasText: '已付款' }).waitFor(); };
  await paySlip(bill); await nav(A, 'bills/' + bill); await A.reload(); await A.getByLabel('實際到款').fill('230'); await btn(A, '確認到款').click(); await A.getByText('到款金額和帳單總額不同').waitFor(); await confirm(bill, '230.01'); await O.reload(); await O.locator('.head .chip', { hasText: '已付款' }).waitFor(); await shot(O, 'owner-paid'); ok('6 屋主上載收據，管理員核對後成為已付款；金額不同會擋住');

  // 空跑
  await nav(T, 'tickets/' + t2); await btn(T, 'Tidak dapat masuk').click(); await upload(T, dlg(T)); await dlg(T).getByLabel('Apa yang berlaku').fill('Tiada orang'); await btn(T, 'Hantar untuk semakan').click(); await dlg(T).waitFor({ state: 'detached' });
  await nav(A, 'tickets/' + t2); await btn(A, '確認空跑').click(); await btn(A, '確認').click(); await btn(A, '開空跑費帳單').click(); await A.locator('a', { hasText: 'INV-' }).waitFor(); await A.getByText('RM30.00').first().waitFor();
  // 保固：兩次返修後達上限
  await nav(T, ''); 
  for (let n = 1; n <= 2; n++) { await nav(O, 'tickets/' + t1); await O.reload(); await O.getByRole('link', { name: '同一地方又壞，免費返修' }).click(); await O.getByLabel('問題', { exact: true }).fill('又漏'); await upload(O); await btn(O, '提交報修').click(); await O.locator('.head .chip', { hasText: '新報修' }).waitFor(); const id = O.url().split('/').at(-1)!;
    await nav(A, 'tickets/' + id); await btn(A, '接受，待安排').click(); await A.locator('.head .chip', { hasText: '待安排' }).waitFor(); await nav(T, 'pool'); await T.reload(); if (n === 1) await shot(T, 'tech-pool'); await T.locator('.card', { hasText: '又漏' }).getByRole('button', { name: 'Ambil' }).click(); await btn(T, 'Mula kerja').click(); await btn(T, 'Hantar kerja siap').waitFor(); await submit(); await T.locator('.head .chip', { hasText: 'Menunggu semakan' }).waitFor(); await A.reload(); await btn(A, '核對通過').click(); await btn(A, '確認').click(); await A.locator('.head .chip', { hasText: '已完成' }).waitFor(); await nav(T, ''); }
  await nav(O, 'tickets/' + t1); await O.reload(); await O.getByText('已達上限').waitFor(); if (await O.getByRole('link', { name: '同一地方又壞，免費返修' }).count()) throw new Error('上限後仍可免費'); await shot(O, 'owner-warranty');
  // 逾期費：把帳單日期撥前，讓每日工作重跑
  const [nb] = await sql`update rooma.bills set issue_date = issue_date - 20, due_date = issue_date - 10 where kind = 'no_access' returning id`; await sql`delete from rooma.job_runs`;
  const cron = async () => (await fetch('http://localhost:8788/api/cron', { method: 'POST', headers: { 'x-cron-secret': 'c'.repeat(40) } })).json() as any; const c1 = await cron(); if (!c1.backup) throw new Error('自動備份失敗');
  ok('8 空跑費 RM30、保固返修兩次後提示上限（逾期費在 npm test 內測）');
  await nav(O, 'bills/' + nb.id); await O.getByRole('heading', { name: /空跑費/ }).waitFor(); await shot(O, 'owner-callout');

  // 財務、報告、備份、紀錄
  await nav(A, 'finance'); for (const n of ['員工甲', '員工乙']) { await btn(A, '新增員工').click(); await dlg(A).getByLabel('姓名').fill(n); await btn(A, '儲存').click(); await dlg(A).waitFor({ state: 'detached' }); await A.getByText(n).first().waitFor(); }
  await btn(A, '設定分配規則').click(); await dlg(A).getByLabel('說明').fill('對半'); await btn(A, '確認規則').click(); await A.getByText('員工甲 50%').or(A.getByText('員工乙 50%')).first().waitFor(); await A.locator('.stop', { hasText: '每月補貼' }).first().getByRole('button').click(); await btn(dlg(A) as any, '記為已付').click(); await A.getByText('-RM500.00').first().waitFor(); await shot(A, 'admin-finance');
  await nav(A, 'report'); await A.getByLabel('屋主', { exact: true }).selectOption({ label: '屋主甲' }); await A.getByText('維修收費總額').waitFor(); await shot(A, 'admin-report'); await nav(O, 'report'); await O.getByText('維修收費總額').waitFor(); await shot(O, 'owner-report-month');
  await nav(A, 'backups'); await btn(A, '備份照片').click(); await A.getByText('剩 0 張').waitFor(); await btn(A, '校驗照片').click(); await A.getByText(/損壞 0/).waitFor(); await btn(A, '立即備份').click(); await A.getByText('備份完成並已校驗').waitFor(); await shot(A, 'admin-backups');
  await nav(A, 'audit'); await A.getByText('建立備份').first().waitFor(); await A.locator('details').nth(3).click(); await shot(A, 'admin-audit');
  await nav(A, 'backups'); await A.locator('.stop', { hasText: '手動' }).first().getByRole('button', { name: '還原', exact: true }).click(); await dlg(A).getByLabel('你的密碼').fill(PW); await dlg(A).getByLabel('原因').fill('演習'); A.once('dialog', d => d.accept()); await btn(A, '還原到這個時間').click(); await A.getByRole('heading', { name: '登入' }).waitFor(); await A.getByLabel('Email').fill('admin@example.test'); await A.getByLabel('密碼').fill(PW); await btn(A, '登入').click(); await A.getByRole('heading', { name: '備份還原' }).waitFor(); await nav(A, ''); await A.getByText('你好，').waitFor(); await shot(A, 'admin-home'); ok('9 報告、收支、餘額、備份、還原、操作紀錄');

  { const run = async () => (await promisify(execFile)('node', ['scripts/download-backup.mjs', 'http://localhost:8788/api', OUT + '/download'], { env: { ...process.env, ROOMA_EMAIL: 'admin@example.test', ROOMA_PASSWORD: PW }, encoding: 'utf8' })).stdout;
    const a = await run(), b = await run(); if (!/失敗 0/.test(a) || !/新下載 0/.test(b)) throw new Error(a + b); ok('備份和照片下載到電腦，逐個校驗'); }
  // 手機版管理員 + 深色 + 三語
  await A.setViewportSize({ width: 390, height: 844 }); for (const h of ['', 'tickets', 'dispatch', 'bills', 'units', 'users', 'finance', 'report', 'prices', 'rewards', 'backups', 'audit', 'account', 'tickets/' + t1]) { await nav(A, h); await A.locator('main h1').waitFor(); await shot(A, 'm-admin-' + (h.split('/').join('-').slice(0, 14) || 'home')); }
  await A.setViewportSize({ width: 1366, height: 850 }); await nav(A, 'account'); await btn(A, '深色').click(); await nav(A, 'tickets/' + t1); await A.locator('.photos img').first().waitFor(); await shot(A, 'dark-ticket');
  ok('10 屋主、師傅（手機尺寸）和管理員（桌面、手機尺寸）完整流程');
} catch (e: any) { errors.push('流程中斷：' + e.message); for (const [i, c] of browser.contexts().entries()) for (const p of c.pages()) await p.screenshot({ path: `${OUT}/fail-${i}.png`, fullPage: true }).catch(() => {}); }
finally { await browser.close(); await sql.end(); try { process.kill(-deno.pid!); } catch { /* 已停 */ } storage.close(); web.close(); }
writeFileSync(`${OUT}/result.txt`, [...results, ...errors.map(e => '✗ ' + e)].join('\n'));
console.log('\n' + results.length + ' 通過；問題 ' + errors.length); errors.forEach(e => console.log('✗', e)); process.exit(errors.length ? 1 : 0);
