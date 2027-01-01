import nodemailer from 'nodemailer';

export type RecoveryDelivery = {
  available(contact: string): boolean;
  send(contact: string, code: string): Promise<void>;
};

export function recoveryDelivery(): RecoveryDelivery {
  const { NETCONNECT_SMTP_URL: url, NETCONNECT_MAIL_FROM: sender,
    NETCONNECT_TWILIO_SID: sid, NETCONNECT_TWILIO_TOKEN: token, NETCONNECT_SMS_FROM: smsFrom } = process.env;
  const smtp = url && sender ? new URL(url) : null;
  if (smtp && !['smtp:', 'smtps:'].includes(smtp.protocol)) throw new Error('NETCONNECT_SMTP_URL harus smtp atau smtps.');
  const mail = smtp ? nodemailer.createTransport({
    host: smtp.hostname, port: smtp.port ? Number(smtp.port) : smtp.protocol === 'smtps:' ? 465 : 587,
    secure: smtp.protocol === 'smtps:', requireTLS: true,
    auth: smtp.username ? { user: decodeURIComponent(smtp.username), pass: decodeURIComponent(smtp.password) } : undefined,
    connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 10000,
  }) : null;
  return {
    available: contact => contact.includes('@') ? !!mail : !!(sid && token && smsFrom),
    async send(contact, code) {
      const text = `Kode NetConnect: ${code}. Berlaku 10 menit. Masukkan kode hanya di aplikasi NetConnect.`;
      if (contact.includes('@') && mail) {
        await mail.sendMail({ from: sender, to: contact, subject: 'Kode NetConnect', text });
      } else if (!contact.includes('@') && sid && token && smsFrom) {
        const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
          method: 'POST',
          redirect: 'error',
          headers: { Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}` },
          body: new URLSearchParams({ To: contact, From: smsFrom, Body: text }),
          signal: AbortSignal.timeout(10_000),
        });
        await response.body?.cancel();
        if (!response.ok) throw new Error('SMS delivery failed');
      }
    },
  };
}
