import { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import { Ctx, Err, L, Load, api, go, onLogout, setLang, setToken, state, theme } from './lib.tsx';
import type { Lang } from './lib.tsx';
import { Account, Forgot, Login, Pending, Register, SetPassword } from './auth.tsx';
import { Home } from './home.tsx';
import { NewTicket, Pool, TicketList, TicketPage } from './tickets.tsx';
import { NewUnit, Rewards, Units } from './units.tsx';
import { BillList, BillPage, Report } from './bills.tsx';
import { Dispatch, MyDay } from './dispatch.tsx';
import { Audit, Backups, Finance, Prices, Users } from './admin.tsx';

const NAV = (role: string): [string, string][] => role === 'owner' ? [
  ['', L('首頁', 'Utama', 'Home')], ['units', L('我的單位', 'Unit saya', 'My units')], ['tickets', L('維修', 'Pembaikan', 'Repairs')], ['bills', L('帳單', 'Bil', 'Bills')],
  ['report', L('每月報告', 'Laporan bulanan', 'Monthly report')], ['rewards', L('介紹獎勵', 'Ganjaran rujukan', 'Referral rewards')], ['account', L('我的帳戶', 'Akaun saya', 'My account')]]
  : role === 'technician' ? [['', L('首頁', 'Utama', 'Home')], ['day', L('行程', 'Jadual', 'Route')], ['pool', L('可接工單', 'Kerja terbuka', 'Open jobs')], ['tickets', L('我的工單', 'Kerja saya', 'My jobs')], ['account', L('我的帳戶', 'Akaun saya', 'My account')]]
  : [['', L('首頁', 'Utama', 'Home')], ['tickets', L('工單', 'Kerja', 'Tickets')], ['dispatch', L('派工行程', 'Jadual kerja', 'Dispatch')], ['bills', L('帳單', 'Bil', 'Bills')], ['units', L('房屋', 'Unit', 'Units')], ['users', L('帳戶', 'Akaun', 'Accounts')],
    ['finance', L('收支', 'Kewangan', 'Finance')], ['report', L('屋主月報', 'Laporan pemilik', 'Owner reports')], ['prices', L('價目和設定', 'Harga & tetapan', 'Prices & settings')], ['rewards', L('介紹獎勵', 'Ganjaran', 'Referrals')], ['backups', L('備份還原', 'Sandaran', 'Backups')], ['audit', L('操作紀錄', 'Log aktiviti', 'Activity log')], ['account', L('我的帳戶', 'Akaun saya', 'My account')]];

function App() {
  const [me, setMe] = useState<any>(null), [err, setErr] = useState<any>(null), [hash, setHash] = useState(location.hash), [msg, setMsg] = useState(''), [, tick] = useState(0), [more, setMore] = useState(false);
  const reload = useCallback(() => { if (!state.token) { setMe(false); return; } setErr(null); api('GET', '/me').then(setMe, (e: Err) => (state.token ? setErr(e) : setMe(false))); }, []);
  useEffect(() => { onLogout.fn = () => setMe(false); reload(); const f = () => { setHash(location.hash); setMore(false); scrollTo(0, 0); }; addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  const toast = useCallback((s: string) => { setMsg(s); setTimeout(() => setMsg(x => (x === s ? '' : x)), 4500); }, []);
  const [path, qs] = hash.replace(/^#\/?/, '').split('?'), [page, id, sub] = path.split('/'), q = new URLSearchParams(qs);
  const pick = <div className="row noprint" style={{ justifyContent: 'center', marginTop: '1rem' }}>{(['zh', 'ms', 'en'] as Lang[]).map(l => <button key={l} className={'btn sm' + (state.lang === l ? ' pri' : '')} onClick={() => { setLang(l); tick(n => n + 1); }}>{{ zh: '中文', ms: 'Melayu', en: 'English' }[l]}</button>)}</div>;
  let view;
  if (page === 'set-password') view = <SetPassword token={q.get('token') ?? ''} done={u => { setMe(u); go('/'); }} />;
  else if (err) return <div className="auth"><Load e={err} /><button className="btn pri" onClick={reload}>{L('再試', 'Cuba lagi', 'Try again')}</button></div>;
  else if (me === null) return <div className="auth"><Load /></div>;
  else if (!me) view = page === 'register' ? <Register /> : page === 'forgot' ? <Forgot /> : <Login done={u => { setMe(u); setLang(u.lang); }} />;
  else if (me.status === 'pending') view = <Pending me={me} reload={reload} />;
  const ctx = { me, reload, toast };
  if (view) return <Ctx.Provider value={ctx}><div className="auth"><p className="brand" style={{ textAlign: 'center', fontSize: '1.4rem', padding: 0 }}>ROOMA MANAGE</p>{view}{pick}</div></Ctx.Provider>;

  const role = me.role, nav = NAV(role), a = role === 'admin', o = role === 'owner', t = role === 'technician';
  const body = !page ? <Home /> : page === 'tickets' ? (id === 'new' && !t ? <NewTicket unit={q.get('unit')} root={q.get('warranty')} /> : id ? <TicketPage id={id} key={id} /> : <TicketList init={q.get('s')} />)
    : page === 'account' ? <Account refresh={() => tick(n => n + 1)} />
    : page === 'pool' && t ? <Pool /> : page === 'day' && t ? <MyDay /> : page === 'dispatch' && a ? <Dispatch />
    : page === 'units' && !t ? (id === 'new' ? <NewUnit /> : <Units />) : page === 'bills' && !t ? (id ? <BillPage id={id} key={id} /> : <BillList init={q.get('s')} />)
    : page === 'report' && !t ? <Report /> : page === 'rewards' && !t ? <Rewards /> : page === 'users' && a ? <Users /> : page === 'finance' && a ? <Finance /> : page === 'prices' && a ? <Prices /> : page === 'backups' && a ? <Backups /> : page === 'audit' && a ? <Audit /> : <Home />;
  const tabs = nav.slice(0, nav.length > 5 ? 4 : 5), links = (xs: [string, string][]) => xs.map(([k, n]) => <a key={k} href={'#/' + k} className={(page || '') === k ? 'on' : ''} aria-current={(page || '') === k ? 'page' : undefined}>{n}</a>);
  return <Ctx.Provider value={ctx}><div className="shell"><nav className="side"><div className="brand">ROOMA MANAGE</div>{links(nav)}<div className="mute sm" style={{ marginTop: 'auto', padding: '1rem .7rem 0' }}>{me.name}</div></nav><main key={state.lang}>{body}</main></div>
    <nav className="tabs">{links(tabs)}{nav.length > 5 && <button className={more || !tabs.some(x => x[0] === (page || '')) ? 'on' : ''} onClick={() => setMore(!more)}>{L('更多', 'Lagi', 'More')}</button>}</nav>
    {more && <div className="sheet card" style={{ position: 'fixed', inset: 'auto .6rem calc(72px + env(safe-area-inset-bottom))', zIndex: 19, boxShadow: '0 0 0 100vmax #0007', maxHeight: '70dvh', overflow: 'auto' }}>{links(nav.slice(4))}</div>}
    {msg && <div className="toast" role="status">{msg}</div>}</Ctx.Provider>;
}
setLang(state.lang); document.documentElement.dataset.theme = theme.get();
createRoot(document.getElementById('root')!).render(<App />);
