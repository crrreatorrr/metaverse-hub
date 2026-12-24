// The email providers mail-worker.mjs can use, by their MAIL_PROVIDER name. The owner's provider will
// be one more file here and one more line in PROVIDERS (deploy/README.md, "Password reset mail").

/** @typedef {import('./provider.ts').EmailProvider} EmailProvider */
/** @typedef {import('./provider.ts').OutgoingMail} OutgoingMail */
/** @typedef {import('./provider.ts').MailResult} MailResult */

/**
 * Prints the mail, link and all, in place of sending it. For development.
 * @param {(text: string) => void} [print]
 * @returns {EmailProvider}
 */
export function logProvider(print = console.log) {
  return {
    name: 'log',
    async send(mail) {
      print(`----- mail ${mail.id} -----\nTo: ${mail.to}\nSubject: ${mail.subject}\n\n${mail.text}\n----- end of mail -----`);
      return { ok: true };
    },
  };
}

/**
 * Keeps the mails in `sent`. For tests; `answer` decides what happens to each one.
 * @param {(mail: OutgoingMail) => MailResult | Promise<MailResult>} [answer]
 * @returns {EmailProvider & { sent: OutgoingMail[] }}
 */
export function memoryProvider(answer = () => ({ ok: true })) {
  /** @type {OutgoingMail[]} */
  const sent = [];
  return {
    name: 'memory',
    sent,
    async send(mail) {
      sent.push(mail);
      return answer(mail);
    },
  };
}

/**
 * `localOnly` providers send nothing, and `log` prints the link, so the worker takes them only for a
 * hub on this computer.
 * @type {Record<string, { localOnly: boolean, create: (env: Record<string, string | undefined>) => EmailProvider }>}
 */
export const PROVIDERS = {
  log: { localOnly: true, create: () => logProvider() },
  memory: { localOnly: true, create: () => memoryProvider() },
};
