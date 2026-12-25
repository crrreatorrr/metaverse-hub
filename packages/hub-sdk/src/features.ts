/**
 * What a hub server can do (0.17.0). `profile.get` lists the names; an older server lists none.
 * Any string is allowed, so an older SDK can hold a newer name.
 */
export type HubFeature =
  | 'identity.v1'
  | 'import.v1'
  | 'items.v1'
  | 'rewards.v1'
  | 'friends.v1'
  | 'party.v1'
  | 'ghosts.v1'
  | (string & {});

/** The features this SDK has code for. */
export const HUB_FEATURES: readonly HubFeature[] = ['identity.v1', 'import.v1', 'items.v1', 'rewards.v1', 'friends.v1', 'party.v1', 'ghosts.v1'];

/** Reads the `features` field of `profile.get`. Absent or malformed reads as an older server: none. */
export function readFeatures(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((name): name is string => typeof name === 'string' && /^[a-z0-9_.-]{1,40}$/.test(name));
}
