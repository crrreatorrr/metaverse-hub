import type { GameId, NakamaClient, RelicId } from '@metaverse/hub-sdk';
import type { Sprite, Vector3 } from 'three';
import type { Engine, EngineOptions } from './engine';
import type { Collider } from '../collider';
import type { PortalConfig } from '../config';
import type { PetStoreApi } from '../v2/sprotel-store';

import type { RealmId } from './realm-id';
export { REALM_IDS, type RealmId } from './realm-id';
export interface SpawnPoint { x: number; y: number; z: number; yaw: number }
export interface FrameState { moving: boolean; sprint: boolean; position: Vector3 }
export interface RealmContext {
  engine: Engine;
  /** Sprotel's shelf (pets.store, pets.buy) on the hub session. Absent in realms without a shop. */
  petStore?: PetStoreApi;
  /**
   * A pet was bought at the shelf: `owned` is the account's pet list from the server. `deploy` is
   * false when the answer arrived after the shelf closed.
   */
  onPetBought?(id: string, owned: readonly string[], deploy: boolean): void;
  /** Puts a line in this player's own chat log, for news that has no panel open to say it. */
  notice?(text: string): void;
  pageFor(id: GameId): string | null;
  travel(game: { id: GameId; label: string; color: string }): void;
  releasePointer(): void;
  isBlocked(): boolean;
}
export interface Interaction {
  /** Evaluated in realm order; the first active prompt wins. */
  active(): boolean;
  prompt(): string;
  showLook?: boolean;
  key?: string;
  interact?(): void;
}
export interface RealmContent {
  collider: Collider;
  cameraFloor(position: Vector3): number;
  update(dt: number, state: FrameState): void;
  onRelicsChanged?(relics: readonly RelicId[]): void;
  interactions?: readonly Interaction[];
  portals?: readonly PortalConfig[];
  portalsEnabled?(): boolean;
  labels?: readonly Sprite[];
  groundHeight?(position: Vector3): number;
  consumeWarp?(): SpawnPoint | null;
  handleKey?(event: KeyboardEvent): boolean;
  /** A realm overlay (the arcade picker) is open: it takes the controller and the avatar stands. */
  overlayOpen?(): boolean;
  /** A controller (true) or the keyboard / mouse (false) was the last device used: overlays switch prompts. */
  setPadPrompts?(on: boolean): void;
  /** `token` is the one the session opened with; `freshToken` renews it near expiry, so use that for later calls. */
  onSession?(session: { client: NakamaClient; token: string; freshToken(): Promise<string> }): Promise<void>;
  /**
   * Owned items and hub gates from `profile.get`. `missing` is never included.
   * `pet` is the server's active follower, or null.
   */
  onInventory?(inventory: {
    items: readonly string[];
    gates: readonly { gateId: string; unlocked: boolean; lockedHintPool: string | null }[];
    pet: string | null;
  }): void;
  /** Places worth a HUD marker (game entrances, the Bar), in world space. */
  waypoints?(): readonly { id: string; label: string; x: number; y: number; z: number }[];
  /** The player is at a game launcher that is not a ring (the Bar cabinet): counts as reaching a gate. */
  atLauncher?(): boolean;
}
export interface RealmDefinition {
  id: RealmId;
  engine: EngineOptions;
  loadingText: string;
  welcome: string;
  build(ctx: RealmContext): Promise<RealmContent>;
  spawn(hash: string): SpawnPoint;
}
