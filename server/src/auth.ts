import { Hono } from 'hono';
import type { Context } from 'hono';
import { ApiError, appUrl, audit, bad, body, checkPassword, conflict, db, email, forbidden, hashPassword, hit, int, ip, mark, me, need, notFound, oneOf, password, pid, randomToken, sha256, str, tx, coord } from './core.ts';
import type { Role, Sql, User } from './core.ts';
import { emailReady, mails, send } from './mail.ts';

const SESSION_DAYS: Record<Role, number> = { admin: 7, owner: 30, technician: 30 };
const LINK_HOURS = { reset: 1, invite: 72 };

export async function makeLink(t: Sql, purpose: 'reset' | 'invite', mail: string, o: { userId?: string; payload?: any; by?: string } = {}) {
  const tok = randomToken();
  // 同一 Email 同一用途，旧链接立即失效
  if (mail) await t`update email_tokens set used_at = now() where lower(email) = ${mail.toLowerCase()} and purpose = ${purpose} and used_at is null`;
  await t`insert into email_tokens(token_hash, purpose, email, user_id, payload, expires_at, created_by)
    values (${await sha256(tok)}, ${purpose}, ${mail.toLowerCase()}, ${o.userId ?? null}, ${t.json(o.payload ?? {})},
      now() + make_interval(hours => ${LINK_HOURS[purpose]}), ${o.by ?? null})`;
  return `${appUrl()}/#/set-password?token=${tok}`;   // token 放在 # 之后，不会送到网页伺服器纪录
}

const newReferral = () => {
  const abc = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  return 'RM' + [...crypto.getRandomValues(new Uint8Array(6))].map(x => abc[x % abc.length]).join('');
};
const publicUser = (u: User) => ({
  id: u.id, email: u.email, role: u.role, status: u.status, name: u.name, phone: u.phone, lang: u.lang, preferred_plan: u.preferred_plan,
  referral_code: u.role === 'owner' ? u.referral_code : undefined,
  ...(u.role === 'technician' ? { start_address: u.start_address, start_lat: u.start_lat, start_lng: u.start_lng, end_address: u.end_address, end_lat: u.end_lat, end_lng: u.end_lng } : {}),
});
async function openSession(t: Sql, u: User) {
  const tok = randomToken();
  await t`insert into sessions(token_hash, user_id, expires_at) values (${await sha256(tok)}, ${u.id}, now() + make_interval(days => ${SESSION_DAYS[u.role]}))`;
  return { token: tok, user: publicUser(u) };
}

/** 每个受保护 API 都先经这里：以登入凭证查资料库，角色和状态以资料库为准。 */
export const authenticate = async (c: Context, next: () => Promise<void>) => {
  const tok = (c.req.header('authorization') ?? '').replace(/^Bearer /, '');
  if (!/^[0-9a-f]{64}$/.test(tok)) throw new ApiError(401, 'login_required');
  const [u] = await db()<User[]>`select u.* from sessions s join users u on u.id = s.user_id where s.token_hash = ${await sha256(tok)} and s.expires_at > now()`;
  if (!u) throw new ApiError(401, 'login_required');
  if (u.status === 'disabled') throw forbidden('account_disabled');
  c.set('user' as never, u as never);
  if (u.status !== 'active' && !/\/(me|auth\/logout)$/.test(c.req.path)) throw forbidden('account_pending');
  await next();
};

// ───────── 不需登入 ─────────
export const publicAuth = new Hono();

// 不开放自行注册：屋主、师傅、管理员都由管理员建立一次性链接

publicAuth.post('/auth/forgot', async c => {
  const mail = email(await body(c));
  if (!emailReady()) throw new ApiError(503, 'email_not_configured');
  await hit('mail:' + mail, 5, 60); await hit('mailip:' + ip(c), 20, 60);
  await mark('mail:' + mail); await mark('mailip:' + ip(c));
  const [u] = await db()`select id from users where lower(email) = ${mail} and status <> 'disabled'`;
  if (u) await send({ to: mail, ...mails.reset(await makeLink(db(), 'reset', mail, { userId: u.id })) });
  return c.json({ ok: true });
});

const findToken = async (t: Sql, tok: unknown, lock = false) => {
  if (typeof tok !== 'string' || !/^[0-9a-f]{64}$/.test(tok)) throw bad('link_invalid');
  const [r] = await t`select * from email_tokens where token_hash = ${await sha256(tok)} and used_at is null and expires_at > now() ${lock ? t`for update` : t``}`;
  if (!r) throw bad('link_invalid');
  return r;
};

publicAuth.post('/auth/link', async c => {
  const r = await findToken(db(), (await body(c)).token);
  return c.json({ purpose: r.purpose, email: r.email, role: r.payload.role ?? null, name: r.payload.name ?? '' });
});

publicAuth.post('/auth/set-password', async c => {
  const b = await body(c); const pw = password(b);
  return c.json(await tx(async t => {
    const r = await findToken(t, b.token, true);
    await t`update email_tokens set used_at = now() where token_hash = ${r.token_hash}`;
    let u: User;
    if (r.purpose === 'reset') {
      [u] = await t<User[]>`update users set password_hash = ${await hashPassword(t, pw)} where id = ${r.user_id} and status <> 'disabled' returning *`;
      if (!u) throw bad('link_invalid');
      await t`delete from sessions where user_id = ${u.id}`;   // 重设密码后，所有装置重新登入
      c.set('user' as never, u as never);
      await audit(t, c, 'password_reset', 'user', u.id);
    } else {
      if (r.purpose !== 'invite') throw bad('link_invalid');
      const role: Role = r.payload.role;
      const mail = r.email || email(b);   // 屋主链接可以不预填 Email，由屋主自己填
      let referredBy: string | null = null, plan: string | null = null;
      if (role === 'owner') {
        plan = str(b, 'plan', { max: 10 });
        if (!(await t`select 1 from plans where code = ${plan} and active`).length) throw bad('field_invalid', { field: 'plan' });
        const code = str(b, 'referral_code', { opt: true, max: 20 }).toUpperCase();
        if (code) {
          const [ref] = await t`select id from users where referral_code = ${code} and status = 'active' and role = 'owner'`;
          if (!ref) throw bad('referral_not_found');
          referredBy = ref.id;
        }
      }
      if ((await t`select 1 from users where lower(email) = ${mail}`).length) throw conflict('email_exists');
      [u] = await t<User[]>`insert into users(email, role, status, name, phone, lang, password_hash, referral_code, referred_by, preferred_plan, approved_at, approved_by)
        values (${mail}, ${role}, 'active', ${str(b, 'name', { max: 100 })}, ${str(b, 'phone', { max: 30 })},
          ${oneOf(b, 'lang', ['zh', 'ms', 'en'])}, ${await hashPassword(t, pw)}, ${newReferral()}, ${referredBy}, ${plan},
          ${new Date()}, ${r.created_by}) returning *`;
      c.set('user' as never, u as never);
      await audit(t, c, 'account_created', 'user', u.id, null, { email: u.email, role, status: u.status, referred_by: referredBy, plan });
    }
    return openSession(t, u);
  }));
});

publicAuth.post('/auth/login', async c => {
  const b = await body(c); const mail = email(b);
  const k = 'login:' + mail, kip = 'loginip:' + ip(c);
  await hit(k, 10, 15); await hit(kip, 50, 15);
  const [u] = await db()<User[]>`select * from users where lower(email) = ${mail}`;
  if (!(await checkPassword(db(), String(b.password ?? ''), u?.password_hash ?? null))) { await mark(k); await mark(kip); throw new ApiError(401, 'login_failed'); }
  if (u.status === 'disabled') throw forbidden('account_disabled');
  await db()`delete from rate_limits where key = ${k}`;
  return c.json(await openSession(db(), u));
});

// ───────── 自己的账户 ─────────
export const account = new Hono();

account.get('/me', c => c.json(publicUser(me(c))));
account.post('/auth/logout', async c => {
  await db()`delete from sessions where token_hash = ${await sha256((c.req.header('authorization') ?? '').slice(7))}`;
  return c.json({ ok: true });
});
account.patch('/me', async c => {
  const b = await body(c), u = me(c);
  return c.json(await tx(async t => {
    const [n] = await t<User[]>`update users set name = ${str(b, 'name', { max: 100 })}, phone = ${str(b, 'phone', { max: 30 })}, lang = ${oneOf(b, 'lang', ['zh', 'ms', 'en'])} where id = ${u.id} returning *`;
    if (u.role === 'technician') {
      const [m] = await t<User[]>`update users set start_address = ${str(b, 'start_address', { opt: true })}, start_lat = ${coord(b, 'start_lat', 90)}, start_lng = ${coord(b, 'start_lng', 180)},
        end_address = ${str(b, 'end_address', { opt: true })}, end_lat = ${coord(b, 'end_lat', 90)}, end_lng = ${coord(b, 'end_lng', 180)} where id = ${u.id} returning *`;
      Object.assign(n, m);
    }
    await audit(t, c, 'profile_updated', 'user', u.id, { name: u.name, phone: u.phone }, { name: n.name, phone: n.phone });
    return publicUser(n);
  }));
});

// ───────── 管理员：账户管理 ─────────
export const users = new Hono();
users.use('/users/*', need('admin')); users.use('/users', need('admin'));

users.get('/users', async c => c.json(await db()`
  select u.id, u.email, u.role, u.status, u.name, u.phone, u.created_at, u.approved_at, u.preferred_plan, u.referral_code, u.share_bp, r.name referred_by_name,
    (select count(*)::int from units where owner_id = u.id) unit_count
  from users u left join users r on r.id = u.referred_by order by (u.status = 'pending') desc, u.created_at desc`));

users.post('/users/invite', async c => {
  const b = await body(c), role = oneOf(b, 'role', ['owner', 'technician', 'admin']);
  const mail = role === 'owner' && !b.email ? '' : email(b), name = str(b, 'name', { max: 100, opt: role === 'owner' });
  if (mail && (await db()`select 1 from users where lower(email) = ${mail}`).length) throw conflict('email_exists');
  const link = await tx(async t => {
    const l = await makeLink(t, 'invite', mail, { payload: { role, name }, by: me(c).id });
    await audit(t, c, 'user_invited', 'user', null, null, { email: mail, role, name });
    return l;
  });
  let emailed = false;
  if (mail && emailReady()) { try { await send({ to: mail, ...mails.invite(link) }); emailed = true; } catch { /* 显示链接给管理员自行传送 */ } }
  return c.json({ link, emailed });
});

users.post('/users/:id/status', async c => {
  const b = await body(c), status = oneOf(b, 'status', ['active', 'disabled']), reason = str(b, 'reason', { opt: true });
  const id = pid(c);
  if (id === me(c).id) throw bad('cannot_change_self');
  if (status === 'disabled' && !reason) throw bad('field_required', { field: 'reason' });
  await tx(async t => {
    const [u] = await t`select * from users where id = ${id} for update`;
    if (!u) throw notFound();
    await t`update users set status = ${status}, approved_at = coalesce(approved_at, ${status === 'active' ? new Date() : null}), approved_by = coalesce(approved_by, ${status === 'active' ? me(c).id : null}) where id = ${id}`;
    if (status === 'disabled') {
      await t`delete from sessions where user_id = ${id}`;
      await t`update email_tokens set used_at = now() where user_id = ${id} and used_at is null`;
    }
    await audit(t, c, u.status === 'pending' && status === 'active' ? 'user_approved' : 'user_status_changed', 'user', id, { status: u.status }, { status }, reason);
  });
  return c.json({ ok: true });
});

/** 师傅的分账比例。只影响之后提交的工单，已提交的照当时的比例。 */
users.patch('/users/:id/share', async c => {
  const b = await body(c), id = pid(c), share_bp = int(b, 'share_bp', 0, 10000), reason = str(b, 'reason');
  await tx(async t => {
    const [u] = await t`select * from users where id = ${id} and role = 'technician' for update`; if (!u) throw notFound();
    await t`update users set share_bp = ${share_bp} where id = ${id}`;
    await audit(t, c, 'share_changed', 'user', id, { share_bp: u.share_bp }, { name: u.name, share_bp }, reason);
  });
  return c.json({ ok: true });
});
users.post('/users/:id/reset-link', async c => {
  const id = pid(c);
  return c.json(await tx(async t => {
    const [u] = await t`select * from users where id = ${id} and status <> 'disabled'`;
    if (!u) throw notFound();
    const link = await makeLink(t, 'reset', u.email, { userId: id, by: me(c).id });
    await audit(t, c, 'reset_link_created', 'user', id);
    return { link };
  }));
});
