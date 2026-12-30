import { useEffect, useState } from 'react';
import { Field, Form, L, Load, api, go, parsePlace, planName, rm, setLang, setToken, state, theme, useGet, useMe } from './lib.tsx';
import type { Lang } from './lib.tsx';

const In = ({ v, set, ...p }: any) => <input value={v} onChange={e => set(e.target.value)} {...p} />;
const mailProps = { type: 'email', autoComplete: 'username', inputMode: 'email', autoCapitalize: 'none', required: true };

export function Login({ done }: { done: (u: any) => void }) {
  const [e, setE] = useState(''), [p, setP] = useState('');
  return <div className="card"><h1 style={{ marginBottom: '1rem' }}>{L('登入', 'Log masuk', 'Log in')}</h1>
    <Form submit={L('登入', 'Log masuk', 'Log in')} onSubmit={async () => { const r = await api('POST', '/auth/login', { email: e, password: p }); setToken(r.token); done(r.user); }}>
      <Field label="Email"><In v={e} set={setE} {...mailProps} /></Field><Field label={L('密碼', 'Kata laluan', 'Password')}><In v={p} set={setP} type="password" autoComplete="current-password" required /></Field></Form>
    <div className="row sp" style={{ marginTop: '.8rem' }}><a href="#/forgot">{L('忘記密碼', 'Lupa kata laluan', 'Forgot password')}</a><a href="#/register">{L('屋主註冊', 'Daftar pemilik', 'Owner sign-up')}</a></div></div>;
}
function MailForm({ title, text, path, sent }: { title: string; text: string; path: string; sent: string }) {
  const [e, setE] = useState(''), [ok, setOk] = useState(false);
  return <div className="card"><h1 style={{ marginBottom: '.6rem' }}>{title}</h1>{ok ? <div className="note green">{sent}</div> : <Form submit={L('寄出連結', 'Hantar pautan', 'Send link')} onSubmit={async () => { await api('POST', path, { email: e }); setOk(true); }}><p className="mute">{text}</p><Field label="Email"><In v={e} set={setE} {...mailProps} /></Field></Form>}
    <p><a href="#/">{L('回到登入', 'Kembali ke log masuk', 'Back to log in')}</a></p></div>;
}
export const Register = () => <MailForm path="/auth/register" title={L('屋主註冊', 'Daftar pemilik', 'Owner sign-up')} text={L('先驗證 Email，再設定密碼和配套。', 'Sahkan e-mel dahulu, kemudian tetapkan kata laluan dan pelan.', 'Verify your email first, then set a password and plan.')}
  sent={L('請檢查 Email，按信內連結繼續。如果這個 Email 已有帳戶，信內會是找回密碼的連結。', 'Semak e-mel anda dan tekan pautan. Jika akaun sudah wujud, pautan itu untuk tetapan semula kata laluan.', 'Check your email and open the link. If you already have an account, the link will reset your password.')} />;
export const Forgot = () => <MailForm path="/auth/forgot" title={L('忘記密碼', 'Lupa kata laluan', 'Forgot password')} text={L('我們會寄出重設連結，1 小時內有效，只能用一次。', 'Pautan sah 1 jam dan sekali guna.', 'We will send a reset link, valid for 1 hour and one use.')}
  sent={L('如果這個 Email 有帳戶，你會收到重設連結。', 'Jika akaun wujud, anda akan menerima pautan.', 'If this email has an account, you will receive a reset link.')} />;

export function SetPassword({ token, done }: { token: string; done: (u: any) => void }) {
  const [info, setInfo] = useState<any>(null), [err, setErr] = useState<any>(null), [plans] = useGet<any[]>('/public/plans');
  const [f, set] = useState({ password: '', name: '', phone: '', plan: 'M12', referral_code: '' }), s = (k: string) => (v: string) => set(x => ({ ...x, [k]: v }));
  useEffect(() => { setToken(null); api('POST', '/auth/link', { token }).then(i => { setInfo(i); s('name')(i.name); }, setErr); }, [token]);
  if (err) return <div className="card"><Load e={err} /><a href="#/forgot">{L('重新索取連結', 'Minta pautan baharu', 'Request a new link')}</a></div>;
  if (!info) return <Load />;
  const isNew = info.purpose !== 'reset', owner = info.purpose === 'verify';
  return <div className="card"><h1>{isNew ? L('設定帳戶', 'Sediakan akaun', 'Set up account') : L('設定新密碼', 'Kata laluan baharu', 'New password')}</h1><p className="mute">{info.email}</p>
    <Form submit={L('儲存', 'Simpan', 'Save')} onSubmit={async () => { const r = await api('POST', '/auth/set-password', { token, ...f, lang: state.lang }); setToken(r.token); done(r.user); }}>
      <input type="hidden" autoComplete="username" value={info.email} readOnly />
      <Field label={L('密碼', 'Kata laluan', 'Password')} hint={L('最少 10 個字符', 'Sekurang-kurangnya 10 aksara', 'At least 10 characters')}><In v={f.password} set={s('password')} type="password" autoComplete="new-password" minLength={10} required /></Field>
      {isNew && <><Field label={L('姓名', 'Nama', 'Name')}><In v={f.name} set={s('name')} autoComplete="name" required /></Field><Field label={L('電話', 'Telefon', 'Phone')}><In v={f.phone} set={s('phone')} type="tel" autoComplete="tel" required /></Field></>}
      {owner && <><div className="b sm">{L('配套（每單位）', 'Pelan (setiap unit)', 'Plan (per unit)')}</div><PlanPick plans={plans} v={f.plan} set={s('plan')} />
        <Field label={L('介紹碼（可不填）', 'Kod rujukan (pilihan)', 'Referral code (optional)')}><In v={f.referral_code} set={s('referral_code')} autoCapitalize="characters" /></Field></>}
    </Form></div>;
}
export const PlanPick = ({ plans, v, set }: { plans: any[] | null; v: string; set: (s: string) => void }) => <div style={{ margin: '.3rem 0 .8rem' }}>{plans?.map(p => <label className="plan" key={p.code}><input type="radio" name="plan" checked={v === p.code} onChange={() => set(p.code)} /><span className="grow"><b>{planName(p.code)}</b><br /><span className="mute sm">{rm(p.monthly_sen)}／{L('月', 'bulan', 'month')}</span></span><b className="num">{rm(p.total_sen)}</b></label>)}
  <small className="mute">{L('一次付清。不包括維修工錢和材料。提前退出不退會員費。', 'Bayaran penuh. Tidak termasuk upah dan bahan. Tiada bayaran balik jika berhenti awal.', 'Paid in full. Repairs and materials are extra. No refund for leaving early.')}</small></div>;

export const Pending = ({ me, reload }: any) => <div className="card"><h1>{L('等待審核', 'Menunggu kelulusan', 'Awaiting approval')}</h1><p>{L('註冊已完成。管理員批准後就可以使用。', 'Pendaftaran selesai. Boleh digunakan selepas admin meluluskan.', 'You are signed up. You can start once the admin approves your account.')}</p><p className="mute">{me.email}</p><div className="row"><button className="btn" onClick={reload}>{L('查看是否已批准', 'Semak kelulusan', 'Check approval')}</button><button className="link" onClick={() => logout(reload)}>{L('登出', 'Log keluar', 'Log out')}</button></div></div>;
const logout = async (reload: () => void) => { await api('POST', '/auth/logout').catch(() => {}); setToken(null); go('/'); reload(); };

export function PlaceIn({ addr, setAddr, pos, setPos, label }: { addr: string; setAddr: (s: string) => void; pos: any; setPos: (p: any) => void; label: string }) {
  const [t, set] = useState(pos ? `${pos.lat}, ${pos.lng}` : ''), bad = !!t && !parsePlace(t);
  return <><Field label={label}><input value={addr} onChange={e => setAddr(e.target.value)} /></Field><MapIn t={t} set={x => { set(x); setPos(parsePlace(x)); }} bad={bad} /></>;
}
export const MapIn = ({ t, set, bad }: { t: string; set: (s: string) => void; bad: boolean }) => <Field label={L('地圖位置（可不填）', 'Lokasi peta (pilihan)', 'Map position (optional)')} hint={bad ? L('讀不到座標。短連結不行，請在 Google Maps 長按地點，複製座標貼上。', 'Koordinat tidak dapat dibaca. Tekan lama di Google Maps dan salin koordinat.', 'Cannot read coordinates. Long-press the place in Google Maps and paste its coordinates.') : L('貼上座標，例如 1.4655, 103.7578。用來建議路線次序。', 'Tampal koordinat, cth. 1.4655, 103.7578. Untuk cadangan laluan.', 'Paste coordinates, e.g. 1.4655, 103.7578. Used to suggest the route order.')}><input value={t} onChange={e => set(e.target.value)} aria-invalid={bad} /></Field>;

export function Account({ refresh }: { refresh: () => void }) {
  const { me, reload, toast } = useMe(), [f, set] = useState({ ...me }), s = (k: string) => (v: any) => set((x: any) => ({ ...x, [k]: v })), [th, setTh] = useState(theme.get());
  const pos = (k: string) => (f[k + '_lat'] != null ? { lat: f[k + '_lat'], lng: f[k + '_lng'] } : null), setPos = (k: string) => (p: any) => set((x: any) => ({ ...x, [k + '_lat']: p?.lat ?? null, [k + '_lng']: p?.lng ?? null }));
  return <><div className="head"><h1>{L('我的帳戶', 'Akaun saya', 'My account')}</h1></div><div className="two"><div className="card"><Form submit={L('儲存', 'Simpan', 'Save')} onSubmit={async () => { await api('PATCH', '/me', f); setLang(f.lang as Lang); reload(); refresh(); toast(L('已儲存', 'Disimpan', 'Saved')); }}>
    <p className="mute">{me.email}</p><Field label={L('姓名', 'Nama', 'Name')}><In v={f.name} set={s('name')} required /></Field><Field label={L('電話', 'Telefon', 'Phone')}><In v={f.phone} set={s('phone')} type="tel" required /></Field>
    <Field label={L('語言', 'Bahasa', 'Language')}><select value={f.lang} onChange={e => s('lang')(e.target.value)}><option value="zh">中文</option><option value="ms">Bahasa Melayu</option><option value="en">English</option></select></Field>
    {me.role === 'technician' && <><h2>{L('平時的出發地和結束地', 'Lokasi mula dan tamat biasa', 'Usual start and end places')}</h2><PlaceIn label={L('出發地', 'Mula', 'Start')} addr={f.start_address} setAddr={s('start_address')} pos={pos('start')} setPos={setPos('start')} /><PlaceIn label={L('結束地', 'Tamat', 'End')} addr={f.end_address} setAddr={s('end_address')} pos={pos('end')} setPos={setPos('end')} /></>}
  </Form></div><div className="card"><h2>{L('畫面', 'Paparan', 'Display')}</h2><div className="seg">{['light', 'dark'].map(t => <button key={t} className={th === t ? 'on' : ''} onClick={() => { theme.set(t); setTh(t); }}>{t === 'light' ? L('淺色', 'Cerah', 'Light') : L('深色', 'Gelap', 'Dark')}</button>)}</div>
    <p><a href="#/forgot" onClick={e => { e.preventDefault(); logout(reload).then(() => go('/forgot')); }}>{L('登出並重設密碼', 'Log keluar dan tetap semula kata laluan', 'Log out and reset password')}</a></p><button className="btn" onClick={() => logout(reload)}>{L('登出', 'Log keluar', 'Log out')}</button></div></div></>;
}
