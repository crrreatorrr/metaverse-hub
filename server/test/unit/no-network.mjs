// Preloaded by load_target.test.ts: any fetch or WebSocket in the child process throws, so a load
// script that got past its target guard fails here instead of reaching a server.
const blocked = () => {
  throw new Error('network blocked in load_target.test.ts');
};
globalThis.fetch = blocked;
globalThis.WebSocket = class {
  constructor() {
    blocked();
  }
};
