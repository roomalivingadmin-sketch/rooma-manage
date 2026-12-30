import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';

// ───────── 語言 ─────────
export type Lang = 'zh' | 'ms' | 'en';
const mem: Record<string, string> = {};
export const keep = { get: (k: string) => { try { return localStorage.getItem(k); } catch { return mem[k] ?? null; } }, set: (k: string, v: string | null) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { v == null ? delete mem[k] : (mem[k] = v); } } };
export const state = { lang: (keep.get('rm-lang') as Lang) || 'zh', token: keep.get('rm-session') };
/** L(中文, 馬來文, 英文) */
export const L = (zh: string, ms: string, en: string) => (state.lang === 'zh' ? zh : state.lang === 'ms' ? ms : en);
export const setLang = (l: Lang) => { state.lang = l; keep.set('rm-lang', l); document.documentElement.lang = l === 'zh' ? 'zh-Hant' : l; };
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
    network: L('連不上網絡，請再試。', 'Tiada sambungan. Cuba lagi.', 'No connection. Try again.'),
    login_failed: L('Email 或密碼不正確。', 'E-mel atau kata laluan salah.', 'Wrong email or password.'),
    login_required: L('請重新登入。', 'Sila log masuk semula.', 'Please log in again.'),
    account_disabled: L('帳戶已停用，請聯絡管理員。', 'Akaun dinyahaktifkan. Hubungi admin.', 'Account disabled. Contact the admin.'),
    account_pending: L('帳戶還在等待審核。', 'Akaun menunggu kelulusan.', 'Account is awaiting approval.'),
    too_many_attempts: L('嘗試太多次，請等 15 分鐘至 1 小時後再試。', 'Terlalu banyak cubaan. Cuba lagi kemudian.', 'Too many attempts. Try again later.'),
    email_not_configured: L('系統還未接通 Email，暫時不能寄出。請聯絡管理員。', 'E-mel belum disediakan. Hubungi admin.', 'Email is not set up yet. Contact the admin.'),
    email_failed: L('Email 寄不出，請稍後再試。', 'E-mel gagal dihantar. Cuba lagi.', 'Email could not be sent. Try again later.'),
    link_invalid: L('連結已用過或過期，請重新索取。', 'Pautan telah digunakan atau tamat tempoh. Minta yang baharu.', 'This link was used or has expired. Request a new one.'),
    password_weak: L('密碼最少 10 個字符。', 'Kata laluan mesti sekurang-kurangnya 10 aksara.', 'Password needs at least 10 characters.'),
    password_wrong: L('你的密碼不正確。', 'Kata laluan anda salah.', 'Your password is wrong.'),
    referral_not_found: L('找不到這個介紹碼。請檢查，或留空。', 'Kod rujukan tidak dijumpai. Semak atau kosongkan.', 'Referral code not found. Check it or leave it blank.'),
    email_exists: L('這個 Email 已有帳戶，請用忘記密碼。', 'E-mel ini sudah ada akaun. Guna lupa kata laluan.', 'This email already has an account. Use forgot password.'),
    photo_required: L('請先加照片。', 'Sila tambah gambar dahulu.', 'Add a photo first.'), receipt_required: L('請先加轉帳收據。', 'Sila tambah resit dahulu.', 'Add the receipt first.'),
    file_type: L('只接受 JPG、PNG、WebP 照片；收據也可用 PDF。', 'Hanya JPG, PNG, WebP; resit boleh PDF.', 'Only JPG, PNG, WebP; receipts can be PDF.'), file_too_large: L('檔案太大，最多 10 MB。', 'Fail terlalu besar, maksimum 10 MB.', 'File too large, 10 MB maximum.'),
    start_in_past: L('開始日期不能早過今天。', 'Tarikh mula tidak boleh sebelum hari ini.', 'Start date cannot be before today.'),
    period_unpaid: L('這個單位還有未付款的配套帳單，請先處理。', 'Unit ini ada bil pelan belum dibayar.', 'This unit has an unpaid plan bill. Settle it first.'), period_overlap: L('日期和現有服務期重疊。', 'Tarikh bertindih dengan tempoh sedia ada.', 'Dates overlap the current service period.'),
    no_active_period: L('這個單位沒有生效中的服務期。', 'Unit ini tiada tempoh perkhidmatan aktif.', 'This unit has no active service period.'), reward_used: L('這個獎勵已用過或已失效。', 'Ganjaran ini telah digunakan atau dibatalkan.', 'This reward was used or cancelled.'),
    wrong_status: L('狀態已改變，請重新整理後再試。', 'Status telah berubah. Muat semula.', 'The status has changed. Refresh and try again.'), already_taken: L('這張工單已被接手或已改變。', 'Kerja ini telah diambil.', 'This job was already taken.'),
    quote_pending: L('屋主還未同意報價，不能施工。', 'Pemilik belum bersetuju dengan sebut harga.', 'The owner has not agreed to the quote yet.'), material_consent_required: L('材料費超過上限，屋主同意後才能繼續。', 'Kos bahan melebihi had. Perlu persetujuan pemilik.', 'Material cost is over the limit. The owner must agree first.'),
    items_required: L('請先填維修項目。', 'Isi item pembaikan dahulu.', 'Fill in the repair items first.'), not_verified: L('管理員核對後才能開帳單。', 'Perlu disahkan sebelum bil dibuat.', 'Must be verified before billing.'), nothing_to_bill: L('沒有可收費的項目。', 'Tiada item untuk dibilkan.', 'Nothing to bill.'), already_billed: L('已經開過帳單。', 'Bil sudah dibuat.', 'Already billed.'),
    warranty_limit: L('免費返修已用完，請另開收費報修。', 'Lawatan percuma telah habis. Buat laporan berbayar.', 'Free return visits are used up. Make a new paid report.'), warranty_expired: L('保固期已過。', 'Tempoh jaminan tamat.', 'The warranty has expired.'), warranty_open: L('上一次返修還未完成。', 'Lawatan semula sebelum ini belum selesai.', 'The last return visit is not finished yet.'), warranty_no_charge: L('保固返修不收費，不用填收費項目。', 'Jaminan percuma, tiada caj.', 'Warranty visits are free. No items needed.'),
    amount_mismatch: L('到款金額和帳單總額不同，請退回並聯絡屋主。', 'Jumlah tidak sama dengan bil.', 'The amount does not match the bill total.'), payout_paid: L('這張帳單的工錢已付給員工，請先到收支沖銷那筆工錢。', 'Upah telah dibayar. Batalkan dahulu di kewangan.', 'Staff labour was already paid out. Reverse that entry first.'), reverse_from_bill: L('這筆來自帳單，請到帳單頁沖銷到款。', 'Batalkan dari halaman bil.', 'Reverse this from the bill page.'),
    stop_started: L(`${i.no ?? ''} 已開始施工，不能移出行程。`, `${i.no ?? ''} telah bermula, tidak boleh dikeluarkan.`, `${i.no ?? ''} has started and cannot be removed.`), split_total: L('比例加起來必須是 100%。', 'Jumlah mesti 100%.', 'Shares must add up to 100%.'), code_exists: L('編號已存在。', 'Kod sudah wujud.', 'Code already exists.'), staff_in_split: L('這位員工還在工錢分配規則內，請先改規則。', 'Staf ini masih dalam peraturan pembahagian.', 'This person is still in the split rule. Change it first.'),
    backup_damaged: L('備份檔損壞，沒有還原。', 'Sandaran rosak. Tiada pemulihan dibuat.', 'Backup is damaged. Nothing was restored.'), backup_invalid: L('這不是有效的 ROOMA MANAGE 備份檔。', 'Fail sandaran tidak sah.', 'Not a valid ROOMA MANAGE backup file.'), not_found: L('找不到資料。', 'Tidak dijumpai.', 'Not found.'), forbidden: L('沒有權限。', 'Tiada kebenaran.', 'No permission.'),
    field_required: L('還有必填的資料未填。', 'Ada maklumat wajib belum diisi.', 'A required field is missing.'), field_invalid: L('有資料格式不正確。', 'Ada maklumat tidak sah.', 'A field is not valid.') };
  return m[e?.code] ?? L('出錯了，請再試。', 'Ralat. Cuba lagi.', 'Something went wrong. Try again.') + (e?.code && e.code !== 'server_error' ? ` (${e.code})` : '');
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
/** 「12.5」→ 1250 仙；格式不對回傳 null。不經浮點乘法。 */
export const toSen = (s: string): number | null => { const m = /^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(s.trim().replace(/,/g, '')); return m ? Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0')) : null; };
export const wa = (phone: string, text: string) => { let p = phone.replace(/\D/g, ''); if (p.startsWith('0')) p = '6' + p; return `https://wa.me/${p}?text=${encodeURIComponent(text)}`; };
export const gmap = (x: { lat?: number | null; lng?: number | null; address: string }) => `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(x.lat != null ? `${x.lat},${x.lng}` : x.address)}`;
export const waze = (x: { lat?: number | null; lng?: number | null; address: string }) => x.lat != null ? `https://waze.com/ul?ll=${x.lat},${x.lng}&navigate=yes` : `https://waze.com/ul?q=${encodeURIComponent(x.address)}&navigate=yes`;
export const parsePlace = (s: string): { lat: number; lng: number } | null => {
  const m = /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/.exec(s) ?? /@(-?\d+\.\d+),(-?\d+\.\d+)/.exec(s) ?? /[?&](?:q|query|destination)=(-?\d+\.\d+)(?:,|%2C)(-?\d+\.\d+)/i.exec(s) ?? /^\s*(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)\s*$/.exec(s);
  return m && Math.abs(+m[1]) <= 90 && Math.abs(+m[2]) <= 180 ? { lat: +m[1], lng: +m[2] } : null;
};
export const planName = (c: string | null | undefined) => ({ M12: L('一年', 'Setahun', '1 year'), M6: L('六個月', '6 bulan', '6 months'), M3: L('三個月', '3 bulan', '3 months'), M1: L('一個月', '1 bulan', '1 month') } as any)[c ?? ''] ?? '';
export const itemName = (i: any) => (state.lang === 'ms' ? i.name_ms : state.lang === 'en' ? i.name_en : i.name_zh) || i.name || i.name_zh;

const TS: Record<string, [string, string, string, string]> = {
  new: ['新報修', 'Baharu', 'New', 'blue'], to_schedule: ['待安排', 'Menunggu jadual', 'To schedule', 'amber'], scheduled: ['已安排', 'Dijadualkan', 'Scheduled', 'blue'], in_progress: ['處理中', 'Dalam kerja', 'In progress', 'blue'],
  pending_review: ['待管理員核對', 'Menunggu semakan', 'Awaiting check', 'amber'], completed: ['已完成', 'Siap', 'Completed', 'green'], awaiting_payment: ['待付款', 'Menunggu bayaran', 'Awaiting payment', 'amber'], payment_review: ['待核對', 'Semakan bayaran', 'Checking payment', 'amber'],
  paid: ['已付款', 'Dibayar', 'Paid', 'green'], returned: ['退回補資料', 'Perlu dilengkapkan', 'More info needed', 'red'], cancelled: ['取消', 'Dibatalkan', 'Cancelled', ''], void: ['已作廢', 'Terbatal', 'Void', ''] };
export const Status = ({ s }: { s: string }) => { const x = TS[s] ?? [s, s, s, '']; return <span className={'chip ' + x[3]}>{L(x[0], x[1], x[2])}</span>; };
export const statusText = (s: string) => L(...((TS[s] ?? [s, s, s]).slice(0, 3) as [string, string, string]));
export const TSTATUS = ['new', 'to_schedule', 'scheduled', 'in_progress', 'pending_review', 'completed', 'awaiting_payment', 'payment_review', 'paid', 'returned', 'cancelled'];

// ───────── 介面元件 ─────────
export const Ctx = createContext<{ me: any; reload: () => void; toast: (s: string) => void }>(null as any);
export const useMe = () => useContext(Ctx);
export const go = (h: string) => { location.hash = h; };

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) { return <label className="f"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>; }
export const Load = ({ e }: { e?: any }) => (e ? <div className="note red">{errText(e)}</div> : <p className="mute">{L('載入中…', 'Memuatkan…', 'Loading…')}</p>);
export const Empty = ({ children }: { children: ReactNode }) => <div className="card mute">{children}</div>;

/** 表單：送出期間鎖住按鈕，錯誤顯示在表單內 */
export function Form({ onSubmit, submit, children, danger }: { onSubmit: () => Promise<any>; submit: string; children?: ReactNode; danger?: boolean }) {
  const [busy, setBusy] = useState(false), [err, setErr] = useState('');
  return <form onSubmit={async (e: FormEvent) => { e.preventDefault(); if (busy) return; setBusy(true); setErr(''); try { await onSubmit(); } catch (x: any) { setErr(errText(x)); } finally { setBusy(false); } }}>
    {children}{err && <div className="note red" role="alert">{err}</div>}
    <button className={'btn ' + (danger ? 'danger' : 'pri')} disabled={busy}>{busy ? L('請稍候…', 'Sila tunggu…', 'Please wait…') : submit}</button></form>;
}
export function Act({ children, run, cls = '', done }: { children: ReactNode; run: () => Promise<any>; cls?: string; done?: string }) {
  const [busy, setBusy] = useState(false), { toast } = useMe();
  return <button type="button" className={'btn ' + cls} disabled={busy} onClick={async () => { setBusy(true); try { await run(); if (done) toast(done); } catch (e) { toast(errText(e)); } finally { setBusy(false); } }}>{children}</button>;
}
export function Modal({ title, close, children, big }: { title?: string; close: () => void; children: ReactNode; big?: boolean }) {
  const r = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = r.current; d?.showModal(); return () => d?.close(); }, []);
  return <dialog ref={r} className={big ? 'big' : ''} onCancel={e => { e.preventDefault(); close(); }}><div className="row sp" style={{ marginBottom: '.7rem' }}><h2 style={{ margin: 0 }}>{title}</h2><button type="button" className="btn sm" onClick={close}>{L('關閉', 'Tutup', 'Close')}</button></div>{children}</dialog>;
}
/** 開啟對話框的按鈕 */
export function Pop({ label, title, cls = '', children }: { label: ReactNode; title?: string; cls?: string; children: (close: () => void) => ReactNode }) {
  const [on, set] = useState(false);
  return <><button type="button" className={'btn ' + cls} onClick={() => set(true)}>{label}</button>{on && <Modal title={title ?? String(label)} close={() => set(false)}>{children(() => set(false))}</Modal>}</>;
}
/** 要填原因的操作 */
export function Reason({ label, cls = 'danger sm', text, field = L('原因', 'Sebab', 'Reason'), run }: { label: string; cls?: string; text?: string; field?: string; run: (r: string) => Promise<any> }) {
  const [r, set] = useState('');
  return <Pop label={label} cls={cls}>{close => <Form submit={label} onSubmit={async () => { await run(r); close(); }}>{text && <p>{text}</p>}<Field label={field}><textarea required value={r} onChange={e => set(e.target.value)} /></Field></Form>}</Pop>;
}

export function Photo({ id, pdf }: { id: string; pdf?: boolean }) {
  const [u, set] = useState(''), [big, setBig] = useState(false), [bad, setBad] = useState(false);
  useEffect(() => { let url = '', live = true; raw('GET', '/files/' + id).then(r => r.blob()).then(b => { url = URL.createObjectURL(b); live ? set(url) : URL.revokeObjectURL(url); }, () => live && setBad(true)); return () => { live = false; if (url) URL.revokeObjectURL(url); }; }, [id]);
  if (pdf) return u ? <a className="ph" href={u} target="_blank" rel="noopener">PDF</a> : <span className="ph">…</span>;
  return <><button type="button" onClick={() => u && setBig(true)} aria-label={L('放大照片', 'Besarkan gambar', 'Enlarge photo')}>{u ? <img src={u} alt="" /> : bad ? '×' : '…'}</button>{big && <Modal big close={() => setBig(false)}><img src={u} alt="" /></Modal>}</>;
}
export const Photos = ({ files }: { files: any[] }) => <div className="photos">{files.map(f => <Photo key={f.id} id={f.id} pdf={f.mime === 'application/pdf'} />)}</div>;

/** 上載前縮小照片；重新編碼同時移除照片內的 GPS 位置 */
async function shrink(f: File): Promise<Blob> {
  if (f.type === 'application/pdf') return f;
  try {
    const b = await createImageBitmap(f, { imageOrientation: 'from-image' }), k = Math.min(1, 1800 / Math.max(b.width, b.height)), c = document.createElement('canvas');
    c.width = Math.round(b.width * k); c.height = Math.round(b.height * k); c.getContext('2d')!.drawImage(b, 0, 0, c.width, c.height);
    return await new Promise((ok, no) => c.toBlob(x => (x ? ok(x) : no()), 'image/jpeg', 0.85));
  } catch { throw new Err('file_type'); }
}
export function Upload({ kind, ids, set, label, pdf }: { kind: string; ids: string[]; set: (f: (x: string[]) => string[]) => void; label: string; pdf?: boolean }) {
  const [busy, setBusy] = useState(0), [err, setErr] = useState('');
  const max = kind === 'receipt' ? 3 : 10;
  return <div style={{ marginBottom: '.8rem' }}><div className="b" style={{ fontSize: '.95rem' }}>{label}</div>
    <div className="photos">{ids.map(i => <span className="ph" key={i}><Photo id={i} /><button type="button" className="x" aria-label={L('移除', 'Buang', 'Remove')} onClick={() => set(x => x.filter(y => y !== i))}>×</button></span>)}{busy > 0 && <span className="ph">{L('上載中…', 'Memuat naik…', 'Uploading…')}</span>}</div>
    <label className="btn sm pick" aria-disabled={busy > 0 || ids.length >= max}>{kind === 'receipt' ? L('選收據', 'Pilih resit', 'Choose receipt') : L('拍照或選照片', 'Ambil / pilih gambar', 'Take or choose photos')}<input type="file" multiple disabled={busy > 0 || ids.length >= max} accept={'image/*' + (pdf ? ',application/pdf' : '')} onChange={async e => {
      const el = e.target, fs = [...(el.files ?? [])].slice(0, max - ids.length); setErr(''); setBusy(fs.length);
      for (const f of fs) { try { const r = await (await raw('POST', '/files?kind=' + kind, await shrink(f))).json(); set(x => [...x, r.id]); } catch (x) { setErr(errText(x)); } setBusy(n => n - 1); }
      el.value = '';
    }} /></label>{err && <div className="note red" role="alert">{err}</div>}</div>;
}
export const MoneyIn = ({ v, set, ...p }: { v: string; set: (s: string) => void; [k: string]: any }) => <input inputMode="decimal" placeholder="0.00" pattern="\d{1,7}(\.\d{1,2})?" value={v} onChange={e => set(e.target.value)} {...p} />;
export const sen = (s: string) => { const n = toSen(s); if (n == null) throw new Err('field_invalid'); return n; };
export const senStr = (n: number) => (n / 100).toFixed(2);
export const saveBlob = (b: Blob, name: string) => { const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); };
