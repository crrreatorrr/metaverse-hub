/** The plaza's windows that can lie over the trip card. */
export interface Windows {
  /** The login screen. */
  gate: { isOpen(): boolean };
  /** The plaza's yes / no question. */
  guide: { readonly confirmOpen: boolean };
  /** The realm's own: the job list, the arcade picker, Sprotel. */
  content: { overlayOpen?(): boolean };
  feedback: { isOpen(): boolean };
  /** The wipe of a launch. */
  traveling: boolean;
}

/** Nobody sees the trip card now, so it neither counts nor takes a key (docs/contracts/social-travel.md §5.6). */
export function covered({ gate, guide, content, feedback, traveling }: Windows): boolean {
  return traveling || gate.isOpen() || guide.confirmOpen || Boolean(content.overlayOpen?.()) || feedback.isOpen();
}
