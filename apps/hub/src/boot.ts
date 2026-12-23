import { trackSoftKeyboard } from './core/soft-keyboard';
import { gate, type PlazaLogin } from './login';
import { hasResetLink, startReset, takeResetToken } from './reset';
import { gamePage, startSignIn } from './signin';
import { parseSignIn } from './travel';

/**
 * Paint the login gate while the realm's large chunk downloads. Signing in for a game never downloads
 * it, and a password reset only once the player goes on to log in.
 */
export function boot(load: () => Promise<unknown>, failureText: string): void {
  // From the first screen on: the login form needs it as much as chat does.
  trackSoftKeyboard();
  // A reset link pasted into an open plaza changes only the fragment, which loads nothing.
  window.addEventListener('hashchange', () => {
    if (hasResetLink(window.location) || parseSignIn(window.location.hash)) window.location.reload();
  });

  const openPlaza = (login?: PlazaLogin): void => {
    gate.open(login);
    load().catch((error: unknown) => {
      console.error(error);
      gate.failed(failureText);
    });
  };

  const token = takeResetToken(window.location, window.history);
  if (token !== null) {
    startReset(gate, token, openPlaza);
    return;
  }
  const request = parseSignIn(window.location.hash);
  const page = request && gamePage(request.game);
  if (request && page) startSignIn(gate, request, page);
  else openPlaza();
}
