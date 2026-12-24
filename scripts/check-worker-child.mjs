// The process in which check-worker.mjs runs the check files. It gets one row at a time and answers
// with what check(record) returned. It has no environment, reads no file but this one and the check
// files, and starts no process: check-worker.mjs sets that when it starts it. A check that hangs or
// crashes ends this process and not the worker.

// A signal for the whole group, such as Ctrl+C, is the worker's to handle: it finishes its rows first.
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => {});
process.on('disconnect', () => process.exit(0));

process.on('message', async ({ n, file, record }) => {
  let check;
  try {
    const found = await import(file);
    check = found.check ?? found.default?.check;
  } catch {
    // Falls through: a file that does not load has no check.
  }
  if (typeof check !== 'function') return process.send({ n, fault: 'bad_file' });
  try {
    const { passed, winnerSeat, ticks, reason } = (await check(record)) ?? {};
    process.send({ n, result: { passed, winnerSeat, ticks, reason } });
  } catch {
    process.send({ n, fault: 'threw' });
  }
});

process.send({ ready: true });
