// Which Nakama a load or acceptance script talks to. There is no default: on a dev machine
// http://127.0.0.1:7350 is usually the developer's own stack, and these scripts create accounts,
// fill matches and (coop-acceptance) restart Nakama. Name the target with --url or NAKAMA_URL.
// Any address that is not this computer also needs --test-server <host> with exactly that host:
// the accounts these scripts make stay behind, so they must never reach the live server.

export const TARGET_HELP =
  'Name the Nakama to use: --url http://host:port or NAKAMA_URL=http://host:port. ' +
  'There is no default, because 127.0.0.1:7350 is usually your own dev stack.';

/**
 * The loopback Nakama on a GitHub Actions runner: the job's own throwaway compose stack, which
 * ci.yml starts before it runs coop-bots.ts and coop-acceptance.ts without NAKAMA_URL.
 */
export const CI_TARGET = 'http://127.0.0.1:7350';

export class TargetError extends Error {}

export const LIVE_RULE = 'These bots leave accounts behind and must never see the live server.';

/** The value after `name`, or null when the flag is absent. A flag without a value is refused. */
function flagValue(argv: readonly string[], name: string): string | null {
  const at = argv.indexOf(name);
  if (at < 0) return null;
  const value = argv[at + 1];
  if (!value || value.startsWith('--')) throw new TargetError(`${name} needs a value. ${TARGET_HELP}`);
  return value.trim();
}

/**
 * localhost, 127.x.x.x or [::1], read from the parsed URL, so `127.0.0.1.example.com` and
 * `http://127.0.0.1@example.com` are not this computer.
 */
export function isThisComputer(url: URL): boolean {
  return url.hostname === 'localhost' || url.hostname === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(url.hostname);
}

/** Refuses a host that is not this computer unless `--test-server` names exactly the same host. */
function checkTestServer(url: URL, named: string | null): void {
  if (named === null) {
    if (isThisComputer(url)) return;
    throw new TargetError(
      `Stopped before the first request: ${url.host} is not this computer. ${LIVE_RULE} ` +
        'Only for a temporary test server: name its host again with --test-server <host>.',
    );
  }
  const host = named.toLowerCase();
  if (host === url.hostname || host === url.host) return;
  throw new TargetError(
    `Stopped before the first request: --test-server says "${named}", but the address goes to ${url.host}. ${LIVE_RULE} ` +
      'Both must name exactly the same host, without http:// and without a path.',
  );
}

export function nakamaTarget(argv: readonly string[], env: Readonly<Record<string, string | undefined>>): string {
  const named = flagValue(argv, '--test-server');
  let raw = flagValue(argv, '--url');
  if (raw === null) {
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
  checkTestServer(url, named);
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
