import { useEffect, useState } from 'react';
import { Field, Form, L, Load, api, go, parsePlace, planName, rm, setLang, setToken, state, useGet, useMe } from './lib.tsx';
import type { Lang } from './lib.tsx';

const In = ({ v, set, ...p }: any) => <input value={v} onChange={e => set(e.target.value)} {...p} />;
const mailProps = { type: 'email', autoComplete: 'username', inputMode: 'email', autoCapitalize: 'none', required: true };

export function Login({ done }: { done: (u: any) => void }) {
  const [e, setE] = useState(''), [p, setP] = useState('');
  return <div className="card"><h1 style={{ marginBottom: '1rem' }}>{L('登入', 'Log masuk', 'Log in')}</h1>
    <Form submit={L('登入', 'Log masuk', 'Log in')} onSubmit={async () => { const r = await api('POST', '/auth/login', { email: e, password: p }); setToken(r.token); done(r.user); }}>
      <Field label="Email"><In v={e} set={setE} {...mailProps} /></Field><Field label={L('密码', 'Kata laluan', 'Password')}><In v={p} set={setP} type="password" autoComplete="current-password" required /></Field></Form>
    <div className="row sp" style={{ marginTop: '.8rem' }}><a href="#/forgot">{L('忘记密码', 'Lupa kata laluan', 'Forgot password')}</a></div></div>;
}
function MailForm({ title, text, path, sent }: { title: string; text: string; path: string; sent: string }) {
  const [e, setE] = useState(''), [ok, setOk] = useState(false);
  return <div className="card"><h1 style={{ marginBottom: '.6rem' }}>{title}</h1>{ok ? <div className="note green">{sent}</div> : <Form submit={L('寄出链接', 'Hantar pautan', 'Send link')} onSubmit={async () => { await api('POST', path, { email: e }); setOk(true); }}><p className="mute">{text}</p><Field label="Email"><In v={e} set={setE} {...mailProps} /></Field></Form>}
    <p><a href="#/">{L('回到登入', 'Kembali ke log masuk', 'Back to log in')}</a></p></div>;
}
export const Forgot = () => <MailForm path="/auth/forgot" title={L('忘记密码', 'Lupa kata laluan', 'Forgot password')} text={L('我们会寄出重设链接，1 小时内有效，只能用一次。', 'Pautan sah 1 jam dan sekali guna.', 'We will send a reset link, valid for 1 hour and one use.')}
  sent={L('如果这个 Email 有账户，你会收到重设链接。', 'Jika akaun wujud, anda akan menerima pautan.', 'If this email has an account, you will receive a reset link.')} />;

export function SetPassword({ token, done }: { token: string; done: (u: any) => void }) {
  const [info, setInfo] = useState<any>(null), [err, setErr] = useState<any>(null), [plans] = useGet<any[]>('/public/plans');
  const [f, set] = useState({ email: '', password: '', name: '', phone: '', plan: 'M12', referral_code: '' }), s = (k: string) => (v: string) => set(x => ({ ...x, [k]: v }));
  useEffect(() => { setToken(null); api('POST', '/auth/link', { token }).then(i => { setInfo(i); s('name')(i.name); }, setErr); }, [token]);
  if (err) return <div className="card"><Load e={err} /><p>{L('请联络 ROOMA 管理员，重新索取链接。', 'Hubungi admin ROOMA untuk pautan baharu.', 'Contact the ROOMA admin for a new link.')}</p><a href="#/">{L('回到登入', 'Kembali ke log masuk', 'Back to log in')}</a></div>;
  if (!info) return <Load />;
  const isNew = info.purpose !== 'reset', owner = info.role === 'owner';
  return <div className="card"><h1>{isNew ? L('设定账户', 'Sediakan akaun', 'Set up account') : L('设定新密码', 'Kata laluan baharu', 'New password')}</h1><p className="mute">{info.email}</p>
    <Form submit={L('保存', 'Simpan', 'Save')} onSubmit={async () => { const r = await api('POST', '/auth/set-password', { token, ...f, lang: state.lang }); setToken(r.token); done(r.user); }}>
      {info.email ? <input type="hidden" autoComplete="username" value={info.email} readOnly /> : <Field label="Email" hint={L('以后用这个 Email 登入', 'Guna e-mel ini untuk log masuk', 'You will log in with this email')}><In v={f.email} set={s('email')} {...mailProps} /></Field>}
      <Field label={L('密码', 'Kata laluan', 'Password')} hint={L('最少 10 个字', 'Sekurang-kurangnya 10 aksara', 'At least 10 characters')}><In v={f.password} set={s('password')} type="password" autoComplete="new-password" minLength={10} required /></Field>
      {isNew && <><Field label={L('姓名', 'Nama', 'Name')}><In v={f.name} set={s('name')} autoComplete="name" required /></Field><Field label={L('电话', 'Telefon', 'Phone')}><In v={f.phone} set={s('phone')} type="tel" autoComplete="tel" required /></Field></>}
      {owner && <><div className="b sm">{L('配套（每单位）', 'Pelan (setiap unit)', 'Plan (per unit)')}</div><PlanPick plans={plans} v={f.plan} set={s('plan')} />
        <Field label={L('介绍码（可不填）', 'Kod rujukan (pilihan)', 'Referral code (optional)')}><In v={f.referral_code} set={s('referral_code')} autoCapitalize="characters" /></Field></>}
    </Form></div>;
}
export const PlanPick = ({ plans, v, set, noTrial }: { plans: any[] | null; v: string; set: (s: string) => void; noTrial?: boolean }) => <div style={{ margin: '.3rem 0 .8rem' }}>{plans?.filter(p => !(noTrial && p.trial)).map(p => <label className="plan" key={p.code}><input type="radio" name="plan" checked={v === p.code} onChange={() => set(p.code)} /><span className="grow"><b>{planName(p.code)}</b><br /><span className="mute sm">{p.billing === 'monthly' ? L(`每月收费，合约 ${p.months} 个月`, `Bayar bulanan, kontrak ${p.months} bulan`, `Billed monthly, ${p.months}-month contract`) : L(`一次付清，共 ${p.months} 个月`, `Bayar sekali untuk ${p.months} bulan`, `One payment for ${p.months} months`)}</span></span><b className="num">{p.billing === 'monthly' ? <>{rm(p.monthly_sen)}<span className="mute sm">／{L('月', 'bulan', 'month')}</span></> : rm(p.total_sen)}</b></label>)}
  <small className="mute">{L('价格是每个单位计算。会员享有优惠维修价，维修工钱和材料另计。提前退出不退已付的会员费。', 'Harga setiap unit. Upah dan bahan pembaikan berasingan. Yuran yang dibayar tidak dipulangkan.', 'Priced per unit. Members get our repair rates; labour and materials are billed separately. Fees already paid are not refunded.')}</small></div>;

export const Pending = ({ me, reload }: any) => <div className="card"><h1>{L('等待审核', 'Menunggu kelulusan', 'Awaiting approval')}</h1><p>{L('注册已完成。管理员批准后就可以使用。', 'Pendaftaran selesai. Boleh digunakan selepas admin meluluskan.', 'You are signed up. You can start once the admin approves your account.')}</p><p className="mute">{me.email}</p><div className="row"><button className="btn" onClick={reload}>{L('查看是否已批准', 'Semak kelulusan', 'Check approval')}</button><button className="link" onClick={() => logout(reload)}>{L('登出', 'Log keluar', 'Log out')}</button></div></div>;
export const logout = async (reload: () => void) => { await api('POST', '/auth/logout').catch(() => {}); setToken(null); go('/'); reload(); };

export function PlaceIn({ addr, setAddr, pos, setPos, label }: { addr: string; setAddr: (s: string) => void; pos: any; setPos: (p: any) => void; label: string }) {
  const [t, set] = useState(pos ? `${pos.lat}, ${pos.lng}` : ''), bad = !!t && !parsePlace(t);
  return <><Field label={label}><input value={addr} onChange={e => setAddr(e.target.value)} /></Field><MapIn t={t} set={x => { set(x); setPos(parsePlace(x)); }} bad={bad} /></>;
}
export const MapIn = ({ t, set, bad }: { t: string; set: (s: string) => void; bad: boolean }) => <Field label={L('地图位置（可不填）', 'Lokasi peta (pilihan)', 'Map position (optional)')} hint={bad ? L('读不到座标。短链接不行，请在 Google Maps 长按地点，复制座标贴上。', 'Koordinat tidak dapat dibaca. Tekan lama di Google Maps dan salin koordinat.', 'Cannot read coordinates. Long-press the place in Google Maps and paste its coordinates.') : L('贴上座标，例如 1.4655, 103.7578。用来建议路线次序。', 'Tampal koordinat, cth. 1.4655, 103.7578. Untuk cadangan laluan.', 'Paste coordinates, e.g. 1.4655, 103.7578. Used to suggest the route order.')}><input value={t} onChange={e => set(e.target.value)} aria-invalid={bad} /></Field>;

export function Account({ refresh }: { refresh: () => void }) {
  const { me, reload, toast } = useMe(), [f, set] = useState({ ...me }), s = (k: string) => (v: any) => set((x: any) => ({ ...x, [k]: v }));
  const pos = (k: string) => (f[k + '_lat'] != null ? { lat: f[k + '_lat'], lng: f[k + '_lng'] } : null), setPos = (k: string) => (p: any) => set((x: any) => ({ ...x, [k + '_lat']: p?.lat ?? null, [k + '_lng']: p?.lng ?? null }));
  return <><div className="head"><h1>{L('我的账户', 'Akaun saya', 'My account')}</h1></div><div className="two"><div className="card"><Form submit={L('保存', 'Simpan', 'Save')} onSubmit={async () => { await api('PATCH', '/me', f); setLang(f.lang as Lang); reload(); refresh(); toast(L('已保存', 'Disimpan', 'Saved')); }}>
    <p className="mute">{me.email}</p><Field label={L('姓名', 'Nama', 'Name')}><In v={f.name} set={s('name')} required /></Field><Field label={L('电话', 'Telefon', 'Phone')}><In v={f.phone} set={s('phone')} type="tel" required /></Field>
    <Field label={L('语言', 'Bahasa', 'Language')}><select value={f.lang} onChange={e => s('lang')(e.target.value)}><option value="zh">中文</option><option value="ms">Bahasa Melayu</option><option value="en">English</option></select></Field>
    {me.role === 'technician' && <><h2>{L('平时的出发地和结束地', 'Lokasi mula dan tamat biasa', 'Usual start and end places')}</h2><PlaceIn label={L('出发地', 'Mula', 'Start')} addr={f.start_address} setAddr={s('start_address')} pos={pos('start')} setPos={setPos('start')} /><PlaceIn label={L('结束地', 'Tamat', 'End')} addr={f.end_address} setAddr={s('end_address')} pos={pos('end')} setPos={setPos('end')} /></>}
  </Form></div><div className="card"><h2>{L('登入', 'Log masuk', 'Sign-in')}</h2>
    <p><a href="#/forgot" onClick={e => { e.preventDefault(); logout(reload).then(() => go('/forgot')); }}>{L('登出并重设密码', 'Log keluar dan tetap semula kata laluan', 'Log out and reset password')}</a></p><button className="btn" onClick={() => logout(reload)}>{L('登出', 'Log keluar', 'Log out')}</button></div></div></>;
}
