import { focusablesIn } from './pad-focus';
import { tabStep } from './plaza-keys';

/** Keeps a Tab press inside `root`, an open modal. */
export function trapTab(root: HTMLElement, event: KeyboardEvent): void {
  const list = focusablesIn(root);
  const next = tabStep(list.indexOf(document.activeElement as HTMLElement), list.length, event.shiftKey);
  if (next === null) return;
  event.preventDefault();
  list[next]!.focus();
}
