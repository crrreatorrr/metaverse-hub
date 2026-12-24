/**
 * How a game adds progress made before sign-in to an account (0.17.0). Every game writes and tests
 * its own: `ProgressModel.merge` is not safe here, because it may let the device copy replace a story.
 */
export interface ProgressImport<T> {
  /**
   * The account's progress with this device's added, or null when there is nothing to add. It must
   * keep everything in `account`, leave out what may not be imported (Tickets, Relics, items, board
   * times, "already paid" marks), and give null when run again on its own result.
   */
  from(device: T, account: T): T | null;
  /** Short lines for the question, for example "3 levels". */
  summary?(device: T, account: T): string[];
}

export interface ImportOffer {
  accountName: string;
  summary: string[];
  /**
   * `imported`: added and in the cloud. `pending`: added here, but the hub does not have all of it
   * yet; the next visit finishes the job, and asks again only if something is still missing.
   * `failed`: nothing changed.
   */
  accept(): Promise<'imported' | 'pending' | 'failed'>;
  /** "Not mine": this device does not ask this account again. Nothing is stored on the account. */
  decline(): Promise<void>;
}

/**
 * The words every game shows for the import question. `question` is plain text with the account's name
 * in it: put it on the page as text, never as HTML.
 */
export const IMPORT_TEXT = Object.freeze({
  question({ accountName, summary }: Pick<ImportOffer, 'accountName' | 'summary'>): string {
    const what = summary.length ? ` ${summary.join(', ')}.` : '';
    return `Add progress from this device to ${accountName}?${what} You can do this once for each game. If you choose Not mine, we will not ask again on this device.`;
  },
  accept: 'Add it',
  decline: 'Not mine',
});
