import { ApiError, env, isProd } from './core.ts';

export interface Mail { to: string; subject: string; text: string }
/** 只在開發／測試環境使用：Email 不寄出，存在這裡讓測試讀取。 */
export const outbox: Mail[] = [];
const captured = () => !isProd() && env('EMAIL_MODE') === 'capture';
export const emailReady = () => captured() || !!(env('RESEND_API_KEY') && env('EMAIL_FROM'));

export async function send(m: Mail) {
  if (captured()) { outbox.push(m); if (env('EMAIL_LOG')) console.log('MAIL ' + JSON.stringify(m)); return; }
  if (!emailReady()) throw new ApiError(503, 'email_not_configured');
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST', headers: { authorization: `Bearer ${env('RESEND_API_KEY')}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from: env('EMAIL_FROM'), to: [m.to], subject: m.subject, text: m.text }),
  });
  if (!r.ok) { console.error('email failed', r.status, await r.text()); throw new ApiError(502, 'email_failed'); }
}

const block = (zh: string, ms: string, en: string, link: string) => `${zh}\n${ms}\n${en}\n\n${link}\n\nROOMA MANAGE`;
export const mails = {
  verify: (link: string) => ({ subject: 'ROOMA MANAGE — 驗證 Email / Sahkan e-mel / Verify email', text: block(
    '請按以下連結驗證 Email 並設定密碼。連結 24 小時內有效，只能使用一次。',
    'Tekan pautan ini untuk mengesahkan e-mel dan menetapkan kata laluan. Sah 24 jam, sekali guna sahaja.',
    'Open this link to verify your email and set a password. Valid for 24 hours, one use only.', link) }),
  exists: (link: string) => ({ subject: 'ROOMA MANAGE — 你已有帳戶 / Akaun sudah wujud / You already have an account', text: block(
    '這個 Email 已經有帳戶，不需要重新註冊。忘記密碼請按以下連結重設（1 小時內有效，只能使用一次）。',
    'E-mel ini sudah mempunyai akaun. Tekan pautan ini untuk menetapkan semula kata laluan (sah 1 jam, sekali guna).',
    'This email already has an account. Open this link to reset your password (valid for 1 hour, one use only).', link) }),
  reset: (link: string) => ({ subject: 'ROOMA MANAGE — 重設密碼 / Tetapkan semula kata laluan / Reset password', text: block(
    '請按以下連結重設密碼。連結 1 小時內有效，只能使用一次。如果不是你要求的，不用理會。',
    'Tekan pautan ini untuk menetapkan semula kata laluan. Sah 1 jam, sekali guna. Abaikan jika bukan anda yang minta.',
    'Open this link to reset your password. Valid for 1 hour, one use only. Ignore this if you did not ask for it.', link) }),
  invite: (link: string) => ({ subject: 'ROOMA MANAGE — 帳戶邀請 / Jemputan akaun / Account invitation', text: block(
    '你獲邀使用 ROOMA MANAGE。請按以下連結設定密碼。連結 72 小時內有效，只能使用一次。',
    'Anda dijemput menggunakan ROOMA MANAGE. Tekan pautan ini untuk menetapkan kata laluan. Sah 72 jam, sekali guna.',
    'You are invited to ROOMA MANAGE. Open this link to set your password. Valid for 72 hours, one use only.', link) }),
};
