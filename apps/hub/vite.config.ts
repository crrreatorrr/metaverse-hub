import { execFileSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin, type UserConfig } from 'vite';
import { feedbackWorkerDev } from './feedback-worker-dev.ts';
import { nakamaServerKeyFromEnv } from './server-key.ts';
import { gamePageSlug, sendUnfetchedGame } from './unfetched-game.ts';

const nakama = 'http://127.0.0.1:7350';
const proxy = {
  '/v2': { target: nakama, changeOrigin: true },
  '/ws': { target: nakama, ws: true, changeOrigin: true },
};

/**
 * Real game web builds, pulled by `npm run fetch:games` into public/play/<slug>/
 * (gitignored). Slugs match GAME_URLS in src/games.ts; every game there needs a row
 * here, or its portal URL `/play/<slug>/` 404s in dev (apps/hub/test/vite-config.test.ts).
 * Served same-origin so the `#t=` ticket and the /v2 proxy work as they will on play.<domain>.
 */
const PLAY_ROOT = resolve(__dirname, 'public/play');
const PLAY_GAMES = [
  { slug: 'hpos10i', env: 'VITE_GAME_URL_HPOS10I' },
  { slug: 'nobu', env: 'VITE_GAME_URL_NOBU' },
  { slug: 'peoples-bitcoin', env: 'VITE_GAME_URL_PEOPLES_BITCOIN' },
  { slug: 'sproto-duel', env: 'VITE_GAME_URL_SPROTO_DUEL' },
  { slug: 'sproto-fighter', env: 'VITE_GAME_URL_SPROTO_FIGHTER' },
  { slug: 'sproto-arcade', env: 'VITE_GAME_URL_SPROTO_ARCADE' },
  { slug: 'sproto-coop-battle', env: 'VITE_GAME_URL_SPROTO_COOP_BATTLE' },
  { slug: 'sproto-open-world', env: 'VITE_GAME_URL_SPROTO_OPEN_WORLD' },
  { slug: 'sproto-racer', env: 'VITE_GAME_URL_SPROTO_RACER' },
] as const;

function fetchedBuild(slug: string): boolean {
  return existsSync(resolve(PLAY_ROOT, slug, 'index.html'));
}

/**
 * `/play/<slug>/` opens a fetched build's index.html. Without a fetched Sproto Duel
 * build, `/play/sproto-duel/` falls back to the M1 mock at play/sproto.
 */
function rewritePlay(url: string): string {
  const queryAt = url.indexOf('?');
  const path = queryAt === -1 ? url : url.slice(0, queryAt);
  const query = queryAt === -1 ? '' : url.slice(queryAt);
  for (const { slug } of PLAY_GAMES) {
    const base = `/play/${slug}`;
    if (path !== base && !path.startsWith(`${base}/`)) continue;
    if (fetchedBuild(slug)) return path === base || path === `${base}/` ? `${base}/index.html${query}` : url;
    if (slug !== 'sproto-duel') return url;
    const rest = path.slice(base.length);
    return `${rest === '' ? '/play/sproto/' : `/play/sproto${rest}`}${query}`;
  }
  return url;
}

/**
 * Dev only: a fetched build is served at /play/<slug>/, same origin as the plaza, so its
 * #t= ticket and /v2 calls reach the local Nakama. An explicit VITE_GAME_URL_* still wins.
 * Production builds keep play.<domain>.
 */
function preferFetchedBuilds(): void {
  for (const { slug, env } of PLAY_GAMES) {
    if (process.env[env] === undefined && fetchedBuild(slug)) process.env[env] = `/play/${slug}/`;
  }
}

/** Fetched builds are for local play. Production serves games from play.<domain>, so keep them out of dist. */
function dropFetchedBuilds(): Plugin {
  return {
      name: 'drop-fetched-builds',
      apply: 'build',
      closeBundle() {
        for (const { slug } of PLAY_GAMES) rmSync(resolve(__dirname, 'dist/play', slug), { recursive: true, force: true });
      },
    };
  }

/** Short commit for feedback notes: CI's GITHUB_SHA, else the local checkout, else `dev`. */
function hubBuild(command: string): string {
  if (command === 'serve') return 'dev';
  const sha = process.env.GITHUB_SHA;
  if (sha) return sha.slice(0, 10);
  try {
    return execFileSync('git', ['rev-parse', '--short=10', 'HEAD'], { cwd: __dirname, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || 'dev';
  } catch {
    return 'dev';
  }
}

function realmPages(): Plugin {
  let pages: string[] = [];
  return {
    name: 'realm-page-manifest',
    configResolved(config) {
      const input = config.build.rollupOptions.input;
      const entries = typeof input === 'string' ? [input] : Array.isArray(input) ? input : Object.values(input ?? {});
      pages = entries.flatMap(entry => {
        const match = entry.replaceAll('\\', '/').match(/\/realm\/([a-z0-9_-]+)\/index\.html$/);
        return match ? [`realm/${match[1]}/index.html`] : [];
      }).sort();
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'realm-pages.txt', source: pages.join('\n') + '\n' });
    },
  };
}

/** Dev only: a portal to a game with no fetched build says so. Sproto Duel falls back to the mock instead. */
function unfetchedGames(): Plugin {
  return {
    name: 'unfetched-games',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const slug = gamePageSlug(req.url ?? '', PLAY_GAMES.map((game) => game.slug));
        if (slug && slug !== 'sproto-duel' && !fetchedBuild(slug)) sendUnfetchedGame(res, slug);
        else next();
      });
    },
  };
}

  function redirectRoot(): Plugin {
    const redirect = (req: { url?: string }, res: { writeHead: (code: number, headers: Record<string, string>) => void; end: () => void }, next: () => void) => {
      if (req.url === '/' || req.url === '') {
        res.writeHead(302, { Location: '/hub/' });
        res.end();
        return;
      }
      if (req.url) req.url = rewritePlay(req.url);
      next();
    };
    return {
      name: 'redirect-root',
      configureServer(server) {
        server.middlewares.use(redirect);
      },
      configurePreviewServer(server) {
        server.middlewares.use(redirect);
      },
    };
  }

  // Plaza at /hub/. Portals open /play/<slug>/: a fetched real build, or the
  // Sproto Duel mock at /play/sproto/ until that build is fetched. Nakama at /v2.
  // The dev server key is inlined only for `vite dev`. Production builds take
  // VITE_NAKAMA_SERVER_KEY (shell or apps/hub/.env.<mode>), never embed the compose
  // default, and fail when it is empty.
  export default defineConfig(({ command, mode, isPreview }) => {
    if (command === 'serve') preferFetchedBuilds();
    return {
    base: '/',
    plugins: [unfetchedGames(), redirectRoot(), dropFetchedBuilds(), realmPages(), feedbackWorkerDev(nakama)],
    resolve: {
      alias: {
        // First: the plain name below would also match this sub-path.
        '@metaverse/hub-sdk/touch': resolve(__dirname, '../../packages/hub-sdk/src/entry/touch.ts'),
        '@metaverse/hub-sdk': resolve(__dirname, '../../packages/hub-sdk/src/index.ts'),
      },
    },
    server: {
      host: '127.0.0.1',
      port: 5173,
      strictPort: true,
      proxy,
    },
    preview: {
      proxy,
    },
    define: {
      __NAKAMA_SERVER_KEY__: JSON.stringify(nakamaServerKeyFromEnv({ command, mode, isPreview }, __dirname)),
      __HUB_BUILD__: JSON.stringify(hubBuild(command)),
    },
    build: {
      target: 'es2022',
      sourcemap: false,
      chunkSizeWarningLimit: 900,
      rollupOptions: {
        input: {
          hub: resolve(__dirname, 'hub/index.html'),
          admin: resolve(__dirname, 'admin/index.html'),
          sandbox: resolve(__dirname, 'realm/sandbox/index.html'),
          sproto: resolve(__dirname, 'play/sproto/index.html'),
        },
      },
    },
  } satisfies UserConfig;
});
