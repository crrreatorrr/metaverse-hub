// The text of the password reset mail.

const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** @param {string} text */
const escapeHtml = (text) => text.replace(/[&<>"']/g, (c) => ENTITIES[/** @type {keyof typeof ENTITIES} */ (c)]);

/**
 * A guest can give itself any username and then link somebody else's email. Without . : / and @ in it,
 * a name such as "https://prize.example" is no link in a mail we send.
 * @param {string} username
 */
const shownName = (username) => username.replace(/[\s\p{C}.:/\\@]/gu, '·').slice(0, 64);

/**
 * @param {{ username: string, link: string }} mail
 * @returns {{ subject: string, text: string, html: string }}
 */
export function resetMail({ username, link }) {
  const name = shownName(username);
  const lines = {
    ask: `Open this link to choose a new password for your Metaverse Hub account ${name}:`,
    once: 'It works once, for 30 minutes.',
    ignore: 'If you did not ask for this, ignore this mail. Your password stays the same.',
  };
  const href = escapeHtml(link);
  return {
    subject: 'Reset your Metaverse Hub password',
    text: `${lines.ask}\n\n${link}\n\n${lines.once}\n\n${lines.ignore}\n`,
    html: `<p>${escapeHtml(lines.ask)}</p>\n<p><a href="${href}">${href}</a></p>\n<p>${lines.once}</p>\n<p>${lines.ignore}</p>\n`,
  };
}
