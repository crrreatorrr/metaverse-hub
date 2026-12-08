// Which Nakama a load or acceptance script talks to. There is no default: on a dev machine
// http://127.0.0.1:7350 is usually the developer's own stack, and these scripts create accounts,
// fill matches and (coop-acceptance) restart Nakama. Name the target with --url or NAKAMA_URL.

export const TARGET_HELP =
  'Name the Nakama to use: --url http://host:port or NAKAMA_URL=http://host:port. ' +
  'There is no default, because 127.0.0.1:7350 is usually your own dev stack.';

/**
 * The loopback Nakama on a GitHub Actions runner: the job's own throwaway compose stack, which
 * ci.yml starts before it runs coop-bots.ts and coop-acceptance.ts without NAKAMA_URL.
 */
export const CI_TARGET = 'http://127.0.0.1:7350';

export class TargetError extends Error {}

export function nakamaTarget(argv: readonly string[], env: Readonly<Record<string, string | undefined>>): string {
  const at = argv.indexOf('--url');
  let raw: string;
  if (at >= 0) {
    const value = argv[at + 1];
    if (!value || value.startsWith('--')) throw new TargetError(`--url needs a value. ${TARGET_HELP}`);
    raw = value.trim();
  } else {
    raw = (env.NAKAMA_URL ?? '').trim();
    if (!raw) {
      if (env.GITHUB_ACTIONS === 'true') return CI_TARGET;
      throw new TargetError(TARGET_HELP);
    }
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new TargetError(`"${raw}" is not an http(s) URL. ${TARGET_HELP}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new TargetError(`"${raw}" is not an http(s) URL. ${TARGET_HELP}`);
  }
  return raw.replace(/\/+$/, '');
}

/**
 * The script's target, or exit 2 with the reason. Also sets process.env.NAKAMA_URL, which
 * server/test/dup/harness.ts reads when it loads, so --url reaches the harness too.
 */
export function requireNakamaTarget(argv: readonly string[] = process.argv.slice(2), env: NodeJS.ProcessEnv = process.env): string {
  try {
    const target = nakamaTarget(argv, env);
    env.NAKAMA_URL = target;
    return target;
  } catch (error) {
    if (!(error instanceof TargetError)) throw error;
    console.error(error.message);
    process.exit(2);
  }
}
