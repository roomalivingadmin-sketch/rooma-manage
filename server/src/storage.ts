import { AwsClient } from 'aws4fetch';
import { env } from './core.ts';

export interface Store { put(key: string, data: Uint8Array, mime: string): Promise<void>; get(key: string): Promise<Uint8Array | null>; del(key: string): Promise<void>;
  /** 短时间有效的直接上传／观看网址（视频用，不经过后端） */
  signPut?(key: string): Promise<string>; signGet?(key: string, seconds: number): Promise<string> }

/** Supabase 私有 bucket。只有后端的 secret key 能读写。 */
export const supabaseStore = (bucket: string): Store => {
  const base = `${env('SUPABASE_URL')}/storage/v1/object/${bucket}/`;
  const key = () => {
    const own = env('STORAGE_SECRET_KEY'); if (own) return own;
    try { const k = JSON.parse(env('SUPABASE_SECRET_KEYS') ?? '{}').default; if (k) return k; } catch { /* 用旧 key */ }
    return env('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  };
  const h = () => {
    const k = key(); // 新式 sb_secret_ key 只放 apikey；旧式 JWT 也要放 Authorization
    return k.startsWith('sb_') ? { apikey: k } : { apikey: k, authorization: `Bearer ${k}` };
  };
  const sign = async (path: string, body: any, field: string) => {
    const r = await fetch(`${env('SUPABASE_URL')}/storage/v1/object/${path}`, { method: 'POST', headers: { ...h(), 'content-type': 'application/json' } as any, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`storage sign ${r.status} ${await r.text()}`);
    return `${env('STORAGE_PUBLIC_URL') ?? env('SUPABASE_URL')}/storage/v1${(await r.json() as any)[field]}`;
  };
  return {
    signPut: k => sign(`upload/sign/${bucket}/${k}`, {}, 'url'),
    signGet: (k, expiresIn) => sign(`sign/${bucket}/${k}`, { expiresIn }, 'signedURL'),
    async put(k, data, mime) {
      const r = await fetch(base + k, { method: 'POST', headers: { ...h(), 'content-type': mime, 'x-upsert': 'true' } as any, body: data as BodyInit });
      if (!r.ok) throw new Error(`storage put ${r.status} ${await r.text()}`);
    },
    async get(k) {
      const r = await fetch(base + k, { headers: h() as any });
      if (r.ok) return new Uint8Array(await r.arrayBuffer());
      const t = await r.text();
      if (r.status === 404 || /not.?found/i.test(t)) return null;
      throw new Error(`storage get ${r.status} ${t}`);
    },
    async del(k) { const r = await fetch(base + k, { method: 'DELETE', headers: h() as any }); await r.body?.cancel(); },
  };
};

/** 第二备份位置：任何 S3 相容保存（Cloudflare R2、Backblaze B2、AWS S3）。未设定时回传 null。 */
export const s3Store = (): Store | null => {
  const endpoint = env('S3_ENDPOINT'), bucket = env('S3_BUCKET'), id = env('S3_ACCESS_KEY_ID'), secret = env('S3_SECRET_ACCESS_KEY');
  if (!endpoint || !bucket || !id || !secret) return null;
  const aws = new AwsClient({ accessKeyId: id, secretAccessKey: secret, service: 's3', region: env('S3_REGION') ?? 'auto' });
  const url = (k: string) => `${endpoint.replace(/\/$/, '')}/${bucket}/${k}`;
  return {
    async put(k, data, mime) {
      const r = await aws.fetch(url(k), { method: 'PUT', headers: { 'content-type': mime }, body: data as BodyInit });
      if (!r.ok) throw new Error(`s3 put ${r.status}`);
    },
    async get(k) {
      const r = await aws.fetch(url(k));
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`s3 get ${r.status}`);
      return new Uint8Array(await r.arrayBuffer());
    },
    async del(k) { await aws.fetch(url(k), { method: 'DELETE' }); },
  };
};

export const stores = {
  main: null as Store | null, backup: null as Store | null, second: undefined as Store | null | undefined,
};
export const mainStore = () => (stores.main ??= supabaseStore(env('BUCKET_FILES') ?? 'rooma-files'));
export const backupStore = () => (stores.backup ??= supabaseStore(env('BUCKET_BACKUP') ?? 'rooma-backup'));
export const secondStore = () => (stores.second === undefined ? (stores.second = s3Store()) : stores.second);

/** 每天自检一次：直接上传 → 直接观看 → 删除，确保视频功能正常 */
export async function mediaCheck(): Promise<string> {
  const s = mainStore(), k = 'check/' + crypto.randomUUID() + '.txt';
  if (!s.signPut || !s.signGet) return 'skipped';
  try {
    const up = await fetch(await s.signPut(k), { method: 'PUT', headers: { 'content-type': 'text/plain' }, body: 'rooma' }); await up.body?.cancel();
    if (!up.ok) return 'upload ' + up.status;
    const r = await fetch(await s.signGet(k, 60), { headers: { range: 'bytes=0-1' } }), text = await r.text();
    return r.status === 206 && text === 'ro' ? 'ok' : `read ${r.status}`;
  } catch (e) { return (e as Error).message.slice(0, 200); } finally { await s.del(k).catch(() => {}); }
}
