// A GET that tries again when GitHub or the line between has a bad moment: no answer, 429, or any 5xx.
// Every other answer is an answer, and the caller judges it. So a wrong file or a missing one fails at once.
export const WAITS = [2000, 5000, 10000];

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** Resolves with the status and the body of the last try. Rejects when that one had no answer. */
export async function fetchRetry(url, headers, { fetchImpl = globalThis.fetch, sleep = pause, waits = WAITS } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    const last = attempt === waits.length;
    try {
      const response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(20000) });
      const bytes = Buffer.from(await response.arrayBuffer());
      if (last || (response.status !== 429 && response.status < 500)) return { status: response.status, bytes };
    } catch (error) {
      if (last) throw error;
    }
    await sleep(waits[attempt]);
  }
}
