import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';

// ───────── 语言 ─────────
export type Lang = 'zh' | 'ms' | 'en';
const mem: Record<string, string> = {};
export const keep = { get: (k: string) => { try { return localStorage.getItem(k); } catch { return mem[k] ?? null; } }, set: (k: string, v: string | null) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { v == null ? delete mem[k] : (mem[k] = v); } } };
export const state = { lang: (keep.get('rm-lang') as Lang) || 'zh', token: keep.get('rm-session') };
/** L(中文, 马来文, 英文) */
export const L = (zh: string, ms: string, en: string) => (state.lang === 'zh' ? zh : state.lang === 'ms' ? ms : en);
export const setLang = (l: Lang) => { state.lang = l; keep.set('rm-lang', l); document.documentElement.lang = l === 'zh' ? 'zh-Hans' : l; };
export const theme = { get: () => keep.get('rm-theme') ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'), set: (t: string) => { keep.set('rm-theme', t); document.documentElement.dataset.theme = t; } };

// ───────── API ─────────
const BASE = (window as any).ROOMA_API || '/api';
export class Err extends Error { constructor(public code: string, public info: any = {}) { super(code); } }
export const onLogout = { fn: () => {} };
export async function raw(method: string, path: string, body?: any): Promise<Response> {
  const bin = body instanceof Blob;
  let r: Response;
  try { r = await fetch(BASE + path, { method, headers: { ...(state.token ? { authorization: 'Bearer ' + state.token } : {}), ...(body && !bin ? { 'content-type': 'application/json' } : {}) }, body: body ? (bin ? body : JSON.stringify(body)) : undefined }); }
  catch { throw new Err('network'); }
  if (!r.ok) { const j = await r.json().catch(() => ({})); if (r.status === 401 && state.token) { setToken(null); onLogout.fn(); } throw new Err(j.error ?? 'server_error', j); }
  return r;
}
export const api = async (method: string, path: string, body?: any) => (await raw(method, path, body)).json();
export const setToken = (t: string | null) => { state.token = t; keep.set('rm-session', t); };

export const errText = (e: any): string => {
  const i = e?.info ?? {}, m: Record<string, string> = {
    network: L('连不上网络，请再试。', 'Tiada sambungan. Cuba lagi.', 'No connection. Try again.'),
    login_failed: L('电话号码或密码不正确。', 'Nombor telefon atau kata laluan salah.', 'Wrong phone number or password.'),
    login_required: L('请重新登入。', 'Sila log masuk semula.', 'Please log in again.'),
    account_disabled: L('账户已停用，请联络管理员。', 'Akaun dinyahaktifkan. Hubungi admin.', 'Account disabled. Contact the admin.'),
    account_pending: L('账户还在等待审核。', 'Akaun menunggu kelulusan.', 'Account is awaiting approval.'),
    too_many_attempts: L('尝试太多次，请等 15 分钟至 1 小时后再试。', 'Terlalu banyak cubaan. Cuba lagi kemudian.', 'Too many attempts. Try again later.'),
    link_invalid: L('链接已用过或过期，请重新索取。', 'Pautan telah digunakan atau tamat tempoh. Minta yang baharu.', 'This link was used or has expired. Request a new one.'),
    password_weak: L('密码最少 10 个字。', 'Kata laluan mesti sekurang-kurangnya 10 aksara.', 'Password needs at least 10 characters.'),
    password_wrong: L('你的密码不正确。', 'Kata laluan anda salah.', 'Your password is wrong.'),
    referral_not_found: L('找不到这个介绍码。请检查，或留空。', 'Kod rujukan tidak dijumpai. Semak atau kosongkan.', 'Referral code not found. Check it or leave it blank.'),
    phone_exists: L('这个电话号码已有账户，请直接登入，或向 ROOMA 索取密码重设链接。', 'Nombor ini sudah ada akaun. Log masuk atau minta pautan tetapan semula.', 'This phone number already has an account. Log in, or ask ROOMA for a reset link.'), phone_invalid: L('电话号码不正确。马来西亚号码例如 012-345 6789，新加坡号码前面加 65。', 'Nombor telefon tidak sah. Cth. 012-345 6789; Singapura mula dengan 65.', 'That phone number is not valid. Use 012-345 6789, or start with 65 for Singapore.'),
    photo_required: L('请先加照片或视频。', 'Sila tambah gambar atau video dahulu.', 'Add a photo or video first.'), video_too_large: L('视频太大，最多 50 MB。请拍短一点（约 30 秒）再试。', 'Video terlalu besar, maksimum 50 MB. Rakam lebih pendek.', 'The video is over 50 MB. Record a shorter one (about 30 seconds).'), video_type: L('这个视频格式不支援，请用手机相机拍的视频。', 'Format video tidak disokong.', 'This video format is not supported. Use one from your phone camera.'), video_failed: L('视频传不上，请再试；信号弱可先传照片。', 'Video gagal dimuat naik. Cuba lagi atau hantar gambar.', 'The video did not upload. Try again, or send photos if the signal is weak.'), receipt_required: L('请先加转账收据。', 'Sila tambah resit dahulu.', 'Add the receipt first.'),
    file_type: L('只接受 JPG、PNG、WebP 照片；收据也可用 PDF。', 'Hanya JPG, PNG, WebP; resit boleh PDF.', 'Only JPG, PNG, WebP; receipts can be PDF.'), file_too_large: L('档案太大，最多 10 MB。', 'Fail terlalu besar, maksimum 10 MB.', 'File too large, 10 MB maximum.'),
    start_in_past: L('开始日期不能早过今天。', 'Tarikh mula tidak boleh sebelum hari ini.', 'Start date cannot be before today.'),
    trial_used: L('体验配套每间单位只可以用一次，请选其他配套。', 'Pelan percubaan sekali sahaja bagi setiap unit.', 'The trial can be used once per unit. Choose another plan.'), claim_off: L('师傅自行接单还没有开通。', 'Ambil kerja sendiri belum dibuka.', 'Taking jobs yourself is not available yet.'),
    arrive_first: L('请先按「到场」，再开始计算等候时间。', 'Tekan "Tiba" dahulu.', 'Press "Arrived" first.'), wait_not_over: L(`还要等 ${i.left ?? ''} 分钟才可以离开。`, `Tunggu ${i.left ?? ''} minit lagi.`, `Wait ${i.left ?? ''} more minute(s) before leaving.`),
    call_required: L('请先打电话和 WhatsApp 联络人，再勾选「已联络」。', 'Hubungi melalui telefon dan WhatsApp dahulu.', 'Call and WhatsApp the contact first, then tick the box.'), not_today: L('还没到上门的日子。', 'Belum tarikh lawatan.', 'It is not the visit day yet.'),
    period_unpaid: L('这个单位还有未付款的配套账单，请先处理。', 'Unit ini ada bil pelan belum dibayar.', 'This unit has an unpaid plan bill. Settle it first.'), period_overlap: L('日期和现有服务期重叠。', 'Tarikh bertindih dengan tempoh sedia ada.', 'Dates overlap the current service period.'),
    no_active_period: L('这个单位没有生效中的服务期。', 'Unit ini tiada tempoh perkhidmatan aktif.', 'This unit has no active service period.'), reward_used: L('这个奖励已用过或已失效。', 'Ganjaran ini telah digunakan atau dibatalkan.', 'This reward was used or cancelled.'),
    wrong_status: L('状态已改变，请刷新后再试。', 'Status telah berubah. Muat semula.', 'The status has changed. Refresh and try again.'), already_taken: L('这张工单已被接手或已改变。', 'Kerja ini telah diambil.', 'This job was already taken.'),
    inspection_open: L('这个单位已有进行中的退房检查。', 'Unit ini sudah ada pemeriksaan.', 'This unit already has an inspection in progress.'), inspection_incomplete: L('检查表还没填完，每一项都要选。', 'Senarai semak belum lengkap.', 'The checklist is not finished. Every item needs an answer.'), inspection_price_missing: L('还有问题没定价，请先填价钱，才能发给屋主。', 'Ada masalah tanpa harga.', 'Some problems have no price. Add prices before sending the report.'), over_agreed: L('超过屋主在报告同意的项目。要加项目请另开报修。', 'Melebihi item yang dipersetujui. Buat laporan baharu.', 'This goes beyond what the owner agreed in the report. Make a new report for extra work.'), pick_one: L('请至少选一项，或按「全部先不修」。', 'Pilih sekurang-kurangnya satu.', 'Choose at least one, or press "Repair nothing".'),
    quote_pending: L('屋主还未同意报价，不能施工。', 'Pemilik belum bersetuju dengan sebut harga.', 'The owner has not agreed to the quote yet.'), material_consent_required: L('材料费超过上限，屋主同意后才能继续。', 'Kos bahan melebihi had. Perlu persetujuan pemilik.', 'Material cost is over the limit. The owner must agree first.'),
    items_required: L('请先填维修项目。', 'Isi item pembaikan dahulu.', 'Fill in the repair items first.'), not_verified: L('管理员核对后才能开账单。', 'Perlu disahkan sebelum bil dibuat.', 'Must be verified before billing.'), nothing_to_bill: L('没有可收费的项目。', 'Tiada item untuk dibilkan.', 'Nothing to bill.'), already_billed: L('已经开过账单。', 'Bil sudah dibuat.', 'Already billed.'),
    warranty_limit: L('免费再上门已用完，请另开收费报修。', 'Lawatan percuma telah habis. Buat laporan berbayar.', 'The free return visit has been used. Make a new paid report.'), warranty_expired: L('免费再上门的期限已过，请另开收费报修。', 'Tempoh lawatan percuma telah tamat.', 'The free return period has ended. Make a new paid report.'), warranty_open: L('上一次返修还未完成。', 'Lawatan semula sebelum ini belum selesai.', 'The last return visit is not finished yet.'), warranty_no_charge: L('免费再上门不收费，不用填收费项目。', 'Jaminan percuma, tiada caj.', 'Warranty visits are free. No items needed.'),
    amount_mismatch: L('到款金额和账单总额不同，请退回并联络屋主。', 'Jumlah tidak sama dengan bil.', 'The amount does not match the bill total.'), payout_paid: L('这张账单的款项已付给师傅，请先到收支冲销那笔。', 'Upah telah dibayar. Batalkan dahulu di kewangan.', 'Staff labour was already paid out. Reverse that entry first.'), reverse_from_bill: L('这笔来自账单，请到账单页冲销到款。', 'Batalkan dari halaman bil.', 'Reverse this from the bill page.'),
    stop_started: L(`${i.no ?? ''} 已开始施工，不能移出行程。`, `${i.no ?? ''} telah bermula, tidak boleh dikeluarkan.`, `${i.no ?? ''} has started and cannot be removed.`), split_total: L('比例加起来必须是 100%。', 'Jumlah mesti 100%.', 'Shares must add up to 100%.'), code_exists: L('编号已存在。', 'Kod sudah wujud.', 'Code already exists.'), staff_in_split: L('这位员工还在工钱分配规则内，请先改规则。', 'Staf ini masih dalam peraturan pembahagian.', 'This person is still in the split rule. Change it first.'),
    backup_damaged: L('备份档损坏，没有还原。', 'Sandaran rosak. Tiada pemulihan dibuat.', 'Backup is damaged. Nothing was restored.'), backup_invalid: L('这不是有效的 ROOMA MANAGE 备份档。', 'Fail sandaran tidak sah.', 'Not a valid ROOMA MANAGE backup file.'), not_found: L('找不到资料。', 'Tidak dijumpai.', 'Not found.'), forbidden: L('没有权限。', 'Tiada kebenaran.', 'No permission.'),
    field_required: L('还有必填的资料未填。', 'Ada maklumat wajib belum diisi.', 'A required field is missing.'), field_invalid: L('有资料格式不正确。', 'Ada maklumat tidak sah.', 'A field is not valid.') };
  return m[e?.code] ?? L('出错了，请再试。', 'Ralat. Cuba lagi.', 'Something went wrong. Try again.') + (e?.code && e.code !== 'server_error' ? ` (${e.code})` : '');
};

export function useGet<T = any>(path: string | null): [T | null, () => void, any] {
  const [d, set] = useState<T | null>(null), [e, setE] = useState<any>(null), [n, setN] = useState(0);
  const last = useRef<string | null>(null);
  useEffect(() => {
    if (!path) return; let live = true;
    if (last.current !== path) { set(null); last.current = path; }
    setE(null); api('GET', path).then(x => live && set(x), x => live && setE(x));
    return () => { live = false; };
  }, [path, n]);
  return [d, useCallback(() => setN(x => x + 1), []), e];
}

// ───────── 格式 ─────────
export const rm = (sen: number) => (sen < 0 ? '-' : '') + 'RM' + (Math.abs(sen) / 100).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const dmy = (s?: string | null) => { if (!s) return '—'; const d = s.length > 10 ? myt(s).slice(0, 10) : s; return d.split('-').reverse().join('/'); };
const myt = (s: string) => new Date(new Date(s).getTime() + 8 * 3600e3).toISOString();
export const dt = (s?: string | null) => (s ? `${dmy(s)} ${myt(s).slice(11, 16)}` : '—');
export const today = (add = 0) => new Date(Date.now() + 8 * 3600e3 + add * 864e5).toISOString().slice(0, 10);
/** 「12.5」→ 1250 仙；格式不对回传 null。不经浮点乘法。 */
export const toSen = (s: string): number | null => { const m = /^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(s.trim().replace(/,/g, '')); return m ? Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0')) : null; };
export const wa = (phone: string, text: string) => { let p = phone.replace(/\D/g, ''); if (p.startsWith('0')) p = '6' + p; return `https://wa.me/${p}?text=${encodeURIComponent(text)}`; };
export const gmap = (x: { lat?: number | null; lng?: number | null; address: string }) => `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(x.lat != null ? `${x.lat},${x.lng}` : x.address)}`;
export const waze = (x: { lat?: number | null; lng?: number | null; address: string }) => x.lat != null ? `https://waze.com/ul?ll=${x.lat},${x.lng}&navigate=yes` : `https://waze.com/ul?q=${encodeURIComponent(x.address)}&navigate=yes`;
export const parsePlace = (s: string): { lat: number; lng: number } | null => {
  const m = /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/.exec(s) ?? /@(-?\d+\.\d+),(-?\d+\.\d+)/.exec(s) ?? /[?&](?:q|query|destination)=(-?\d+\.\d+)(?:,|%2C)(-?\d+\.\d+)/i.exec(s) ?? /^\s*(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)\s*$/.exec(s);
  return m && Math.abs(+m[1]) <= 90 && Math.abs(+m[2]) <= 180 ? { lat: +m[1], lng: +m[2] } : null;
};
export const planName = (c: string | null | undefined) => ({ M12: L('12 个月', '12 bulan', '12 months'), M6: L('6 个月', '6 bulan', '6 months'), T3: L('体验 3 个月', 'Percubaan 3 bulan', '3-month trial'), M3: L('3 个月', '3 bulan', '3 months'), M1: L('1 个月', '1 bulan', '1 month') } as any)[c ?? ''] ?? '';
export const itemName = (i: any) => (state.lang === 'ms' ? i.name_ms : state.lang === 'en' ? i.name_en : i.name_zh) || i.name || i.name_zh;

const TS: Record<string, [string, string, string, string]> = {
  new: ['新报修', 'Baharu', 'New', 'blue'], to_schedule: ['待安排', 'Menunggu jadual', 'To schedule', 'amber'], scheduled: ['已安排', 'Dijadualkan', 'Scheduled', 'blue'], in_progress: ['处理中', 'Dalam kerja', 'In progress', 'blue'],
  pending_review: ['待管理员核对', 'Menunggu semakan', 'Awaiting check', 'amber'], completed: ['已完成', 'Siap', 'Completed', 'green'], awaiting_payment: ['待付款', 'Menunggu bayaran', 'Awaiting payment', 'amber'], payment_review: ['待核对', 'Semakan bayaran', 'Checking payment', 'amber'],
  paid: ['已付款', 'Dibayar', 'Paid', 'green'], returned: ['退回补资料', 'Perlu dilengkapkan', 'More info needed', 'red'], cancelled: ['取消', 'Dibatalkan', 'Cancelled', ''], void: ['已作废', 'Terbatal', 'Void', ''] };
export const Status = ({ s }: { s: string }) => { const x = TS[s] ?? [s, s, s, '']; return <span className={'chip ' + x[3]}>{L(x[0], x[1], x[2])}</span>; };
export const statusText = (s: string) => L(...((TS[s] ?? [s, s, s]).slice(0, 3) as [string, string, string]));
export const TSTATUS = ['new', 'to_schedule', 'scheduled', 'in_progress', 'pending_review', 'completed', 'awaiting_payment', 'payment_review', 'paid', 'returned', 'cancelled'];

// ───────── 界面元件 ─────────
export const Ctx = createContext<{ me: any; reload: () => void; toast: (s: string) => void }>(null as any);
export const useMe = () => useContext(Ctx);
export const go = (h: string) => { location.hash = h; };

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) { return <label className="f"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>; }
export const Load = ({ e }: { e?: any }) => (e ? <div className="note red">{errText(e)}</div> : <p className="mute">{L('加载中…', 'Memuatkan…', 'Loading…')}</p>);
export const Empty = ({ children }: { children: ReactNode }) => <div className="card mute">{children}</div>;

/** 表单：送出期间锁住按钮，错误显示在表单内 */
export function Form({ onSubmit, submit, children, danger }: { onSubmit: () => Promise<any>; submit: string; children?: ReactNode; danger?: boolean }) {
  const [busy, setBusy] = useState(false), [err, setErr] = useState('');
  return <form onSubmit={async (e: FormEvent) => { e.preventDefault(); if (busy) return; setBusy(true); setErr(''); try { await onSubmit(); } catch (x: any) { setErr(errText(x)); } finally { setBusy(false); } }}>
    {children}{err && <div className="note red" role="alert">{err}</div>}
    <button className={'btn ' + (danger ? 'danger' : 'pri')} disabled={busy}>{busy ? L('请稍候…', 'Sila tunggu…', 'Please wait…') : submit}</button></form>;
}
export function Act({ children, run, cls = '', done }: { children: ReactNode; run: () => Promise<any>; cls?: string; done?: string }) {
  const [busy, setBusy] = useState(false), { toast } = useMe();
  return <button type="button" className={'btn ' + cls} disabled={busy} onClick={async () => { setBusy(true); try { await run(); if (done) toast(done); } catch (e) { toast(errText(e)); } finally { setBusy(false); } }}>{children}</button>;
}
export function Modal({ title, close, children, big }: { title?: string; close: () => void; children: ReactNode; big?: boolean }) {
  const r = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = r.current; d?.showModal(); return () => d?.close(); }, []);
  return <dialog ref={r} className={big ? 'big' : ''} onCancel={e => { e.preventDefault(); close(); }}><div className="row sp" style={{ marginBottom: '.7rem' }}><h2 style={{ margin: 0 }}>{title}</h2><button type="button" className="btn sm" onClick={close}>{L('关闭', 'Tutup', 'Close')}</button></div>{children}</dialog>;
}
/** 开启对话框的按钮 */
export function Pop({ label, title, cls = '', children }: { label: ReactNode; title?: string; cls?: string; children: (close: () => void) => ReactNode }) {
  const [on, set] = useState(false);
  return <><button type="button" className={'btn ' + cls} onClick={() => set(true)}>{label}</button>{on && <Modal title={title ?? String(label)} close={() => set(false)}>{children(() => set(false))}</Modal>}</>;
}
/** 要填原因的操作 */
export function Reason({ label, cls = 'danger sm', text, field = L('原因', 'Sebab', 'Reason'), run }: { label: string; cls?: string; text?: string; field?: string; run: (r: string) => Promise<any> }) {
  const [r, set] = useState('');
  return <Pop label={label} cls={cls}>{close => <Form submit={label} onSubmit={async () => { await run(r); close(); }}>{text && <p>{text}</p>}<Field label={field}><textarea required value={r} onChange={e => set(e.target.value)} /></Field></Form>}</Pop>;
}

/** 视频：按了才取得观看网址（10 分钟有效），不会一打开页面就下载 */
function Video({ id }: { id: string }) {
  const [u, set] = useState(''), [bad, setBad] = useState(''), name = L('播放视频', 'Main video', 'Play video');
  return <><button type="button" className="vid" aria-label={name} onClick={async () => { setBad(''); try { set((await api('GET', `/files/${id}/link`)).url); } catch (e) { setBad(errText(e)); } }}><i aria-hidden="true">▶</i>{bad ? '×' : L('视频', 'Video', 'Video')}</button>
    {u && <Modal big close={() => set('')}><video src={u} controls playsInline preload="metadata" onError={() => setBad(L('这个装置播不了，请按下面的链接打开。', 'Tidak dapat dimainkan di sini. Buka pautan di bawah.', 'This device cannot play it here. Open it with the link below.'))} />{bad && <div className="note">{bad}</div>}<p><a href={u} target="_blank" rel="noopener">{L('在新页打开', 'Buka di tab baharu', 'Open in a new tab')}</a></p></Modal>}</>;
}
export function Photo({ id, pdf }: { id: string; pdf?: boolean }) {
  const [u, set] = useState(''), [big, setBig] = useState(false), [bad, setBad] = useState(false);
  useEffect(() => { let url = '', live = true; raw('GET', '/files/' + id).then(r => r.blob()).then(b => { url = URL.createObjectURL(b); live ? set(url) : URL.revokeObjectURL(url); }, () => live && setBad(true)); return () => { live = false; if (url) URL.revokeObjectURL(url); }; }, [id]);
  if (pdf) return u ? <a className="ph" href={u} target="_blank" rel="noopener">PDF</a> : <span className="ph">…</span>;
  return <><button type="button" onClick={() => u && setBig(true)} aria-label={L('放大照片', 'Besarkan gambar', 'Enlarge photo')}>{u ? <img src={u} alt="" /> : bad ? '×' : '…'}</button>{big && <Modal big close={() => setBig(false)}><img src={u} alt="" /></Modal>}</>;
}
export const Photos = ({ files }: { files: any[] }) => <div className="photos">{files.map(f => f.mime?.startsWith('video/') ? <Video key={f.id} id={f.id} /> : <Photo key={f.id} id={f.id} pdf={f.mime === 'application/pdf'} />)}</div>;

/** 上传前缩小照片；重新编码同时移除照片内的 GPS 位置 */
async function shrink(f: File): Promise<Blob> {
  if (f.type === 'application/pdf') return f;
  try {
    const b = await createImageBitmap(f, { imageOrientation: 'from-image' }), k = Math.min(1, 1800 / Math.max(b.width, b.height)), c = document.createElement('canvas');
    c.width = Math.round(b.width * k); c.height = Math.round(b.height * k); c.getContext('2d')!.drawImage(b, 0, 0, c.width, c.height);
    return await new Promise((ok, no) => c.toBlob(x => (x ? ok(x) : no()), 'image/jpeg', 0.85));
  } catch { throw new Err('file_type'); }
}
const MAX_VIDEO = 50 * 1024 * 1024;
/** 视频直接传到私有空间，显示进度；传完由后端核对 */
async function sendVideo(f: File, kind: string, prog: (n: number) => void): Promise<string> {
  if (f.size > MAX_VIDEO) throw new Err('video_too_large');
  const { id, url } = await api('POST', '/files/video', { kind, size: f.size });
  await new Promise<void>((ok, no) => { const x = new XMLHttpRequest(); x.open('PUT', url); x.setRequestHeader('content-type', f.type || 'video/mp4'); x.upload.onprogress = e => e.lengthComputable && prog(Math.round(e.loaded / e.total * 100)); x.onload = () => (x.status < 300 ? ok() : no(new Err('video_failed'))); x.onerror = () => no(new Err('network')); x.send(f); });
  return (await api('POST', '/files/video/finish', { id })).id;
}
export function Upload({ kind, ids, set, label, pdf }: { kind: string; ids: string[]; set: (f: (x: string[]) => string[]) => void; label: string; pdf?: boolean }) {
  const [busy, setBusy] = useState(0), [err, setErr] = useState(''), [pct, setPct] = useState(-1), [vids, setVids] = useState<string[]>([]), video = kind === 'issue' || kind === 'work';
  const max = kind === 'receipt' ? 3 : kind === 'announcement' ? 5 : 10;
  return <div style={{ marginBottom: '.8rem' }}><div className="b" style={{ fontSize: '.95rem' }}>{label}</div>
    <div className="photos">{ids.map(i => <span className="ph" key={i}>{vids.includes(i) ? <Video id={i} /> : <Photo id={i} />}<button type="button" className="x" aria-label={L('移除', 'Buang', 'Remove')} onClick={() => set(x => x.filter(y => y !== i))}>×</button></span>)}{busy > 0 && <span className="ph" role="status">{L('上传中…', 'Memuat naik…', 'Uploading…')}{pct >= 0 && ` ${pct}%`}</span>}</div>
    <label className="btn sm pick" aria-disabled={busy > 0 || ids.length >= max}>{kind === 'receipt' ? L('选收据', 'Pilih resit', 'Choose receipt') : video ? L('加照片或视频', 'Tambah gambar / video', 'Add photos or video') : L('拍照或选照片', 'Ambil / pilih gambar', 'Take or choose photos')}<input type="file" multiple disabled={busy > 0 || ids.length >= max} accept={'image/*' + (video ? ',video/*' : '') + (pdf ? ',application/pdf' : '')} onChange={async e => {
      const el = e.target, fs = [...(el.files ?? [])].slice(0, max - ids.length); setErr(''); setBusy(fs.length);
      for (const f of fs) { try { if (video && f.type.startsWith('video/')) { setPct(0); const v = await sendVideo(f, kind, setPct); setVids(x => [...x, v]); set(x => [...x, v]); setPct(-1); setBusy(n => n - 1); continue; } const r = await (await raw('POST', '/files?kind=' + kind, await shrink(f))).json(); set(x => [...x, r.id]); } catch (x) { setErr(errText(x)); setPct(-1); } setBusy(n => n - 1); }
      el.value = '';
    }} /></label>{video && <p className="mute sm" style={{ margin: '.35rem 0 0' }}>{L('视频每段最多 50 MB，大约 30 秒。', 'Video maksimum 50 MB, kira-kira 30 saat.', 'Videos up to 50 MB each, about 30 seconds.')}</p>}{err && <div className="note red" role="alert">{err}</div>}</div>;
}
export const MoneyIn = ({ v, set, ...p }: { v: string; set: (s: string) => void; [k: string]: any }) => <input inputMode="decimal" placeholder="0.00" pattern="\d{1,7}(\.\d{1,2})?" value={v} onChange={e => set(e.target.value)} {...p} />;
export const sen = (s: string) => { const n = toSen(s); if (n == null) throw new Err('field_invalid'); return n; };
export const senStr = (n: number) => (n / 100).toFixed(2);
export const saveBlob = (b: Blob, name: string) => { const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); };

// 价目分类由编号第一个字母决定（P01 = 厕所和水管），和「价目调整」表一样
export const itemCats = (): Record<string, string> => ({ P: L('厕所和水管', 'Tandas & paip', 'Toilet & plumbing'), A: L('冷气', 'Aircond', 'Aircon'), E: L('电器', 'Elektrik', 'Electrical'), D: L('门和锁', 'Pintu & kunci', 'Doors & locks'), F: L('家具', 'Perabot', 'Furniture'), K: L('厨房', 'Dapur', 'Kitchen'), H: L('家电', 'Perkakas', 'Appliances'), W: L('窗和玻璃', 'Tingkap & kaca', 'Windows & glass'), C: L('墙和天花', 'Dinding & siling', 'Walls & ceiling'), B: L('除虫', 'Kawalan perosak', 'Pest control'), N: L('网络和 CCTV', 'Rangkaian & CCTV', 'Network & CCTV'), L: L('清洁', 'Pembersihan', 'Cleaning'), M: L('搬运和安装', 'Pindah & pasang', 'Moving & installation'), R: L('隔间和装修', 'Sekatan & ubah suai', 'Partitions & renovation'), S: L('智能电表', 'Meter pintar', 'Smart meter'), U: L('紧急服务', 'Kecemasan', 'Emergency') });
export const catOf = (code: string) => (/^[A-Z]\d+$/.test(code) && itemCats()[code[0]] ? code[0] : '-');
/** 搜索编号或名称，加分类；children 收到筛选后的清单 */
export function ItemFilter({ items, children }: { items: any[]; children: (xs: any[]) => ReactNode }) {
  const [q, setQ] = useState(''), [c, setC] = useState(''), cs = itemCats(), have = new Set(items.map(x => catOf(x.code))), w = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const xs = items.filter(x => (!c || catOf(x.code) === c) && w.every(y => `${x.code} ${x.name_zh} ${x.name_en} ${x.name_ms}`.toLowerCase().includes(y)));
  return <><div className="row" style={{ marginBottom: '.6rem' }}><input type="search" style={{ flex: '2 1 170px' }} aria-label={L('搜索编号或名称', 'Cari kod atau nama', 'Search code or name')} placeholder={L('搜索，例如 P01 或 马桶', 'Cari, cth. P01 atau toilet', 'Search, e.g. P01 or toilet')} value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') e.preventDefault(); }} /><select style={{ flex: '1 1 140px' }} aria-label={L('分类', 'Kategori', 'Category')} value={c} onChange={e => setC(e.target.value)}><option value="">{L('全部分类', 'Semua kategori', 'All categories')}</option>{Object.entries(cs).filter(([k]) => have.has(k)).map(([k, n]) => <option key={k} value={k}>{k} · {n}</option>)}{have.has('-') && <option value="-">{L('其他', 'Lain-lain', 'Other')}</option>}</select></div>{xs.length ? children(xs) : <p className="mute">{L('找不到项目。', 'Tiada item.', 'No items found.')}</p>}</>;
}

/** 系统自己起的地方名称，按语言显示 */
export const loc = (s: string, en = state.lang === 'en') => (!en ? s : s === '退房检查' ? 'Move-out inspection' : s === '退房后维修' ? 'Repairs after move-out' : s);
export const weekday = (n: number) => [L('星期一', 'Isnin', 'Monday'), L('星期二', 'Selasa', 'Tuesday'), L('星期三', 'Rabu', 'Wednesday'), L('星期四', 'Khamis', 'Thursday'), L('星期五', 'Jumaat', 'Friday'), L('星期六', 'Sabtu', 'Saturday'), L('星期日', 'Ahad', 'Sunday')][n - 1];
export const dayOf = (d: string) => new Date(d + 'T00:00:00Z').getUTCDay() || 7;
export const zoneName = (z: any) => (state.lang === 'zh' ? z.zone_zh ?? z.name_zh : z.zone_en || z.name_en || z.zone_zh || z.name_zh);
export const Urgent = () => <span className="chip red">{L('紧急', 'Kecemasan', 'Emergency')}</span>;
/** 等候和空单费规则：屋主加单位、报修时都看得到 */
export const WaitRule = ({ s }: { s: any }) => <p className="note">{L(`师傅到场后最多等 ${s.wait_min} 分钟。没人开门又联络不到人，师傅会离开，并收空单费 ${rm(s.no_access_sen)}。`, `Juruteknik menunggu paling lama ${s.wait_min} minit. Jika tiada orang dan tidak dapat dihubungi, caj lawatan ${rm(s.no_access_sen)} dikenakan.`, `The technician waits up to ${s.wait_min} minutes. If nobody answers and we cannot reach you, the technician leaves and a ${rm(s.no_access_sen)} call-out fee applies.`)}</p>;
