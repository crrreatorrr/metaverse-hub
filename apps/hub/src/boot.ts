import { trackSoftKeyboard } from './core/soft-keyboard';
import { gate } from './login';

/** Paint the login gate while the realm's large chunk downloads. */
export function boot(load: () => Promise<unknown>, failureText: string): void {
  // From the first screen on: the login form needs it as much as chat does.
  trackSoftKeyboard();
  load().catch((error: unknown) => {
    console.error(error);
    gate.failed(failureText);
  });
}
