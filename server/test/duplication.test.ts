import { main } from './dup/suite.ts';

await main();
// A test that throws skips its own cleanup, so a realtime socket or timer it opened can keep node
// running long after the summary, until CI's job timeout kills it. Every result is reported by now.
process.exit(process.exitCode ?? 0);
