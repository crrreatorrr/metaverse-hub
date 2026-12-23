/**
 * Why a hub session ended.
 * - `expired`: its 6 hour limit was reached.
 * - `superseded`: the player opened a game somewhere else.
 * - `signed_out`: the player signed out or reset the password, or the login itself has expired.
 * - `closed`: closed for another reason, or an older server gave none.
 */
export type SessionEndReason = 'expired' | 'superseded' | 'signed_out' | 'closed';

export type HubSessionState =
  | { status: 'none' }
  /** `leaseUntil`: this page's clock (epoch ms) when the session reaches its limit. Absent from an older server. */
  | { status: 'live'; leaseUntil?: number }
  /**
   * `savesContinue`: cloud saves still work, only earning stopped. False for `signed_out`, and for `closed`
   * when a hub older than 0.17.0 refused a waiting reward during `init`: the game then runs standalone.
   */
  | { status: 'ended'; reason: SessionEndReason; savesContinue: boolean };

/** The words every game shows when the session ends. `device`: cloud saves have stopped too. They name no reward: not every game pays Tickets or Relics. */
export const SESSION_ENDED_TEXT: Readonly<Record<'saved' | 'device', string>> = Object.freeze({
  saved: 'Your hub session has ended. Your progress is saved. Sign in again to keep earning rewards.',
  device: 'Your hub session has ended. Your progress is kept on this device until you sign in. Sign in again to keep earning rewards.',
});
