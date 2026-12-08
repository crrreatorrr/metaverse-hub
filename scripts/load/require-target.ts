// Import this first in a load script: it exits before the other imports load (the dup harness
// reads NAKAMA_URL and the HTTP key when it loads) unless a target is named. See target.ts.
import { requireNakamaTarget } from './target.ts';

export const NAKAMA_URL = requireNakamaTarget();
