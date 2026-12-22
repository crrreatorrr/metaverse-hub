/** Pure keyboard rules for the plaza, its menu and its dialogs, so the node tests can check them. */

export interface KeyLike {
  code: string;
  key: string;
  repeat: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}

/**
 * What a key does in the 18+ question. `native`: leave it to the browser (a focused button handles its
 * own Enter and Space). `ignore`: swallow it. A held key never answers.
 */
export type ConfirmKey = 'yes' | 'no' | 'native' | 'ignore';

export function confirmKey(event: KeyLike, onButton: boolean): ConfirmKey {
  // Browsers click a focused button again for every repeat of a held Enter.
  if (event.repeat) return event.key === 'Tab' ? 'native' : 'ignore';
  if (event.ctrlKey || event.metaKey || event.altKey) return 'native';
  if (event.code === 'Escape' || event.key === 'Escape' || event.code === 'KeyN') return 'no';
  if (event.code === 'KeyY') return 'yes';
  if (event.code === 'Enter' || event.code === 'NumpadEnter') return onButton ? 'native' : 'yes';
  return 'native';
}

/**
 * Shortcuts are not movement. macOS sends no keyup for a key pressed with Cmd, so it would stay held.
 * Ctrl and Alt only rule out letters and digits: the arrows still walk with them down.
 */
export function isShortcut(event: KeyLike): boolean {
  if (event.metaKey) return true;
  return (event.ctrlKey || event.altKey) && /^(?:Key|Digit)/.test(event.code);
}

export function isMetaKey(event: { code: string; key: string }): boolean {
  return event.key === 'Meta' || event.code.startsWith('Meta');
}

/**
 * Where Tab goes inside a modal: the index to focus, or null when the browser's own step stays inside.
 * `from` is -1 when focus is outside the modal.
 */
export function tabStep(from: number, count: number, back: boolean): number | null {
  if (count === 0) return null;
  if (from < 0) return back ? count - 1 : 0;
  if (back) return from === 0 ? count - 1 : null;
  return from === count - 1 ? 0 : null;
}
