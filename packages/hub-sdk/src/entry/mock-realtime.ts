// The part of @metaverse/hub-sdk/mock that every vendored copy has: the realtime server of 0.9.0 for unit tests.
// In a copy without the mock hub, `/mock` is this file (scripts/vendor-sdk.mjs).
export { createMockRealtimeServer, mockLabelMatches } from '../realtime/mock';
export type { MockMatchDispatcher, MockMatchHandler, MockMatchmakerEntry, MockRealtimeServer } from '../realtime/mock';
export type { MockRealtimeServerOptions } from '../realtime/mock';
