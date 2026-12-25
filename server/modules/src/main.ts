// A guarded RPC never throws (SRV-017): hub codes and { message, code } refusals become JSON
// { error, message } answers, and anything else is logged here and answered as
// { error: "rpc_failed", message: "internal", status: 500 } with no error text or stack. Nakama
// attaches the throw site's stack to any thrown value, so only an answer keeps it from the client.
function guard(fn: nkruntime.RpcFunction, ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return HubRpc.guard(fn, ctx, logger, nk, payload);
}

// Client storage APIs write nothing. Saves, progress, pets and loadouts all go through RPCs, and
// neither the hub nor any game calls the storage API, so the allow-list of collections a client
// may write or delete is empty. The protected collections keep their own refusal codes.
var CLIENT_STORAGE_COLLECTIONS: { [collection: string]: boolean } = {};

function beforeClientStorage(_ctx: nkruntime.Context, _logger: nkruntime.Logger, _nk: nkruntime.Nakama, data: { [key: string]: unknown }): { [key: string]: unknown } {
  var entries = (data.objects || data.objectIds || []) as { collection?: string; key?: string }[];
  for (var i = 0; i < entries.length; i++) {
    var collection = entries[i].collection;
    if (collection === "coop_verified_progress") {
      throw { message: "coop_progress_server_only", code: 7 };
    }
    if (collection === "pets" || (collection === "loadout" && entries[i].key === "hub")) {
      throw { message: "pet_storage_rpc_only", code: 7 };
    }
    if (typeof collection !== "string" || !Object.prototype.hasOwnProperty.call(CLIENT_STORAGE_COLLECTIONS, collection)) {
      throw { message: "storage_rpc_only", code: 7 };
    }
  }
  return data;
}

// The hub has no groups. Clients cannot create, edit or join one, or add or promote members.
function beforeGroupsClosed(_ctx: nkruntime.Context, _logger: nkruntime.Logger, _nk: nkruntime.Nakama, _data: { [key: string]: unknown }): { [key: string]: unknown } {
  throw { message: "groups_closed", code: 7 };
}

function rpcHealthcheck(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubRpc.health, ctx, logger, nk, payload);
}

function rpcProfile(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubRpc.profile, ctx, logger, nk, payload);
}

function rpcPortalEnter(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubRpc.portalEnter, ctx, logger, nk, payload);
}

function rpcSessionEvent(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubRpc.sessionEvent, ctx, logger, nk, payload);
}

function rpcSaveGet(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubRpc.saveGet, ctx, logger, nk, payload);
}

function rpcSavePut(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubRpc.savePut, ctx, logger, nk, payload);
}

function rpcPetCatalog(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubPets.catalog, ctx, logger, nk, payload);
}

function rpcPetStore(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubRpc.petStore, ctx, logger, nk, payload);
}

function rpcPetBuy(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubRpc.petBuy, ctx, logger, nk, payload);
}

function rpcSessionClaim(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubLease.claim, ctx, logger, nk, payload);
}

function rpcSessionHeartbeat(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubLease.heartbeat, ctx, logger, nk, payload);
}

// >>> area: inventory
function rpcInventoryGet(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubInventory.get, ctx, logger, nk, payload);
}

function rpcLoadoutEquip(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubInventory.equip, ctx, logger, nk, payload);
}
// <<< area: inventory

function rpcLoadoutSetHub(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubPets.setHub, ctx, logger, nk, payload);
}

function rpcSessionClose(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubRpc.sessionClose, ctx, logger, nk, payload);
}

function rpcScoreSubmit(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubRpc.scoreSubmit, ctx, logger, nk, payload);
}

function rpcLeaderboardTop(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubBoards.top, ctx, logger, nk, payload);
}

function rpcTicketsEarn(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubRpc.ticketsEarn, ctx, logger, nk, payload);
}

function rpcTicketsExchange(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubRpc.ticketsExchange, ctx, logger, nk, payload);
}

function rpcTicketsSpend(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubRpc.ticketsSpend, ctx, logger, nk, payload);
}

function rpcTicketsSell(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubRpc.ticketsSell, ctx, logger, nk, payload);
}

function rpcTicketsBalance(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubRpc.ticketsBalance, ctx, logger, nk, payload);
}

function rpcTicketsBalances(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubRpc.ticketsBalances, ctx, logger, nk, payload);
}

function rpcVerseExchange(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubRpc.verseExchange, ctx, logger, nk, payload);
}

function rpcRecoveryCreate(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubRpc.recoveryCreate, ctx, logger, nk, payload);
}

function rpcRecoveryRedeem(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubRpc.recoveryRedeem, ctx, logger, nk, payload);
}

function rpcVerseBoard(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubRpc.verseBoard, ctx, logger, nk, payload);
}

function rpcAccountClaim(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubRpc.accountClaim, ctx, logger, nk, payload);
}

// >>> area: identity
function rpcAccountResetStatus(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubIdentity.resetStatus, ctx, logger, nk, payload);
}

function rpcAccountResetRequest(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubIdentity.resetRequest, ctx, logger, nk, payload);
}

function rpcAccountResetConfirm(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubIdentity.resetConfirm, ctx, logger, nk, payload);
}

function rpcAccountMailClaim(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubIdentity.mailClaim, ctx, logger, nk, payload);
}

function rpcAccountMailDone(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubIdentity.mailDone, ctx, logger, nk, payload);
}

function rpcAccountSignOut(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubIdentity.signOut, ctx, logger, nk, payload);
}

function rpcAccountMatureSet(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubIdentity.matureSet, ctx, logger, nk, payload);
}

function rpcAccountImportGet(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubIdentity.importGet, ctx, logger, nk, payload);
}

function rpcAccountImportDecide(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubIdentity.importDecide, ctx, logger, nk, payload);
}
// <<< area: identity

function rpcSprotoDevReplay(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(SprotoDuel.rpcReplay, ctx, logger, nk, payload);
}

function rpcHubJoin(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubRealtimeRpc.join, ctx, logger, nk, payload);
}

function rpcHubPresence(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubRealtimeRpc.presence, ctx, logger, nk, payload);
}

function rpcHubChampions(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubRealtimeRpc.champions, ctx, logger, nk, payload);
}

function rpcChatReport(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubRealtimeRpc.report, ctx, logger, nk, payload);
}

type HubState = HubMatch.State;
function hubInit(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, params: { [key: string]: unknown }) {
  return HubMatch.handler.matchInit(ctx, logger, nk, params);
}
function hubJoinAttempt(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, dispatcher: nkruntime.MatchDispatcher, tick: number, state: HubState, presence: nkruntime.Presence, metadata: { [key: string]: unknown }) {
  return HubMatch.handler.matchJoinAttempt(ctx, logger, nk, dispatcher, tick, state, presence, metadata);
}
function hubJoin(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, dispatcher: nkruntime.MatchDispatcher, tick: number, state: HubState, presences: nkruntime.Presence[]) {
  return HubMatch.handler.matchJoin(ctx, logger, nk, dispatcher, tick, state, presences);
}
function hubLeave(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, dispatcher: nkruntime.MatchDispatcher, tick: number, state: HubState, presences: nkruntime.Presence[]) {
  return HubMatch.handler.matchLeave(ctx, logger, nk, dispatcher, tick, state, presences);
}
function hubLoop(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, dispatcher: nkruntime.MatchDispatcher, tick: number, state: HubState, messages: nkruntime.MatchMessage[]) {
  return HubMatch.handler.matchLoop(ctx, logger, nk, dispatcher, tick, state, messages);
}
function hubTerminate(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, dispatcher: nkruntime.MatchDispatcher, tick: number, state: HubState, graceSeconds: number) {
  return HubMatch.handler.matchTerminate(ctx, logger, nk, dispatcher, tick, state, graceSeconds);
}
function hubSignal(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, dispatcher: nkruntime.MatchDispatcher, tick: number, state: HubState, data: string) {
  return HubMatch.handler.matchSignal(ctx, logger, nk, dispatcher, tick, state, data);
}

type DuelState = SprotoDuel.DuelState;
// Nakama resolves match handlers by top-level function name, so each callback is a named wrapper.
function sprotoDuelInit(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, params: { [key: string]: unknown }) {
  return SprotoDuel.handler.matchInit(ctx, logger, nk, params);
}
function sprotoDuelJoinAttempt(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, dispatcher: nkruntime.MatchDispatcher, tick: number, state: DuelState, presence: nkruntime.Presence, metadata: { [key: string]: unknown }) {
  return SprotoDuel.handler.matchJoinAttempt(ctx, logger, nk, dispatcher, tick, state, presence, metadata);
}
function sprotoDuelJoin(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, dispatcher: nkruntime.MatchDispatcher, tick: number, state: DuelState, presences: nkruntime.Presence[]) {
  return SprotoDuel.handler.matchJoin(ctx, logger, nk, dispatcher, tick, state, presences);
}
function sprotoDuelLeave(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, dispatcher: nkruntime.MatchDispatcher, tick: number, state: DuelState, presences: nkruntime.Presence[]) {
  return SprotoDuel.handler.matchLeave(ctx, logger, nk, dispatcher, tick, state, presences);
}
function sprotoDuelLoop(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, dispatcher: nkruntime.MatchDispatcher, tick: number, state: DuelState, messages: nkruntime.MatchMessage[]) {
  return SprotoDuel.handler.matchLoop(ctx, logger, nk, dispatcher, tick, state, messages);
}
function sprotoDuelTerminate(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, dispatcher: nkruntime.MatchDispatcher, tick: number, state: DuelState, graceSeconds: number) {
  return SprotoDuel.handler.matchTerminate(ctx, logger, nk, dispatcher, tick, state, graceSeconds);
}
function sprotoDuelSignal(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, dispatcher: nkruntime.MatchDispatcher, tick: number, state: DuelState, data: string) {
  return SprotoDuel.handler.matchSignal(ctx, logger, nk, dispatcher, tick, state, data);
}
// The one matchmaker hook Nakama allows. Games route through HubGames.register (Contract C4).
function hubMatchmakerMatched(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, matches: nkruntime.MatchmakerResult[]): string | void {
  return HubRt.onMatched(ctx, logger, nk, matches);
}

function rtBeforeMatchmakerAdd(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, envelope: nkruntime.Envelope): nkruntime.Envelope | void {
  return HubRt.beforeMatchmakerAdd(ctx, logger, nk, envelope);
}

function rtBeforeMatchCreate(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, envelope: nkruntime.Envelope): nkruntime.Envelope | void {
  return HubRt.beforeMatchCreate(ctx, logger, nk, envelope);
}

function rtBeforeChannelJoin(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, envelope: nkruntime.Envelope): nkruntime.Envelope | void {
  return HubChat.beforeJoin(ctx, logger, nk, envelope);
}

function rtBeforeChannelMessageSend(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, envelope: nkruntime.Envelope): nkruntime.Envelope | void {
  return HubChat.beforeSend(ctx, logger, nk, envelope);
}

function rtBeforeChannelMessageEdit(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, envelope: nkruntime.Envelope): nkruntime.Envelope | void {
  return HubChat.beforeReadonly(ctx, logger, nk, envelope);
}

function beforeCustom(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, data: { [key: string]: unknown }): { [key: string]: unknown } {
  return HubRpc.beforeAuthenticateCustom(ctx, logger, nk, data);
}

function beforeHub(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, data: { [key: string]: unknown }): { [key: string]: unknown } {
  return HubRpc.beforeAuthenticateDevice(ctx, logger, nk, data);
}

function beforeEmail(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, data: { [key: string]: unknown }): { [key: string]: unknown } {
  return HubRpc.beforeAuthenticateEmail(ctx, logger, nk, data);
}

function beforeUpdateAccount(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, data: { [key: string]: unknown }): { [key: string]: unknown } {
  return HubRpc.beforeUpdateAccount(ctx, logger, nk, data);
}

function beforeClosed(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, data: { [key: string]: unknown }): { [key: string]: unknown } {
  return HubRpc.beforeAuthenticateClosed(ctx, logger, nk, data);
}

function beforeRefresh(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, data: { [key: string]: unknown }): { [key: string]: unknown } {
  return HubRpc.beforeSessionRefresh(ctx, logger, nk, data);
}

function beforeLinkCustom(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, data: { [key: string]: unknown }): { [key: string]: unknown } {
  return HubRpc.beforeLinkCustom(ctx, logger, nk, data);
}

/** POST /v2/account/link/email makes a guest an account without account.claim. */
function afterLinkEmail(ctx: nkruntime.Context, _logger: nkruntime.Logger, nk: nkruntime.Nakama): void {
  if (ctx.userId) HubChat.markAccount(nk, ctx.userId);
}

function beforeLinkDevice(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, data: { [key: string]: unknown }): { [key: string]: unknown } {
  return HubRpc.beforeLinkDevice(ctx, logger, nk, data);
}

function beforeHubLoginChange(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, data: { [key: string]: unknown }): { [key: string]: unknown } {
  return HubRpc.beforeHubLoginChange(ctx, logger, nk, data);
}

function beforeLinkEmail(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, data: { [key: string]: unknown }): { [key: string]: unknown } {
  return HubRpc.beforeLinkEmail(ctx, logger, nk, data);
}

function beforeUnlinkEmail(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, data: { [key: string]: unknown }): { [key: string]: unknown } {
  return HubRpc.beforeEmailChange(ctx, logger, nk, data);
}

/** Nakama has no data for this hook and ignores its answer. */
function beforeDeleteAccount(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama): void {
  HubIdentity.beforeDeleteAccount(ctx, logger, nk);
}

function afterDeleteAccount(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama): void {
  HubIdentity.afterDeleteAccount(ctx, logger, nk);
}

function rtBeforeMatchmakerRemove(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, envelope: nkruntime.Envelope): nkruntime.Envelope {
  var after = rtBeforeSprotoMatchmakerRemove(ctx, logger, nk, envelope);
  return rtBeforeCoopMatchmakerRemove(ctx, logger, nk, after);
}

// >>> area: social handlers (friends, parties, travelling together)
function rpcFriendsList(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubFriends.list, ctx, logger, nk, payload);
}

function rpcFriendsAdd(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubFriends.add, ctx, logger, nk, payload);
}

function rpcFriendsRemove(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubFriends.remove, ctx, logger, nk, payload);
}

function rpcFriendsBlock(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubFriends.block, ctx, logger, nk, payload);
}

function rpcFriendsUnblock(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubFriends.unblock, ctx, logger, nk, payload);
}

function rpcSocialBeat(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(SocialPresence.beat, ctx, logger, nk, payload);
}

function rpcSocialPrefs(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubFriends.prefs, ctx, logger, nk, payload);
}

function rpcSocialReport(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubFriends.reportRpc, ctx, logger, nk, payload);
}

function rpcPartyGet(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubParty.get, ctx, logger, nk, payload);
}

function rpcPartyInvite(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubParty.invite, ctx, logger, nk, payload);
}

function rpcPartyRespond(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubParty.respond, ctx, logger, nk, payload);
}

function rpcPartyJoin(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubParty.join, ctx, logger, nk, payload);
}

function rpcPartyLeave(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubParty.leave, ctx, logger, nk, payload);
}

function rpcPartySet(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubParty.set, ctx, logger, nk, payload);
}

function rpcPartyTravel(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(PartyTravel.travel, ctx, logger, nk, payload);
}

function rpcPartyStay(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(PartyTravel.stay, ctx, logger, nk, payload);
}

function rpcPartyArrival(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(PartyTravel.arrival, ctx, logger, nk, payload);
}

function rpcPartyArrived(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(PartyTravel.arrived, ctx, logger, nk, payload);
}

/** Nakama's own friend, status and party calls: only the RPCs above check blocks and limits. */
function beforeSocialClosed(_ctx: nkruntime.Context, _logger: nkruntime.Logger, _nk: nkruntime.Nakama): { [key: string]: unknown } {
  return HubFriends.closed();
}

function rtBeforeSocialClosed(_ctx: nkruntime.Context, _logger: nkruntime.Logger, _nk: nkruntime.Nakama, _envelope: nkruntime.Envelope): nkruntime.Envelope | void {
  return HubFriends.closed();
}
// <<< area: social

// >>> area: checks
function rpcCheckClaim(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubChecks.claim, ctx, logger, nk, payload);
}

function rpcCheckDone(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, payload: string): string {
  return guard(HubChecks.done, ctx, logger, nk, payload);
}
// <<< area: checks

function InitModule(
  _ctx: nkruntime.Context,
  logger: nkruntime.Logger,
  nk: nkruntime.Nakama,
  initializer: nkruntime.Initializer,
): void {
  CoopMatch.attach();
  HubSchema.apply(nk, logger);
  GameRef.sync(nk, logger);
  // Single Nakama node: no duel match survives a restart, so every held wager is refunded now.
  SprotoDuel.expireAllHeldAtBoot(nk, logger);
  HubInventory.sync(nk, logger);
  // Same reason: no People's Bitcoin world survives a restart, so its pb_online rows are released.
  PbWorld.sweepOnlineAtBoot(nk, logger);
  // Nobody loses a party, its lead or a running game because the hub was away.
  SocialPresence.booted(nk);
  initializer.registerRpc("healthcheck", rpcHealthcheck);
  initializer.registerRpc("maint.begin", rpcMaintBegin);
  initializer.registerRpc("maint.live", rpcMaintLive);
  initializer.registerRpc("maint.end", rpcMaintEnd);
  initializer.registerRpc("profile.get", rpcProfile);
  initializer.registerRpc("portal.enter", rpcPortalEnter);
  initializer.registerRpc("session.event", rpcSessionEvent);
  initializer.registerRpc("session.close", rpcSessionClose);
  initializer.registerRpc("save.get", rpcSaveGet);
  initializer.registerRpc("save.put", rpcSavePut);
  initializer.registerRpc("score.submit", rpcScoreSubmit);
  // >>> area: ghosts (games/hub_ghosts.ts)
  initializer.registerRpc("ghosts.put", rpcGhostsPut);
  initializer.registerRpc("ghosts.list", rpcGhostsList);
  initializer.registerRpc("ghosts.get", rpcGhostsGet);
  // <<< area: ghosts
  initializer.registerRpc("leaderboard.top", rpcLeaderboardTop);
  initializer.registerRpc("tickets.earn", rpcTicketsEarn);
  initializer.registerRpc("tickets.exchange", rpcTicketsExchange);
  initializer.registerRpc("tickets.spend", rpcTicketsSpend);
  initializer.registerRpc("tickets.sell", rpcTicketsSell);
  initializer.registerRpc("tickets.balance", rpcTicketsBalance);
  initializer.registerRpc("tickets.balances", rpcTicketsBalances);
  initializer.registerRpc("verse.exchange", rpcVerseExchange);
  initializer.registerRpc("recovery.create", rpcRecoveryCreate);
  initializer.registerRpc("recovery.redeem", rpcRecoveryRedeem);
  initializer.registerRpc("verse.board", rpcVerseBoard);
  initializer.registerRpc("account.claim", rpcAccountClaim);
  // >>> area: identity
  initializer.registerRpc("account.reset_status", rpcAccountResetStatus);
  initializer.registerRpc("account.reset_request", rpcAccountResetRequest);
  initializer.registerRpc("account.reset_confirm", rpcAccountResetConfirm);
  initializer.registerRpc("account.mail_claim", rpcAccountMailClaim);
  initializer.registerRpc("account.mail_done", rpcAccountMailDone);
  initializer.registerRpc("account.sign_out", rpcAccountSignOut);
  initializer.registerRpc("account.mature_set", rpcAccountMatureSet);
  initializer.registerRpc("account.import_get", rpcAccountImportGet);
  initializer.registerRpc("account.import_decide", rpcAccountImportDecide);
  // <<< area: identity
  initializer.registerRpc("pets.catalog", rpcPetCatalog);
  initializer.registerRpc("pets.store", rpcPetStore);
  initializer.registerRpc("pets.buy", rpcPetBuy);
  initializer.registerRpc("loadout.set_hub", rpcLoadoutSetHub);
  initializer.registerRpc("session.claim", rpcSessionClaim);
  initializer.registerRpc("session.heartbeat", rpcSessionHeartbeat);
  // >>> area: inventory
  initializer.registerRpc("inventory.get", rpcInventoryGet);
  initializer.registerRpc("loadout.equip", rpcLoadoutEquip);
  // <<< area: inventory
  initializer.registerBeforeWriteStorageObjects(beforeClientStorage);
  initializer.registerBeforeDeleteStorageObjects(beforeClientStorage);
  initializer.registerBeforeCreateGroup(beforeGroupsClosed);
  initializer.registerBeforeUpdateGroup(beforeGroupsClosed);
  initializer.registerBeforeJoinGroup(beforeGroupsClosed);
  initializer.registerBeforeAddGroupUsers(beforeGroupsClosed);
  initializer.registerBeforePromoteGroupUsers(beforeGroupsClosed);
  initializer.registerBeforeDemoteGroupUsers(beforeGroupsClosed);
  initializer.registerRpc("sproto.dev_replay", rpcSprotoDevReplay);
  initializer.registerMatch("sproto_duel", {
    matchInit: sprotoDuelInit,
    matchJoinAttempt: sprotoDuelJoinAttempt,
    matchJoin: sprotoDuelJoin,
    matchLeave: sprotoDuelLeave,
    matchLoop: sprotoDuelLoop,
    matchTerminate: sprotoDuelTerminate,
    matchSignal: sprotoDuelSignal,
  });
  initializer.registerRpc("hub.join", rpcHubJoin);
  initializer.registerRpc("hub.presence", rpcHubPresence);
  initializer.registerRpc("hub.champions", rpcHubChampions);
  initializer.registerRpc("chat.report", rpcChatReport);
  initializer.registerRpc("feedback.can", rpcFeedbackCan);
  initializer.registerRpc("feedback.submit", rpcFeedbackSubmit);
  initializer.registerRpc("feedback.admin.login", rpcFeedbackAdminLogin);
  initializer.registerRpc("feedback.admin.list", rpcFeedbackAdminList);
  initializer.registerRpc("feedback.admin.get", rpcFeedbackAdminGet);
  initializer.registerRpc("feedback.admin.update", rpcFeedbackAdminUpdate);
  initializer.registerRpc("feedback.admin.delete", rpcFeedbackAdminDelete);
  initializer.registerRpc("feedback.admin.prstate", rpcFeedbackAdminPrState);
  initializer.registerRpc("feedback.admin.check", rpcFeedbackAdminCheck);
  initializer.registerRpc("feedback.admin.runs", rpcFeedbackAdminRuns);
  initializer.registerRpc("feedback.admin.claim", rpcFeedbackAdminClaim);
  initializer.registerRpc("feedback.admin.run", rpcFeedbackAdminRun);
  initializer.registerRpc("feedback.admin.say", rpcFeedbackAdminSay);
  initializer.registerMatch("hub", {
    matchInit: hubInit,
    matchJoinAttempt: hubJoinAttempt,
    matchJoin: hubJoin,
    matchLeave: hubLeave,
    matchLoop: hubLoop,
    matchTerminate: hubTerminate,
    matchSignal: hubSignal,
  });
  initializer.registerMatchmakerMatched(hubMatchmakerMatched);
  initializer.registerRtBefore("MatchmakerAdd", rtBeforeMatchmakerAdd);
  initializer.registerRtBefore("MatchCreate", rtBeforeMatchCreate);
  initializer.registerRtBefore("ChannelJoin", rtBeforeChannelJoin);
  initializer.registerRtBefore("ChannelMessageSend", rtBeforeChannelMessageSend);
  initializer.registerRtBefore("ChannelMessageUpdate", rtBeforeChannelMessageEdit);
  initializer.registerRtBefore("ChannelMessageRemove", rtBeforeChannelMessageEdit);
  // >>> area: social
  initializer.registerRpc("friends.list", rpcFriendsList);
  initializer.registerRpc("friends.add", rpcFriendsAdd);
  initializer.registerRpc("friends.remove", rpcFriendsRemove);
  initializer.registerRpc("friends.block", rpcFriendsBlock);
  initializer.registerRpc("friends.unblock", rpcFriendsUnblock);
  initializer.registerRpc("social.beat", rpcSocialBeat);
  initializer.registerRpc("social.prefs", rpcSocialPrefs);
  initializer.registerRpc("social.report", rpcSocialReport);
  initializer.registerRpc("party.get", rpcPartyGet);
  initializer.registerRpc("party.invite", rpcPartyInvite);
  initializer.registerRpc("party.respond", rpcPartyRespond);
  initializer.registerRpc("party.join", rpcPartyJoin);
  initializer.registerRpc("party.leave", rpcPartyLeave);
  initializer.registerRpc("party.set", rpcPartySet);
  initializer.registerRpc("party.travel", rpcPartyTravel);
  initializer.registerRpc("party.stay", rpcPartyStay);
  initializer.registerRpc("party.arrival", rpcPartyArrival);
  initializer.registerRpc("party.arrived", rpcPartyArrived);
  // ListFriendsOfFriends is closed in modules/lua/social_hooks.lua: Nakama never calls a JavaScript hook for it.
  initializer.registerBeforeAddFriends(beforeSocialClosed);
  initializer.registerBeforeBlockFriends(beforeSocialClosed);
  initializer.registerBeforeDeleteFriends(beforeSocialClosed);
  initializer.registerBeforeListFriends(beforeSocialClosed);
  initializer.registerBeforeImportFacebookFriends(beforeSocialClosed);
  initializer.registerBeforeImportSteamFriends(beforeSocialClosed);
  initializer.registerBeforeGetUsers(beforeSocialClosed);
  initializer.registerBeforeGetAccount(beforeSocialClosed);
  initializer.registerRtBefore("StatusFollow", rtBeforeSocialClosed);
  initializer.registerRtBefore("StatusUpdate", rtBeforeSocialClosed);
  initializer.registerRtBefore("PartyCreate", rtBeforeSocialClosed);
  initializer.registerRtBefore("PartyJoin", rtBeforeSocialClosed);
  // <<< area: social
  // >>> area: checks
  initializer.registerRpc("check.claim", rpcCheckClaim);
  initializer.registerRpc("check.done", rpcCheckDone);
  // <<< area: checks

  // Game registrations (Contract C5). Inside its block a game adds only
  // initializer.registerMatch(...) / initializer.registerRpc(...) lines (plus PB's
  // boot-time world creation). Each argument is a top-level named function.
  // >>> game: sproto (Sproto Duel) registrations
  initializer.registerMatch("sproto_arena", { matchInit: sprotoArenaInit, matchJoinAttempt: sprotoArenaJoinAttempt, matchJoin: sprotoArenaJoin, matchLeave: sprotoArenaLeave, matchLoop: sprotoArenaLoop, matchTerminate: sprotoArenaTerminate, matchSignal: sprotoArenaSignal });
  initializer.registerRpc("sproto.room_create", rpcSprotoRoomCreate);
  initializer.registerRpc("sproto.room_join", rpcSprotoRoomJoin);
  initializer.registerRpc("sproto.online_count", rpcSprotoOnlineCount);
  initializer.registerRtBefore("MatchmakerRemove", rtBeforeMatchmakerRemove);
  initializer.registerRpc("sproto.standalone_session", rpcSprotoStandaloneSession);
  // <<< game: sproto
  // ----
  // >>> game: sproto-arcade registrations
  initializer.registerMatch("sproto_arcade_coop", { matchInit: arcadeCoopInit, matchJoinAttempt: arcadeCoopJoinAttempt, matchJoin: arcadeCoopJoin, matchLeave: arcadeCoopLeave, matchLoop: arcadeCoopLoop, matchTerminate: arcadeCoopTerminate, matchSignal: arcadeCoopSignal });
  initializer.registerRpc("arcade.coop_create", rpcArcadeCoopCreate);
  initializer.registerRpc("arcade.coop_join", rpcArcadeCoopJoin);
  initializer.registerRpc("arcade.coop_quick", rpcArcadeCoopQuick);
  // <<< game: sproto-arcade
  // ----
  // >>> game: sproto-coop-battle registrations
  initializer.registerMatch("sproto_coop", { matchInit: sprotoCoopInit, matchJoinAttempt: sprotoCoopJoinAttempt, matchJoin: sprotoCoopJoin, matchLeave: sprotoCoopLeave, matchLoop: sprotoCoopLoop, matchTerminate: sprotoCoopTerminate, matchSignal: sprotoCoopSignal });
  initializer.registerRpc("coop.version", rpcCoopVersion);
  initializer.registerRpc("coop.room_create", rpcCoopRoomCreate);
  initializer.registerRpc("coop.room_join", rpcCoopRoomJoin);
  initializer.registerRpc("coop.queue_cancel", rpcCoopQueueCancel);
  initializer.registerRpc("coop.resume", rpcCoopResume);
  initializer.registerRpc("coop.metrics", rpcCoopMetrics);
  initializer.registerRpc("coop.golden", rpcCoopGolden);
  // <<< game: sproto-coop-battle
  // ----
  // >>> game: sproto-fighter registrations
  initializer.registerRpc("fighter.record", rpcFighterRecord);
  initializer.registerRpc("fighter.room_create", rpcFighterRoomCreate);
  initializer.registerRpc("fighter.room_join", rpcFighterRoomJoin);
  initializer.registerRpc("fighter.ranked_check", rpcFighterRankedCheck);
  // <<< game: sproto-fighter
  // ----
  // >>> game: sproto-racer registrations
  initializer.registerMatch("sproto_racer", { matchInit: sprotoRacerInit, matchJoinAttempt: sprotoRacerJoinAttempt, matchJoin: sprotoRacerJoin, matchLeave: sprotoRacerLeave, matchLoop: sprotoRacerLoop, matchTerminate: sprotoRacerTerminate, matchSignal: sprotoRacerSignal });
  initializer.registerRpc("racer.version", rpcRacerVersion);
  initializer.registerRpc("racer.room_create", rpcRacerRoomCreate);
  initializer.registerRpc("racer.room_join", rpcRacerRoomJoin);
  initializer.registerRpc("racer.online_count", rpcRacerOnlineCount);
  initializer.registerRpc("racer.metrics", rpcRacerMetrics);
  // <<< game: sproto-racer
  // ----
  // >>> game: peoples-bitcoin registrations
  initializer.registerMatch("pb_world", { matchInit: pbWorldInit, matchJoinAttempt: pbWorldJoinAttempt, matchJoin: pbWorldJoin, matchLeave: pbWorldLeave, matchLoop: pbWorldLoop, matchTerminate: pbWorldTerminate, matchSignal: pbWorldSignal });
  initializer.registerRpc("pb.worlds", rpcPbWorlds);
  initializer.registerRpc("pb.bench", rpcPbBench);
  initializer.registerRpc("pb.friends_move", rpcPbFriendsMove);
  // <<< game: peoples-bitcoin
  // ----
  // >>> game: sproto-open-world registrations
  initializer.registerMatch("open_world", { matchInit: openWorldInit, matchJoinAttempt: openWorldJoinAttempt, matchJoin: openWorldJoin, matchLeave: openWorldLeave, matchLoop: openWorldLoop, matchTerminate: openWorldTerminate, matchSignal: openWorldSignal });
  initializer.registerRpc("openworld.join", rpcOpenworldJoin);
  // <<< game: sproto-open-world

  initializer.registerBeforeAuthenticateCustom(beforeCustom);
  initializer.registerBeforeAuthenticateDevice(beforeHub);
  // Email auth is on in Nakama with no extra provider config. Same hub scope as device; a
  // sign-up (create) is held to account.claim's username, email and password rules.
  initializer.registerBeforeAuthenticateEmail(beforeEmail);
  // PUT /v2/account: no username change, and the display name follows the plaza's rules.
  initializer.registerBeforeUpdateAccount(beforeUpdateAccount);
  // These providers are not configured. Reject them instead of minting a session.
  // The generic Authenticate hook is the same: this runtime registers no providers.
  initializer.registerBeforeAuthenticate(beforeClosed);
  initializer.registerBeforeAuthenticateApple(beforeClosed);
  initializer.registerBeforeAuthenticateFacebook(beforeClosed);
  initializer.registerBeforeAuthenticateFacebookInstantGame(beforeClosed);
  initializer.registerBeforeAuthenticateGameCenter(beforeClosed);
  initializer.registerBeforeAuthenticateGoogle(beforeClosed);
  initializer.registerBeforeAuthenticateSteam(beforeClosed);
  initializer.registerBeforeSessionRefresh(beforeRefresh);
  initializer.registerBeforeLinkCustom(beforeLinkCustom);
  initializer.registerBeforeUnlinkCustom(beforeLinkCustom);
  // Only a hub session changes how the account is opened, or deletes it (a game token may not). An account
  // with an email keeps it and gets no second way in: link device, link email and unlink email are for guests.
  initializer.registerBeforeLinkDevice(beforeLinkDevice);
  initializer.registerBeforeUnlinkDevice(beforeHubLoginChange);
  initializer.registerBeforeLinkEmail(beforeLinkEmail);
  initializer.registerBeforeUnlinkEmail(beforeUnlinkEmail);
  initializer.registerBeforeDeleteAccount(beforeDeleteAccount);
  initializer.registerAfterDeleteAccount(afterDeleteAccount);
  initializer.registerAfterLinkEmail(afterLinkEmail);
  // No outside accounts: none of these is set up, so nobody links or unlinks one. The hooks without a name are for
  // providers that a runtime registers itself, and this one registers none.
  initializer.registerBeforeLink(beforeClosed);
  initializer.registerBeforeUnlink(beforeClosed);
  initializer.registerBeforeLinkApple(beforeClosed);
  initializer.registerBeforeLinkFacebook(beforeClosed);
  initializer.registerBeforeLinkFacebookInstantGame(beforeClosed);
  initializer.registerBeforeLinkGameCenter(beforeClosed);
  initializer.registerBeforeLinkGoogle(beforeClosed);
  initializer.registerBeforeLinkSteam(beforeClosed);
  initializer.registerBeforeUnlinkApple(beforeClosed);
  initializer.registerBeforeUnlinkFacebook(beforeClosed);
  initializer.registerBeforeUnlinkFacebookInstantGame(beforeClosed);
  initializer.registerBeforeUnlinkGameCenter(beforeClosed);
  initializer.registerBeforeUnlinkGoogle(beforeClosed);
  initializer.registerBeforeUnlinkSteam(beforeClosed);
  // Plaza shard 1 lives for the whole process; more shards open on demand (hub.join).
  nk.matchCreate("hub", { shard: "1" });
  logger.info("metaverse hub runtime ready");
}
