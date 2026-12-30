import { ApiError, env, isProd } from './core.ts';

export interface Mail { to: string; subject: string; text: string }
/** 只在开发／测试环境使用：Email 不寄出，存在这里让测试读取。 */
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
  reset: (link: string) => ({ subject: 'ROOMA MANAGE — 重设密码 / Tetapkan semula kata laluan / Reset password', text: block(
    '请按以下链接重设密码。链接 1 小时内有效，只能使用一次。如果不是你要求的，不用理会。',
    'Tekan pautan ini untuk menetapkan semula kata laluan. Sah 1 jam, sekali guna. Abaikan jika bukan anda yang minta.',
    'Open this link to reset your password. Valid for 1 hour, one use only. Ignore this if you did not ask for it.', link) }),
  invite: (link: string) => ({ subject: 'ROOMA MANAGE — 账户邀请 / Jemputan akaun / Account invitation', text: block(
    '你获邀使用 ROOMA MANAGE。请按以下链接设定密码。链接 72 小时内有效，只能使用一次。',
    'Anda dijemput menggunakan ROOMA MANAGE. Tekan pautan ini untuk menetapkan kata laluan. Sah 72 jam, sekali guna.',
    'You are invited to ROOMA MANAGE. Open this link to set your password. Valid for 72 hours, one use only.', link) }),
};
