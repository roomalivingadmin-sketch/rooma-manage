import { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import { Ctx, Err, L, Load, api, go, onLogout, setLang, setToken, state, theme } from './lib.tsx';
import type { Lang } from './lib.tsx';
import { Account, Forgot, Login, Pending, SetPassword, logout } from './auth.tsx';
import { Home } from './home.tsx';
import { NewTicket, TicketList, TicketPage } from './tickets.tsx';
import { NewUnit, Rewards, Units } from './units.tsx';
import { BillList, BillPage, Report } from './bills.tsx';
import { Dispatch, MyDay } from './dispatch.tsx';
import { BillDoc } from './docs.tsx';
import { Bank, NewsPage, Reminders } from './office.tsx';
import { NewInspection } from './inspect.tsx';
import { Wages, Zones, Audit, Backups, Finance, Prices, Users } from './admin.tsx';

const NAV = (role: string): [string, string][] => role === 'owner' ? [
  ['', L('首页', 'Utama', 'Home')], ['units', L('我的单位', 'Unit saya', 'My units')], ['tickets', L('维修', 'Pembaikan', 'Repairs')], ['bills', L('账单', 'Bil', 'Bills')],
  ['report', L('每月报告', 'Laporan bulanan', 'Monthly report')], ['news', L('公告', 'Notis', 'Notices')], ['rewards', L('介绍奖励', 'Ganjaran rujukan', 'Referral rewards')], ['account', L('我的账户', 'Akaun saya', 'My account')]]
  : role === 'technician' ? [['', L('首页', 'Utama', 'Home')], ['day', L('行程', 'Jadual', 'Route')], ['tickets', L('我的工单', 'Kerja saya', 'My jobs')], ['income', L('我的收入', 'Pendapatan', 'My income')], ['account', L('我的账户', 'Akaun saya', 'My account')]]
  : [['', L('首页', 'Utama', 'Home')], ['tickets', L('工单', 'Kerja', 'Tickets')], ['dispatch', L('派工行程', 'Jadual kerja', 'Dispatch')], ['bills', L('账单', 'Bil', 'Bills')], ['units', L('房屋', 'Unit', 'Units')], ['users', L('账户', 'Akaun', 'Accounts')],
    ['zones', L('地区路线', 'Laluan zon', 'Zones')], ['reminders', L('到期提醒', 'Peringatan', 'Reminders')], ['news', L('公告', 'Notis', 'Notices')], ['wages', L('工钱明细', 'Rekod upah', 'Labour records')], ['finance', L('收支', 'Kewangan', 'Finance')], ['bank', L('对账', 'Penyata bank', 'Reconcile')], ['report', L('屋主月报', 'Laporan pemilik', 'Owner reports')], ['prices', L('价目和设定', 'Harga & tetapan', 'Prices & settings')], ['rewards', L('介绍奖励', 'Ganjaran', 'Referrals')], ['backups', L('备份还原', 'Sandaran', 'Backups')], ['audit', L('操作纪录', 'Log aktiviti', 'Activity log')], ['account', L('我的账户', 'Akaun saya', 'My account')]];

// 电脑左边菜单的分组（手机按「更多」从左边滑出同一份）
const GROUPS = (): [string, string[]][] => [[L('日常', 'Harian', 'Daily'), ['', 'tickets', 'dispatch', 'zones', 'reminders', 'news']], [L('账目', 'Akaun', 'Money'), ['bills', 'wages', 'finance', 'bank', 'report']], [L('资料', 'Data', 'Records'), ['units', 'users', 'prices', 'rewards']], [L('系统', 'Sistem', 'System'), ['backups', 'audit', 'account']]];

function App() {
  const [me, setMe] = useState<any>(null), [err, setErr] = useState<any>(null), [hash, setHash] = useState(location.hash), [msg, setMsg] = useState(''), [, tick] = useState(0), [more, setMore] = useState(false);
  const reload = useCallback(() => { if (!state.token) { setMe(false); return; } setErr(null); api('GET', '/me').then(setMe, (e: Err) => (state.token ? setErr(e) : setMe(false))); }, []);
  useEffect(() => { onLogout.fn = () => setMe(false); reload(); const f = () => { setHash(location.hash); setMore(false); scrollTo(0, 0); }; addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  const toast = useCallback((s: string) => { setMsg(s); setTimeout(() => setMsg(x => (x === s ? '' : x)), 4500); }, []);
  const [path, qs] = hash.replace(/^#\/?/, '').split('?'), [page, id, sub] = path.split('/'), q = new URLSearchParams(qs);
  const dark = theme.get() === 'dark';
  const swap = (l: Lang) => { setLang(l); tick(n => n + 1); if (me?.id) { setMe({ ...me, lang: l }); api('PATCH', '/me', { ...me, lang: l }).catch(() => {}); } };
  const pick = <div className="hr noprint"><div className="lang" role="group" aria-label="Language">{(['zh', 'en'] as Lang[]).map(l => <button key={l} aria-pressed={state.lang === l} className={state.lang === l ? 'on' : ''} onClick={() => swap(l)}>{l === 'zh' ? '中文' : 'EN'}</button>)}</div>
    <button className="sun" title={dark ? L('改用亮色', 'Mod cerah', 'Switch to light') : L('改用暗色', 'Mod gelap', 'Switch to dark')} aria-label={dark ? L('改用亮色', 'Mod cerah', 'Switch to light') : L('改用暗色', 'Mod gelap', 'Switch to dark')} onClick={() => { theme.set(dark ? 'light' : 'dark'); tick(n => n + 1); }}>{dark ? '☀️' : '🌙'}</button></div>;
  let view;
  if (page === 'set-password') view = <SetPassword token={q.get('token') ?? ''} done={u => { setMe(u); go('/'); }} />;
  else if (err) return <div className="auth"><Load e={err} /><button className="btn pri" onClick={reload}>{L('再试', 'Cuba lagi', 'Try again')}</button></div>;
  else if (me === null) return <div className="auth"><Load /></div>;
  else if (!me) view = page === 'forgot' ? <Forgot /> : <Login done={u => { setMe(u); setLang(u.lang); }} />;
  else if (me.status === 'pending') view = <Pending me={me} reload={reload} />;
  const ctx = { me, reload, toast };
  if (view) return <Ctx.Provider value={ctx}><div className="authtop">{pick}</div><div className="auth"><div className="authlogo"><img src="./logo.png" alt="ROOMA" /><p>{L('维修管理系统', 'Sistem Pembaikan', 'Repair Management')}</p></div>{view}</div></Ctx.Provider>;

  const role = me.role, nav = NAV(role), a = role === 'admin', o = role === 'owner', t = role === 'technician';
  const body = !page ? <Home /> : page === 'tickets' ? (id === 'inspect' && !t ? <NewInspection unit={q.get('unit')} /> : id === 'new' && !t ? <NewTicket unit={q.get('unit')} root={q.get('warranty')} /> : id ? <TicketPage id={id} key={id} /> : <TicketList init={q.get('s')} />)
    : page === 'account' ? <Account refresh={() => tick(n => n + 1)} />
    : page === 'day' && t ? <MyDay /> : page === 'dispatch' && a ? <Dispatch />
    : page === 'units' && !t ? (id === 'new' ? <NewUnit /> : <Units />) : page === 'bills' && !t ? (id ? <BillPage id={id} key={id} /> : <BillList init={q.get('s')} />)
    : page === 'doc' && !t && id ? <BillDoc id={id} pay={sub || null} key={hash} /> : page === 'news' && !t ? <NewsPage /> : page === 'reminders' && a ? <Reminders /> : page === 'zones' && a ? <Zones /> : (page === 'income' && t) || (page === 'wages' && a) ? <Wages /> : page === 'bank' && a ? <Bank /> : page === 'report' && !t ? <Report /> : page === 'rewards' && !t ? <Rewards /> : page === 'users' && a ? <Users /> : page === 'finance' && a ? <Finance /> : page === 'prices' && a ? <Prices /> : page === 'backups' && a ? <Backups /> : page === 'audit' && a ? <Audit /> : <Home />;
  const tabs = nav.slice(0, nav.length > 5 ? 4 : 3), links = (xs: [string, string][]) => xs.map(([k, n]) => <a key={k} href={'#/' + k} className={(page || '') === k ? 'on' : ''} aria-current={(page || '') === k ? 'page' : undefined}>{n}</a>);
  const out = <button className="btn sm out" onClick={() => logout(reload)}>{L('登出', 'Log keluar', 'Log out')}</button>;
  const side = a ? GROUPS().map(([g, ks]) => <div key={g}><small>{g}</small>{links(ks.map(k => nav.find(x => x[0] === k)!))}</div>) : links(nav);
  return <Ctx.Provider value={ctx}><div className="shell"><header className="topbar noprint"><a className="logo" href="#/"><img src="./logo.png" alt="ROOMA" /></a><nav className="menu">{side}</nav><div className="who noprint"><span className="mute sm">{me.name}</span>{out}</div>{pick}</header><main key={state.lang}>{body}</main></div>
    <nav className="tabs">{links(tabs)}<button className={more || !tabs.some(x => x[0] === (page || '')) ? 'on' : ''} onClick={() => setMore(!more)}>{L('更多', 'Lagi', 'More')}</button></nav>
    {more && <div className="shade" onClick={() => setMore(false)}><nav className="drawer" onClick={e => e.stopPropagation()}><div className="row sp"><b>{L('全部功能', 'Semua', 'All pages')}</b><button className="btn sm" onClick={() => setMore(false)}>{L('关闭', 'Tutup', 'Close')}</button></div>{side}<div className="who"><span className="mute sm">{me.name}</span>{out}</div></nav></div>}
    {msg && <div className="toast" role="status">{msg}</div>}</Ctx.Provider>;
}
setLang(state.lang); document.documentElement.dataset.theme = theme.get();
createRoot(document.getElementById('root')!).render(<App />);
