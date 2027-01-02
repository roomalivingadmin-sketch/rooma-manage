import { Hono } from 'hono';
import type { Context } from 'hono';
import { bad, body, db, forbidden, int, me, notFound, pid, sha256, uuid } from './core.ts';
import type { Sql, User } from './core.ts';
import { mainStore } from './storage.ts';

const MAX = 10 * 1024 * 1024;
const sniff = (b: Uint8Array): string | null => {
  const s = String.fromCharCode(...b.slice(0, 12));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((x, i) => b[i] === x)) return 'image/png';
  if (s.startsWith('RIFF') && s.slice(8, 12) === 'WEBP') return 'image/webp';
  if (s.startsWith('%PDF-')) return 'application/pdf';
  return null;
};
/** MP4／MOV／3GP（ftyp 盒子）和 WebM；排除同样用 ftyp 的 HEIC 照片 */
const sniffVideo = (b: Uint8Array): string | null => {
  const s = String.fromCharCode(...b.slice(0, 12)), brand = s.slice(8, 12);
  if (s.slice(4, 8) === 'ftyp') return /^(hei|hev|mif|msf|avi)/.test(brand) ? null : brand === 'qt  ' ? 'video/quicktime' : 'video/mp4';
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'video/webm';
  return null;
};
export const MAX_VIDEO = 50 * 1024 * 1024;
const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };

export const files = new Hono();

const tooMany = async (id: string) => { const [{ n }] = await db()`select (select count(*) from files where uploaded_by = ${id} and created_at > now() - interval '1 hour')::int + (select count(*) from pending_uploads where user_id = ${id} and created_at > now() - interval '1 hour')::int n`; if (n >= 100) throw bad('too_many_files'); };
/** 视频第一步：取得一次性上传网址（只可传到这个随机位置） */
files.post('/files/video', async c => {
  const b = await body(c), u = me(c), kind = String(b.kind), size = int(b, 'size', 1);
  if (!(kind === 'issue' && u.role !== 'technician') && !(kind === 'work' && u.role === 'technician')) throw forbidden();
  if (size > MAX_VIDEO) throw bad('video_too_large');
  await tooMany(u.id);
  const store = mainStore(); if (!store.signPut) throw bad('video_off');
  // 传到一半放弃的，隔天清掉
  for (const x of await db()`delete from pending_uploads where created_at < now() - interval '1 day' returning key`) await store.del(x.key).catch(() => {});
  const key = `${new Date().toISOString().slice(0, 7)}/${crypto.randomUUID()}.video`, url = await store.signPut(key);
  const [p] = await db()`insert into pending_uploads(key, kind, user_id, size) values (${key}, ${kind}, ${u.id}, ${size}) returning id`;
  return c.json({ id: p.id, url });
});
/** 视频第二步：核对真的是视频、大小正确，才成为正式档案 */
files.post('/files/video/finish', async c => {
  const id = uuid(await body(c), 'id'), u = me(c);
  const [p] = await db()`delete from pending_uploads where id = ${id} and user_id = ${u.id} returning *`; if (!p) throw notFound();
  const data = await mainStore().get(p.key), mime = data && sniffVideo(data);
  if (!data || !mime || data.length > MAX_VIDEO) { if (data) await mainStore().del(p.key); throw bad(data && data.length > MAX_VIDEO ? 'video_too_large' : 'video_type'); }
  const [f] = await db()`insert into files(key, kind, mime, size, sha256, uploaded_by) values (${p.key}, ${p.kind}, ${mime}, ${data.length}, ${await sha256(data)}, ${u.id}) returning id`;
  return c.json({ id: f.id, mime });
});

files.post('/files', async c => {
  const u = me(c), kind = c.req.query('kind') ?? '';
  const allowed: Record<string, string[]> = { issue: ['owner', 'admin'], work: ['technician'], receipt: ['owner'], announcement: ['admin'] };
  if (!allowed[kind]) throw bad('field_invalid', { field: 'kind' });
  if (!allowed[kind].includes(u.role)) throw forbidden();
  if (Number(c.req.header('content-length') ?? 0) > MAX) throw bad('file_too_large');
  const data = new Uint8Array(await c.req.arrayBuffer());
  if (!data.length || data.length > MAX) throw bad('file_too_large');
  const mime = sniff(data);
  if (!mime || (mime === 'application/pdf' && kind !== 'receipt')) throw bad('file_type');
  await tooMany(u.id);
  const key = `${new Date().toISOString().slice(0, 7)}/${crypto.randomUUID()}.${EXT[mime]}`;
  await mainStore().put(key, data, mime);
  const [f] = await db()`insert into files(key, kind, mime, size, sha256, uploaded_by) values (${key}, ${kind}, ${mime}, ${data.length}, ${await sha256(data)}, ${u.id}) returning id`;
  return c.json({ id: f.id });
});

/** 把刚上传的档案连到工单／到场纪录／付款。只能用自己上传而且未使用的档案。 */
export async function attach(t: Sql, u: User, ids: string[], kind: string, to: { ticket_id?: string; visit_id?: string; payment_id?: string; announcement_id?: string }) {
  if (!ids.length) return;
  const r = await t`update files set ticket_id = ${to.ticket_id ?? null}, visit_id = ${to.visit_id ?? null}, payment_id = ${to.payment_id ?? null}, announcement_id = ${to.announcement_id ?? null}
    where id = any(${ids}::uuid[]) and uploaded_by = ${u.id} and kind = ${kind} and ticket_id is null and payment_id is null and announcement_id is null`;
  if (r.count !== ids.length) throw bad('file_not_usable');
}

async function visible(c: Context) {
  const u = me(c);
  const [f] = await db()`select f.*, t.owner_id ticket_owner, t.technician_id, b.owner_id bill_owner, exists(select 1 from announcements a where a.id = f.announcement_id and a.active and (a.expires_on is null or a.expires_on >= today())) news,
      exists(select 1 from visits v where v.ticket_id = f.ticket_id and v.technician_id = ${u.id})
        or exists(select 1 from tickets r join inspection_items i on i.ticket_id = r.inspection_id where r.technician_id = ${u.id} and i.ticket_id = f.ticket_id and i.agreed and f.id = any(i.file_ids)) visited
    from files f left join tickets t on t.id = f.ticket_id left join payments p on p.id = f.payment_id left join bills b on b.id = p.bill_id where f.id = ${pid(c)}`;
  if (!f) throw notFound();
  const ok = u.role === 'admin' ||
    (u.role === 'owner' && (f.ticket_owner === u.id || f.bill_owner === u.id || f.news || (!f.ticket_id && !f.payment_id && f.uploaded_by === u.id))) ||
    (u.role === 'technician' && ['issue', 'work'].includes(f.kind) && (f.technician_id === u.id || f.visited || (!f.ticket_id && f.uploaded_by === u.id)));
  if (!ok) throw notFound();   // 不透露档案是否存在
  return f;
}
/** 观看视频：10 分钟内有效的网址，每次打开重新取得 */
files.get('/files/:id/link', async c => {
  const f = await visible(c), s = mainStore(); if (!f.mime.startsWith('video/') || !s.signGet) throw notFound();
  return c.json({ url: await s.signGet(f.key, 600), mime: f.mime });
});
files.get('/files/:id', async c => {
  const f = await visible(c); if (f.mime.startsWith('video/')) throw bad('use_link');
  const data = await mainStore().get(f.key);
  if (!data) throw notFound();
  return c.body(data as any, 200, { 'content-type': f.mime, 'cache-control': 'private, no-store', 'content-disposition': 'inline', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'" });
});
