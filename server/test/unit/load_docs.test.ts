// The commands in docs/operations/load-test.md must work when they are pasted into a terminal. zsh, the
// shell on a Mac, does not know comments there: it reads an apostrophe in one as an open quote, and
// nothing after it runs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FRIENDS_WITHIN_MS } from '../../../scripts/load/friend-watch';
import { PASS } from '../../../scripts/load/meter';
import { DEFAULTS, seconds, USAGE } from '../../../scripts/load/plan';

const page = readFileSync(new URL('../../../docs/operations/load-test.md', import.meta.url), 'utf8');
const blocks = [...page.matchAll(/```bash\n([\s\S]*?)```/g)].map((match) => match[1]!.trimEnd().split('\n'));
assert.ok(blocks.length >= 3);
for (const lines of blocks) for (const line of lines) assert.doesNotMatch(line, /(^|\s)#/, `a comment in a block that gets pasted: ${line}`);
// `read` takes the next line that is pasted for the key.
const key = blocks.filter((lines) => lines.some((line) => /\bread -rs\b/.test(line)));
assert.deepEqual(key, [['read -rs NAKAMA_SERVER_KEY && export NAKAMA_SERVER_KEY']]);

// The table of options shows the defaults the script has.
const { plaza, pb, coop, solo } = DEFAULTS.players;
const row = (options: string): string => page.split('\n').find((line) => line.startsWith(`| ${options} |`))?.split('|')[2]?.trim() ?? '';
assert.equal(row('`--plaza`, `--pb`, `--coop`, `--solo`'), [plaza, pb, coop, solo].join(', '));
assert.equal(seconds(row('`--ramp`').replaceAll('`', ''), 'ramp'), DEFAULTS.rampS);
assert.equal(seconds(row('`--hold`').replaceAll('`', ''), 'hold'), DEFAULTS.holdS);
assert.equal(row('`--step`, `--steps`, `--step-hold`').replaceAll('`', ''), `${DEFAULTS.step}, ${DEFAULTS.steps}, ${DEFAULTS.stepHoldS / 60}m`);
assert.equal(DEFAULTS.social, true);
assert.equal(row('`--without social`'), 'not set');
// The limits on the page are the script's.
assert.ok(page.includes(`| 95% of answers under ${PASS.p95Ms} ms; \`account.claim\` and \`log-in\` under ${PASS.passwordMs / 1000} s |`));
assert.ok(page.includes(`| errors and lost connections under ${PASS.errorShare * 100}% |`));
assert.ok(page.includes(`${FRIENDS_WITHIN_MS / 1000} seconds`));
// Every option of the script is in the table, and no other.
const listed = page.split('\n').filter((line) => line.startsWith('| `--')).flatMap((line) => [...line.split('|')[1]!.matchAll(/`(--[a-z-]+)/g)].map((match) => match[1]!));
assert.deepEqual(listed.sort(), [...USAGE.matchAll(/^ +(--[a-z-]+)/gm)].map((match) => match[1]!).sort());
console.log('load docs ok');
