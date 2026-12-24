// @metaverse/hub-sdk/mock: a lean sub-path (0.9.0). The root entry still exports everything.
export * from './mock-realtime';
// 0.17.0: a whole fake hub behind the real SDK. A game's copy has it only after `npm run vendor:sdk -- <repo> --with-mock`.
export { MOCK_HUB_URL, createMockHub } from '../mock/hub';
export { mockArrival, seedSocial } from '../mock/social';
export type { MockArrival, SocialGiven } from '../mock/social';
export type {
  MockEnterOptions,
  MockFailure,
  MockHub,
  MockHubOptions,
  MockItem,
  MockNetwork,
  MockPage,
  MockPageOptions,
  MockPlaza,
  MockPlayer,
} from '../mock/types';
