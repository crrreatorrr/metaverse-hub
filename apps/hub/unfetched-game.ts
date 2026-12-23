import type { ServerResponse } from 'node:http';

/** Dev only: what `/play/<slug>/` shows when that game's web build has not been fetched. Vite would answer a blank 404. */
export function unfetchedGamePage(slug: string): string {
  return `<!doctype html>
<html lang="en">
  <head><meta charset="UTF-8" /><title>${slug}: not fetched</title></head>
  <body style="margin:0;padding:48px;background:#07060f;color:#eef3ff;font:16px/1.6 ui-sans-serif,system-ui,sans-serif">
    <h1 style="font-size:20px">This game has no local build yet</h1>
    <p>Dev server only. Run <code>npm run fetch:game -- ${slug}</code> in the hub repo, restart the dev server, then enter the portal again.</p>
    <p><a href="/hub/" style="color:#3de1ff">Return to hub</a></p>
    <script>history.replaceState(null, '', location.pathname); // drops the unused ticket</script>
  </body>
</html>
`;
}

export function sendUnfetchedGame(res: ServerResponse, slug: string): void {
  res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(unfetchedGamePage(slug));
}

/** The slug when `url` asks for the page itself (`/play/<slug>`, `/play/<slug>/`, its index.html), else null. */
export function gamePageSlug(url: string, slugs: readonly string[]): string | null {
  const path = url.split('?', 1)[0]!;
  return slugs.find((slug) => path === `/play/${slug}` || path === `/play/${slug}/` || path === `/play/${slug}/index.html`) ?? null;
}
