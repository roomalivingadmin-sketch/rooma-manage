import { Hono } from 'hono';
import { bad, db, forbidden, me, notFound, pid, sha256 } from './core.ts';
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
const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };

export const files = new Hono();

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
  const [{ n }] = await db()`select count(*)::int n from files where uploaded_by = ${u.id} and created_at > now() - interval '1 hour'`;
  if (n >= 100) throw bad('too_many_files');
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

files.get('/files/:id', async c => {
  const u = me(c);
  const [f] = await db()`select f.*, t.owner_id ticket_owner, t.technician_id, b.owner_id bill_owner, exists(select 1 from announcements a where a.id = f.announcement_id and a.active and (a.expires_on is null or a.expires_on >= today())) news,
      exists(select 1 from visits v where v.ticket_id = f.ticket_id and v.technician_id = ${u.id}) visited
    from files f left join tickets t on t.id = f.ticket_id left join payments p on p.id = f.payment_id left join bills b on b.id = p.bill_id where f.id = ${pid(c)}`;
  if (!f) throw notFound();
  const ok = u.role === 'admin' ||
    (u.role === 'owner' && (f.ticket_owner === u.id || f.bill_owner === u.id || f.news || (!f.ticket_id && !f.payment_id && f.uploaded_by === u.id))) ||
    (u.role === 'technician' && ['issue', 'work'].includes(f.kind) && (f.technician_id === u.id || f.visited || (!f.ticket_id && f.uploaded_by === u.id)));
  if (!ok) throw notFound();   // 不透露档案是否存在
  const data = await mainStore().get(f.key);
  if (!data) throw notFound();
  return c.body(data as any, 200, { 'content-type': f.mime, 'cache-control': 'private, no-store', 'content-disposition': 'inline', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'" });
});
