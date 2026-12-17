import nodemailer from 'nodemailer';

export function makeMailer(config) {
  if (!config.SMTP_HOST) return null;
  const transport = nodemailer.createTransport({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    secure: config.SMTP_SECURE === 'true',
    requireTLS: config.SMTP_SECURE !== 'true' && (config.SMTP_REQUIRE_TLS === 'true' ||
      (config.SMTP_REQUIRE_TLS !== 'false' && Boolean(config.SMTP_USER))),
    auth: config.SMTP_USER ? { user: config.SMTP_USER, pass: config.SMTP_PASS } : undefined,
    connectionTimeout: 5000,
    greetingTimeout: 5000,
    socketTimeout: 10000,
  });
  return ({ to, subject, text, messageId }) => transport.sendMail({ from: config.MAIL_FROM, to, subject, text, messageId });
}
