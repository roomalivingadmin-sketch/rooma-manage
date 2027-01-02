import { useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { loc, Act, L, Load, dmy, rm, saveBlob, today, useGet, useMe } from './lib.tsx';

// 正式英文单据：版面和 ROOMA LIVING 租客系统的收据、屋主月结单一致。永远白底，不跟暗色画面。
const KIND: Record<string, string> = { membership: 'Membership', labor: 'Labour', material: 'Material', special_labor: 'Labour (quoted)', special_material: 'Material (quoted)', no_access: 'Call-out fee', late_fee: 'Late fee', non_member: 'On-site service fee', repair: 'Repair' };
const PLAN: Record<string, string> = { M12: '12-month plan', M6: '6-month plan', T3: '3-month trial plan', M3: '3-month plan', M1: '1-month plan' };
const line = (i: any) => i.kind === 'membership' && i.calc ? `ROOMA MANAGE membership, ${PLAN[i.calc.plan] ?? i.calc.plan}${i.calc.of > 1 ? `, month ${i.calc.installment} of ${i.calc.of}` : ''} (${dmy(i.calc.start)} to ${dmy(i.calc.end)})`
  : i.kind === 'late_fee' && i.calc ? `Late fee (due ${dmy(i.calc.due_date)}, added ${dmy(i.calc.applied_on)}, charged once only)` : i.kind === 'no_access' ? 'Call-out fee (technician attended but could not enter)' : `${i.calc?.en || i.calc?.ms || i.description}`;

const ONE = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'], TEN = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const word = (n: number): string => n < 20 ? ONE[n] : n < 100 ? TEN[Math.floor(n / 10)] + (n % 10 ? '-' + ONE[n % 10] : '') : n < 1000 ? ONE[Math.floor(n / 100)] + ' Hundred' + (n % 100 ? ' and ' + word(n % 100) : '') : n < 1e6 ? word(Math.floor(n / 1000)) + ' Thousand' + (n % 1000 ? (n % 1000 < 100 ? ' and ' : ' ') + word(n % 1000) : '') : word(Math.floor(n / 1e6)) + ' Million' + (n % 1e6 ? ' ' + word(n % 1e6) : '');
export const inWords = (sen: number) => { const r = Math.floor(sen / 100), s = sen % 100; return 'Ringgit Malaysia ' + [r ? word(r) : '', s ? (r ? 'and ' : '') + 'Sen ' + word(s) : ''].filter(Boolean).join(' ') + ' Only'; };

async function makePdf(el: HTMLElement): Promise<Blob> {
  const [{ default: h2c }, { jsPDF }] = await Promise.all([import('html2canvas'), import('jspdf')]);
  const k = 2, cv = await h2c(el, { scale: k, backgroundColor: '#ffffff', windowWidth: 1000, logging: false });
  const pdf = new jsPDF({ unit: 'mm', format: 'a4', compress: true }), W = 210 - 20, H = 297 - 22, pageH = Math.floor(H * cv.width / W), top = el.getBoundingClientRect().top;
  // 只在行和行之间换页，不会把一行字切成两半
  const cuts = [...el.querySelectorAll('tr,.keep')].map(x => Math.ceil((x.getBoundingClientRect().bottom - top) * (cv.height / el.offsetHeight))).sort((a, b) => a - b);
  const pages: [number, number][] = []; let y = 0;
  while (y < cv.height - 2) { let end = Math.min(y + pageH, cv.height); if (end < cv.height) { const c = cuts.filter(v => v > y + pageH * 0.3 && v <= end).at(-1); if (c) end = c; } pages.push([y, end]); y = end; }
  pages.forEach(([a, b], i) => { const p = document.createElement('canvas'); p.width = cv.width; p.height = b - a; const g = p.getContext('2d')!; g.fillStyle = '#fff'; g.fillRect(0, 0, p.width, p.height); g.drawImage(cv, 0, -a); if (i) pdf.addPage(); pdf.addImage(p.toDataURL('image/jpeg', 0.92), 'JPEG', 10, 10, W, (b - a) * W / cv.width);
    pdf.setFontSize(8); pdf.setTextColor(130); pdf.text(`Page ${i + 1} of ${pages.length}`, 200, 291, { align: 'right' }); });
  return pdf.output('blob');
}
function Sheet({ name, co, title, no, noLabel, children, foot }: { name: string; co: any; title: string; no: string; noLabel: string; children: ReactNode; foot: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null), { toast } = useMe(), [busy, setB] = useState(false);
  return <><div className="row noprint" style={{ marginBottom: '1rem' }}><Act cls="pri" run={async () => { setB(true); try { saveBlob(await makePdf(ref.current!), name.replace(/[^\w.-]+/g, '-') + '.pdf'); toast(L('PDF 已下载', 'PDF dimuat turun', 'PDF downloaded')); } finally { setB(false); } }}>{busy ? L('制作中…', 'Menyediakan…', 'Preparing…') : L('下载 PDF', 'Muat turun PDF', 'Download PDF')}</Act><button className="btn" onClick={() => print()}>{L('列印', 'Cetak', 'Print')}</button></div>
    <div className="docwrap"><div className="doc" ref={ref}><div className="dh"><img src="./logo.png" alt="ROOMA" /><div className="co"><b>{co.company_name}</b><br />{co.company_reg_no && <>SSM {co.company_reg_no}<br /></>}{co.company_address && <>{co.company_address}<br /></>}{co.company_phone && <>Tel / WhatsApp: {co.company_phone}<br /></>}{co.company_email && <>Email: {co.company_email}</>}</div></div>
      <div className="dt"><h1>{title}</h1><div className="meta">{noLabel}<br /><b>{no}</b></div></div>{children}<div className="df keep">{foot}</div></div></div></>;
}
const Info = ({ rows }: { rows: [string, any][] }) => <table className="info"><tbody>{rows.filter(r => r[1]).map(r => <tr key={r[0]}><td className="l">{r[0]}</td><td className="v">{r[1]}</td></tr>)}</tbody></table>;

export function BillDoc({ id, pay }: { id: string; pay: string | null }) {
  const [b, , e] = useGet('/bills/' + id); if (!b) return <Load e={e} />;
  const co = b.company, back = <p className="noprint"><a href={'#/bills/' + id}>← {b.no}</a></p>, p = pay ? b.payments.find((x: any) => x.id === pay && x.receipt_no) : null;
  const items = <table className="it"><thead><tr><th>Description</th><th className="r">Qty</th><th className="r">Unit price</th><th className="r">Amount</th></tr></thead><tbody>{b.items.map((i: any) => <tr key={i.id}><td>{line(i)}{['labor', 'material', 'special_labor', 'special_material'].includes(i.kind) && <small> · {KIND[i.kind]}</small>}</td><td className="r">{i.qty}</td><td className="r">{rm(i.unit_sen)}</td><td className="r">{rm(i.amount_sen)}</td></tr>)}</tbody></table>;
  const total = (t: string, n: number) => <table className="it keep"><tbody><tr className="t"><td>{t}</td><td className="r">{rm(n)}</td></tr></tbody></table>;
  if (pay && !p) return <>{back}<div className="note">{L('这笔付款还没有收据。', 'Tiada resit.', 'No receipt for this payment.')}</div></>;
  if (p) return <>{back}<Sheet name={`ROOMA-Receipt-${p.receipt_no}`} co={co} title="OFFICIAL RECEIPT" noLabel="Receipt No." no={p.receipt_no} foot={<>This is a computer-generated receipt and requires no signature.<br />For any query, please quote the receipt number above.</>}>
    <Info rows={[['Received from', b.owner_name], ['Unit', b.unit_name], ['Date received', dmy(b.paid_on ?? p.paid_on)], ['Payment for invoice', b.no], ['Job no.', b.ticket_no], ['Transfer reference', p.reference]]} />{items}{total('TOTAL RECEIVED', p.amount_sen)}<div className="w keep"><b>Amount in words:</b> {inWords(p.amount_sen)}</div><div className={'stamp keep' + (p.status === 'approved' ? '' : ' bad')}>{p.status === 'approved' ? 'PAYMENT VERIFIED' : 'CANCELLED'}</div></Sheet></>;
  const paid = b.status === 'paid';
  return <>{back}<Sheet name={`ROOMA-Invoice-${b.no}`} co={co} title="INVOICE" noLabel="Invoice No." no={b.no} foot={<>This is a computer-generated invoice and requires no signature.<br />For any query, please quote the invoice number above.</>}>
    <Info rows={[['Bill to', b.owner_name], ['Unit', `${b.unit_name}, ${b.address}`], ['Invoice date', dmy(b.issue_date)], ['Due date', dmy(b.due_date)], ['Job no.', b.ticket_no && `${b.ticket_no} (${loc(b.location, true)})`]]} />{items}{total(paid ? 'TOTAL PAID' : 'TOTAL DUE', b.total_sen)}
    {b.status === 'void' ? <div className="stamp bad keep">VOID</div> : paid ? <div className="stamp keep">PAID {dmy(b.paid_on)}</div> : <div className="w keep"><b>Please transfer to:</b><br /><span className="wrap">{co.bank_details || 'Please contact ROOMA for bank details.'}</span><br />Use {b.no} as the transfer reference, then upload the receipt in ROOMA MANAGE.</div>}</Sheet></>;
}

const TST: Record<string, string> = { new: 'New', to_schedule: 'To schedule', scheduled: 'Scheduled', in_progress: 'In progress', pending_review: 'Being checked', completed: 'Completed', awaiting_payment: 'Completed', payment_review: 'Completed', paid: 'Completed', returned: 'More info needed', cancelled: 'Cancelled' };
const BST: Record<string, string> = { awaiting_payment: 'Unpaid', payment_review: 'Checking payment', paid: 'Paid' };
export function StatementDoc({ r }: { r: any }) {
  const mon = new Date(r.month + '-15').toLocaleString('en-GB', { month: 'long', year: 'numeric' }), total = r.membership_total_sen + r.repair_total_sen, mem = r.bills.filter((b: any) => b.kind === 'membership'), rep = r.bills.filter((b: any) => b.kind !== 'membership');
  const G = ({ t }: { t: string }) => <tr className="gh"><th colSpan={3}>{t}</th></tr>, S = ({ t, n }: any) => <tr className="sub"><td colSpan={2}>{t}</td><td className="r">{rm(n)}</td></tr>, N = ({ t }: { t: string }) => <tr><td colSpan={3} className="none">{t}</td></tr>;
  return <Sheet name={`ROOMA-Owner-Statement-${r.owner.name}-${r.month}`} co={r.company} title="Owner Monthly Statement" noLabel="Reference No." no={`MS-${r.month.replace('-', '')}-${r.owner.id.replace(/-/g, '').slice(0, 6).toUpperCase()}`} foot={<>{r.company.company_name} · Owner Monthly Statement · {r.month}<br />This is a computer-generated statement. Charges are listed by invoice date and payments by date received.</>}>
    <Info rows={[['Owner', r.owner.name], ['Statement month', mon], ['Issued on', dmy(today())]]} />
    <div className="hero keep"><span>Total charges this month</span><b>{rm(total)}</b></div>
    <table className="rtb"><tbody><G t="Membership" />{mem.length ? mem.map((b: any) => <tr key={b.id}><td>{b.unit_name}<br /><small>{b.no}{b.cover_from && ` · ${dmy(b.cover_from)} to ${dmy(b.cover_to)}`}</small></td><td>{BST[b.status]}</td><td className="r">{rm(b.total_sen)}</td></tr>) : <N t="No membership charges this month" />}<S t="Membership total" n={r.membership_total_sen} />
      <G t="Repairs" />{rep.length ? rep.map((b: any) => <tr key={b.id}><td>{b.unit_name} · {KIND[b.kind]}<br /><small>{b.no}{b.ticket_no && ` · ${b.ticket_no}`}{b.kind === 'repair' && ` · Labour ${rm(b.labor_sen)} · Materials ${rm(b.material_sen)}`}{b.kind === 'repair' && b.other_sen > 0 && ` · Late fee ${rm(b.other_sen)}`}</small></td><td>{BST[b.status]}</td><td className="r">{rm(b.total_sen)}</td></tr>) : <N t="No repair charges this month" />}<tr><td colSpan={2}>of which labour</td><td className="r">{rm(r.labor_total_sen)}</td></tr><tr><td colSpan={2}>of which materials</td><td className="r">{rm(r.material_total_sen)}</td></tr><S t="Repairs total" n={r.repair_total_sen} />
      <tr className="fin"><td colSpan={2}>Total charges this month</td><td className="r">{rm(total)}</td></tr>
      <G t="Payments received this month" />{r.payments.length ? r.payments.map((p: any) => <tr key={p.receipt_no}><td>{p.unit_name} · {KIND[p.kind]}<br /><small>{p.receipt_no} · for {p.bill_no}</small></td><td>{dmy(p.paid_on)}</td><td className="r">{rm(p.amount_sen)}</td></tr>) : <N t="No payments received this month" />}<S t="Payments total" n={r.paid_total_sen} /></tbody></table>
    <div className="side keep"><h3>Summary</h3><div className="sg"><div><small>Repairs reported</small><b>{r.submitted}</b></div><div><small>Repairs completed</small><b>{r.completed}</b></div><div><small>Payments received</small><b>{rm(r.paid_total_sen)}</b></div><div><small>Outstanding as of {dmy(today())}</small><b>{rm(r.outstanding_sen)}</b></div></div></div>
    {r.tickets.length > 0 && <table className="rtb"><tbody><tr className="gh"><th>Job</th><th>Dates</th><th>Status</th></tr>{r.tickets.map((t: any) => <tr key={t.id}><td>{t.unit_name} · {loc(t.location, true)}<br /><small>{t.no}{t.is_warranty && ' · Warranty visit'}</small></td><td><small>Reported {dmy(t.created_at)}{t.completed_at && <><br />Completed {dmy(t.completed_at)}</>}</small></td><td>{TST[t.status]}</td></tr>)}</tbody></table>}</Sheet>;
}
