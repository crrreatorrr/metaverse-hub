// What the mail worker needs from an email service (docs/contracts/sign-in-import.md §4.8).
// Types only: the server runs scripts/mail-worker.mjs with plain `node` and no build step, and not
// every Node 22 loads .ts. The providers are in providers.mjs.
export interface OutgoingMail {
  /** Mail row id. As an idempotency key only together with a hash of `text`: every try has a new link. */
  id: string;
  to: string;
  subject: string;
  text: string;
  html?: string;
}
export type MailResult = { ok: true; providerId?: string } | { ok: false; retry: boolean; error: string };
export interface EmailProvider {
  readonly name: string;
  send(mail: OutgoingMail): Promise<MailResult>;
}
