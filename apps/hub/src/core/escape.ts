export type EscAction = 'close-help' | 'close-account' | 'close-menu' | 'open-menu' | 'none';

/**
 * What Esc does in the plaza. An open menu closes first (it covers the HUD), then the Account
 * panel (it is drawn over the cards), then the "?" card, and only with none open does Esc open the
 * menu. Esc typed into a text field outside the menu does nothing.
 */
export function escAction(state: { menuOpen: boolean; helpOpen: boolean; accountOpen: boolean; typing: boolean }): EscAction {
  if (state.menuOpen) return 'close-menu';
  if (state.accountOpen) return 'close-account';
  if (state.helpOpen) return 'close-help';
  return state.typing ? 'none' : 'open-menu';
}
