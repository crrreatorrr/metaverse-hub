// @metaverse/hub-sdk/mock: a lean sub-path (0.9.0). The root entry still exports everything.
export { createMockRealtimeServer, mockLabelMatches } from '../realtime/mock';
export type { MockMatchDispatcher, MockMatchHandler, MockMatchmakerEntry, MockRealtimeServer } from '../realtime/mock';
export type { MockRealtimeServerOptions } from '../realtime/mock';
// 0.17.0: a whole fake hub behind the real SDK.
export { MOCK_HUB_URL, createMockHub } from '../mock/hub';
export { mockArrival, seedSocial } from '../mock/social';
export type { MockArrival, SocialGiven } from '../mock/social';
export type {
  MockEnterOptions,
  MockFailure,
  MockHub,
  MockHubOptions,
  MockPage,
  MockPageOptions,
  MockPlaza,
  MockPlayer,
} from '../mock/types';
