// 把最新备份和全部照片下载到电脑或外接硬碟，逐个校验。
// 用法：node scripts/download-backup.mjs <API 网址> <资料夹>
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { gunzipSync } from 'node:zlib';

const [api, dir] = process.argv.slice(2);
if (!api || !dir) { console.error('用法：node scripts/download-backup.mjs <API 网址> <资料夹>'); process.exit(1); }
const rl = createInterface({ input: process.stdin, output: process.stdout });
const email = process.env.ROOMA_EMAIL ?? await rl.question('管理员 Email：');
const password = process.env.ROOMA_PASSWORD ?? await rl.question('密码（输入时会显示）：');
rl.close();
const sha = b => createHash('sha256').update(b).digest('hex');
let token = '';
const call = async (method, path, body) => {
  const r = await fetch(api.replace(/\/$/, '') + path, { method, headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
  if (!r.ok) throw new Error(`${path} ${r.status} ${await r.text()}`);
  return r;
};
token = (await (await call('POST', '/auth/login', { email, password })).json()).token;
try {
  const b = (await (await call('GET', '/backups')).json()).backups[0];
  if (!b) throw new Error('系统还没有备份');
  const data = Buffer.from(await (await call('GET', `/backups/${b.id}/download`)).arrayBuffer());
  if (sha(data) !== b.sha256) throw new Error('备份档校验失败');
  mkdirSync(join(dir, 'files'), { recursive: true });
  writeFileSync(join(dir, `rooma-manage-${b.created_at.replace(/[:.]/g, '-')}.json.gz`), data);
  const files = JSON.parse(gunzipSync(data)).tables.files; let got = 0, had = 0, bad = 0;
  for (const f of files) {
    const p = join(dir, 'files', f.key.replaceAll('/', '_'));
    if (existsSync(p) && sha(readFileSync(p)) === f.sha256) { had++; continue; }
    try { const get = async () => { if (!f.mime.startsWith('video/')) return call('GET', '/files/' + f.id); const r = await fetch((await (await call('GET', `/files/${f.id}/link`)).json()).url); if (!r.ok) throw new Error('视频 ' + r.status); return r; };
      const x = Buffer.from(await (await get()).arrayBuffer()); if (sha(x) !== f.sha256) throw new Error('校验失败'); writeFileSync(p, x); got++; }
    catch (e) { bad++; console.error('失败', f.key, e.message); }
  }
  console.log(`完成：资料备份 1 份；照片和视频新下载 ${got}，已有 ${had}，失败 ${bad}`);
  if (bad) process.exitCode = 1;
} finally { await call('POST', '/auth/logout').catch(() => {}); }
