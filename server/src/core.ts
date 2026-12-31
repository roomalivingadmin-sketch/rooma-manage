import postgres from 'postgres';
import type { Context } from 'hono';

// ───────── 环境变数 ─────────
export interface Env {
  DATABASE_URL: string; APP_ENV: string; APP_URL: string; ALLOWED_ORIGINS: string; DATA_KEY: string;
  CRON_SECRET?: string;
}
const g = globalThis as any;
export const env = (k: string): string | undefined => (g.Deno ? g.Deno.env.get(k) : g.process.env[k]) || undefined;
export const isProd = () => env('APP_ENV') !== 'development';
/** 正式网址不是秘密，放在程式内；要换网域时用环境变数覆盖 */
export const DEFAULT_URL = 'https://roomalivingadmin-sketch.github.io/rooma-manage';
export const DEFAULT_ORIGINS = 'https://roomalivingadmin-sketch.github.io,https://manage.roomaliving.my';
export const appUrl = () => (env('APP_URL') ?? DEFAULT_URL).replace(/\/+$/, '');

// ───────── 资料库 ─────────
export const makeSql = (url: string) => postgres(url, {
  max: 4, prepare: false, idle_timeout: 20, onnotice: () => {},
  connection: { search_path: 'rooma,extensions' },
  types: { date: { to: 1082, from: [1082], serialize: (x: string) => x, parse: (x: string) => x } },
});
export type Sql = ReturnType<typeof makeSql>;
let _sql: Sql | undefined;
export const db = (): Sql => (_sql ??= makeSql(env('DATABASE_URL') ?? env('SUPABASE_DB_URL')!));
export const closeDb = async () => { await _sql?.end(); _sql = undefined; };
export const tx = <T>(fn: (t: Sql) => Promise<T>): Promise<T> => db().begin((t: any) => fn(t)) as Promise<T>;

// ───────── 错误 ─────────
export class ApiError extends Error {
  constructor(public status: number, public code: string, public info?: Record<string, unknown>) { super(code); }
}
export const bad = (code: string, info?: Record<string, unknown>) => new ApiError(400, code, info);
export const conflict = (code: string, info?: Record<string, unknown>) => new ApiError(409, code, info);
export const notFound = () => new ApiError(404, 'not_found');
export const forbidden = (code = 'forbidden') => new ApiError(403, code);

// ───────── 输入检查 ─────────
export type Body = Record<string, any>;
export const body = async (c: Context): Promise<Body> => {
  const b = await c.req.json().catch(() => null);
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw bad('invalid_body');
  return b;
};
export const str = (b: Body, k: string, o: { max?: number; min?: number; opt?: boolean } = {}): string => {
  const v = b[k];
  if (v == null || v === '') { if (o.opt) return ''; throw bad('field_required', { field: k }); }
  if (typeof v !== 'string') throw bad('field_invalid', { field: k });
  const s = v.trim();
  if ((!s && !o.opt) || s.length < (o.min ?? 0)) throw bad('field_required', { field: k });
  if (s.length > (o.max ?? 300)) throw bad('field_too_long', { field: k });
  return s;
};
export const int = (b: Body, k: string, min = 0, max = 100_000_000): number => {
  const v = b[k];
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw bad('field_invalid', { field: k });
  return v;
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
export const uuid = (b: Body, k: string): string => { if (!isUuid(b[k])) throw bad('field_invalid', { field: k }); return b[k]; };
export const uuids = (b: Body, k: string, max = 20): string[] => {
  const v = b[k] ?? [];
  if (!Array.isArray(v) || v.length > max || !v.every(isUuid) || new Set(v).size !== v.length) throw bad('field_invalid', { field: k });
  return v;
};
export const pid = (c: Context, k = 'id'): string => { const v = c.req.param(k); if (!isUuid(v)) throw notFound(); return v; };
export const date = (b: Body, k: string): string => {
  const v = b[k];
  if (typeof v !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(v) || new Date(v + 'T00:00:00Z').toISOString?.().slice(0, 10) !== v) throw bad('field_invalid', { field: k });
  return v;
};
export const month = (v: unknown): string => {
  if (typeof v !== 'string' || !/^20\d\d-(0[1-9]|1[0-2])$/.test(v)) throw bad('field_invalid', { field: 'month' });
  return v + '-01';
};
export const oneOf = <T extends string>(b: Body, k: string, xs: readonly T[]): T => {
  if (!xs.includes(b[k])) throw bad('field_invalid', { field: k });
  return b[k];
};
export const coord = (b: Body, k: string, lim: number): number | null => {
  const v = b[k]; if (v == null || v === '') return null;
  if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > lim) throw bad('field_invalid', { field: k });
  return v;
};
/** 同一个号码的不同写法变成同一个登入名（和资料库的 phone_key 一样） */
export const phoneKey = (p: string): string => p.replace(/\D/g, '').replace(/^00/, '').replace(/^0/, '60');
/** 登入用的电话：马来西亚 01x…／60…，新加坡 65…，其他国家要有 + */
export const phone = (b: Body): string => {
  const p = str(b, 'phone', { max: 30 }), k = phoneKey(p);
  if (!(/^60\d{8,10}$/.test(k) || /^65\d{8}$/.test(k) || (/^(\+|00)/.test(p) && /^\d{8,15}$/.test(k) && !/^6[05]/.test(k)))) throw bad('phone_invalid', { field: 'phone' });
  return p;
};
export const password = (b: Body): string => {
  const p = b.password;
  if (typeof p !== 'string' || p.length < 10 || p.length > 200) throw bad('password_weak');
  return p;
};

// ───────── 加密 ─────────
const enc = new TextEncoder(), dec = new TextDecoder();
export const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b as ArrayBuffer)].map(x => x.toString(16).padStart(2, '0')).join('');
export const sha256 = async (d: string | Uint8Array) => hex(await crypto.subtle.digest('SHA-256', (typeof d === 'string' ? enc.encode(d) : d) as BufferSource));
export const randomToken = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));
/** 秘密：先看环境变数，没有就读 Supabase Vault（加密保存，不在业务备份内） */
export const secret = async (k: string): Promise<string> =>
  env(k) ?? (await db()`select decrypted_secret s from vault.decrypted_secrets where name = ${'rooma_' + k.toLowerCase()}`)[0]?.s ?? '';
let _key: Promise<CryptoKey> | undefined;
const dataKey = () => (_key ??= loadKey().catch(e => { _key = undefined; throw e; }));
const loadKey = async () => {
  const raw = unb64(await secret('DATA_KEY'));
  if (raw.length !== 32) throw new Error('DATA_KEY 必须是 32 bytes 的 base64');
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
};
export const seal = async (plain: string): Promise<string | null> => {
  if (!plain) return null;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await dataKey(), enc.encode(plain)));
  return 'v1.' + b64(iv) + '.' + b64(ct);
};
export const unseal = async (s: string | null): Promise<string> => {
  if (!s) return '';
  const [, iv, ct] = s.split('.');
  return dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, await dataKey(), unb64(ct)));
};
// 密码：先 SHA-256（明文不会送到资料库），再由资料库 bcrypt（cost 12）
export const hashPassword = async (t: Sql, p: string): Promise<string> =>
  (await t`select crypt(${await sha256('rooma:' + p)}, gen_salt('bf', 12)) h`)[0].h;
export const checkPassword = async (t: Sql, p: string, h: string | null): Promise<boolean> => {
  const ref = h ?? '$2a$12$abcdefghijklmnopqrstuuW3jXzX4GvZ1v0m1Jm3xw3l5Jm0u8b2S';  // 账户不存在时也花同样时间
  const ok = (await t`select crypt(${await sha256('rooma:' + p)}, ${ref}) = ${ref} ok`)[0].ok;
  return !!h && ok;
};

// ───────── 登入者、操作纪录 ─────────
export type Role = 'admin' | 'owner' | 'technician';
export interface User { id: string; email: string; role: Role; status: string; name: string; phone: string; lang: string; referral_code: string; preferred_plan: string | null; [k: string]: any }
export const me = (c: Context): User => c.get('user' as never) as User;
export const ip = (c: Context) => (c.req.header('x-forwarded-for') ?? '').split(',')[0].trim().slice(0, 60);
export const need = (...roles: Role[]) => async (c: Context, next: () => Promise<void>) => {
  if (!roles.includes(me(c).role)) throw forbidden();
  await next();
};
const SECRET = new Set(['password_hash', 'access_enc', 'token_hash', 'key', 'contact_phone', 'phone']);
const clean = (o: any) => {
  if (o == null) return null;
  const r: any = {};
  for (const [k, v] of Object.entries(o)) r[k] = SECRET.has(k) ? (v ? '[已隐藏]' : null) : v;
  return r;
};
export const audit = async (t: Sql, c: Context | null, action: string, type: string, id: string | null,
  before: any = null, after: any = null, reason = '') => {
  const u = c ? me(c) : null;
  const j = (x: any) => (x == null ? null : t.json(clean(x)));
  await t`insert into audit_logs(actor_id, actor_name, actor_role, action, object_type, object_id, before, after, reason, ip)
    values (${u?.id ?? null}, ${u?.name || u?.phone || '系统'}, ${u?.role ?? 'system'}, ${action}, ${type}, ${id}, ${j(before)}, ${j(after)}, ${reason}, ${c ? ip(c) : ''})`;
};
export const setting = async (t: Sql, k: string): Promise<any> => (await t`select value from settings where key = ${k}`)[0]?.value;
export const today = async (t: Sql): Promise<string> => (await t`select today() d`)[0].d;

export const hit = async (key: string, max: number, minutes: number) => {
  const [{ n }] = await db()`select count(*)::int n from rate_limits where key = ${key} and at > now() - make_interval(mins => ${minutes})`;
  if (n >= max) throw new ApiError(429, 'too_many_attempts');
};
export const mark = async (key: string) => { await db()`insert into rate_limits(key) values (${key})`; };
