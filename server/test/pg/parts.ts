/**
 * Which database test files one CI job runs. The `economy-pg` jobs in .github/workflows/ci.yml run all parts at the
 * same time, each on its own new Postgres, with PG_PART set to `<part>/<parts>`. Every file has a database of its
 * own, so any file can be in any part: they are dealt out in turn, by name. A new file needs no entry anywhere.
 */
export function filesOfPart(files: readonly string[], part: string | undefined): string[] {
  const sorted = [...files].sort();
  if (!part) return sorted;
  const [, n, of] = /^([1-9]\d*)\/([1-9]\d*)$/.exec(part) ?? [];
  if (!n || Number(n) > Number(of)) throw new Error(`PG_PART=${part} is not a part. Write it like 2/3`);
  const mine = sorted.filter((_, i) => i % Number(of) === Number(n) - 1);
  if (!mine.length) throw new Error(`PG_PART=${part} has no file: there are only ${sorted.length}`);
  return mine;
}
