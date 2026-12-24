declare namespace nkruntime {
  interface Context {
    userId?: string;
    username?: string;
    sessionId?: string;
    /** Session vars (scope, game, sid, ranked). Null for sessions without vars; always guard. */
    vars?: { [key: string]: string } | null;
    env: { [key: string]: string };
    /** The caller's address as Nakama reports it (X-Forwarded-For first, behind Caddy). */
    clientIp?: string;
    /** Epoch seconds at which the caller's access token runs out. */
    userSessionExp?: number;
  }

  interface Logger {
    info(message: string): void;
    warn(message: string): void;
    error(message: string): void;
    debug(message: string): void;
  }

  interface Account {
    user?: { userId?: string; username?: string };
    email?: string;
    devices?: { id?: string }[];
    customId?: string;
  }

  interface StorageWrite {
    collection: string;
    key: string;
    userId: string;
    value: { [key: string]: unknown };
    /** OCC: "" or omitted = no check, "*" = only if absent, otherwise the version read. */
    version?: string;
    permissionRead: number;
    permissionWrite: number;
  }

  interface StorageReadRequest {
    collection: string;
    key: string;
    userId: string;
  }

  interface StorageObject {
    collection: string;
    key: string;
    userId: string;
    value: { [key: string]: unknown };
    version: string;
    permissionRead: number;
    permissionWrite: number;
    createTime: number;
    updateTime: number;
  }

  interface StorageWriteAck {
    collection: string;
    key: string;
    userId: string;
    version: string;
  }

  interface StorageDeleteRequest {
    collection: string;
    key: string;
    userId: string;
    version?: string;
  }

  /**
   * One row of nk.matchList / nk.matchGet. `size` is live; the label can lag.
   * These four fields are all Nakama 3.41's JavaScript runtime returns: no handler name and no
   * tick rate (the REST and console listings have both). Tell match kinds apart by the label.
   */
  interface Match {
    matchId: string;
    authoritative: boolean;
    label: string | null;
    size: number;
  }

  interface User {
    userId: string;
    username: string;
    displayName?: string;
    avatarUrl?: string;
    metadata?: { [key: string]: unknown };
    online?: boolean;
  }

  interface FriendList {
    friends?: { user: User; state: number; updateTime?: number }[];
    cursor?: string;
  }

  /**
   * Mode 0 with a user id as `subject` lists that user's open sockets. Leave out a key that has no value:
   * Nakama throws on `subject: undefined`.
   */
  interface Stream {
    mode: number;
    subject?: string;
    subcontext?: string;
    label?: string;
  }

  interface StreamPresence {
    userId: string;
    sessionId: string;
    nodeId: string;
    hidden: boolean;
    persistence: boolean;
    username: string;
    status: string;
    reason: number;
  }

  /** Realtime envelope seen by RT before-hooks (camelCase keys, e.g. channelJoin, matchmakerAdd). */
  interface Envelope {
    cid?: string;
    channelJoin?: { target?: string; type?: number; persistence?: boolean; hidden?: boolean };
    channelMessageSend?: { channelId?: string; content?: string };
    channelMessageUpdate?: { channelId?: string; messageId?: string; content?: string };
    channelMessageRemove?: { channelId?: string; messageId?: string };
    matchmakerAdd?: {
      minCount?: number;
      maxCount?: number;
      query?: string;
      countMultiple?: number;
      stringProperties?: { [key: string]: string };
      numericProperties?: { [key: string]: number };
    };
    matchCreate?: { name?: string };
    matchJoin?: { matchId?: string; token?: string; metadata?: { [key: string]: string } };
    [key: string]: unknown;
  }

  type RtBeforeHook = (ctx: Context, logger: Logger, nk: Nakama, envelope: Envelope) => Envelope | void;

  interface Nakama {
    sqlQuery(query: string, args: unknown[]): { [key: string]: unknown }[];
    sqlExec(query: string, args: unknown[]): { rowsAffected: number };
    uuidv4(): string;
    sha256Hash(input: string): string;
    authenticateTokenGenerate(
      userId: string,
      username: string,
      exp: number | null,
      vars: { [key: string]: string },
    ): { token: string; exp: number };
    accountGetId(userId: string): Account;
    accountUpdateId(
      userId: string,
      username: string | null,
      displayName: string | null,
      timezone: string | null,
      location: string | null,
      langTag: string | null,
      avatarUrl: string | null,
      metadata: { [key: string]: unknown } | null,
    ): void;
    linkEmail(userId: string, email: string, password: string): void;
    linkCustom(userId: string, customId: string): void;
    linkDevice(userId: string, deviceId: string): void;
    unlinkDevice(userId: string, deviceId: string): void;
    storageWrite(objects: StorageWrite[]): StorageWriteAck[];
    storageRead(keys: StorageReadRequest[]): StorageObject[];
    storageDelete(objects: StorageDeleteRequest[]): void;
    storageList(userId: string | null, collection: string, limit?: number, cursor?: string): { objects?: StorageObject[]; cursor?: string };
    matchList(limit: number, authoritative?: boolean | null, label?: string | null, minSize?: number | null, maxSize?: number | null, query?: string | null): Match[];
    matchGet(id: string): Match | null;
    matchSignal(id: string, data: string): string;
    usersGetId(userIds: string[], facebookIds?: string[] | null): User[];
    usersGetUsername(usernames: string[]): User[];
    /** Values must be string, number or boolean; objects throw (store JSON strings). TTL in seconds, 0 = none. */
    localcacheGet(key: string): string | number | boolean | null | undefined;
    localcachePut(key: string, value: string | number | boolean, ttl?: number): void;
    localcacheDelete(key: string): void;
    stringToBinary(str: string): ArrayBuffer;
    /** Throws unless the bytes are UTF-8. */
    binaryToString(data: ArrayBuffer): string;
    /** `padding` false also takes text without "=". The default throws on it. */
    base64UrlDecode(text: string, padding?: boolean): ArrayBuffer;
    /** 1 to 1000 bytes. */
    secureRandomBytes(count: number): ArrayBuffer;
    base16Encode(data: ArrayBuffer | string): string;
    /**
     * Without tokens: every token of the user made in an earlier second. Kept in memory, so a restart forgets it.
     * Throws on a token that is not this user's, is of the other kind, or has run out.
     */
    sessionLogout(userId: string, token?: string, refreshToken?: string): void;
    /** Closes one socket. A session that is gone is no error. `reason` is 0 to 4. */
    sessionDisconnect(sessionId: string, reason?: number): void;
    streamUserList(stream: Stream, includeHidden?: boolean, includeNotHidden?: boolean): StreamPresence[];
    streamCount(stream: Stream): number;
    notificationSend(userId: string, subject: string, content: { [key: string]: unknown }, code: number, senderId?: string | null, persistent?: boolean): void;
    /**
     * `limit` 1 to 1000, 100 without one. `state` 0 to 3, or -1 or null for all. By state, then the oldest first.
     * `cursor` is there only when more rows follow. It throws with another `state` than that of the next row.
     */
    friendsList(userId: string, limit?: number, state?: number | null, cursor?: string): FriendList;
    /** Throws without `metadata`. Does nothing, without an error, when either of the two has blocked the other. */
    friendsAdd(userId: string, username: string, userIds: string[] | null, usernames: string[] | null, metadata: { [key: string]: unknown }): void;
    /** Removes a friend or a request, and the caller's own block. */
    friendsDelete(userId: string, username: string, userIds?: string[] | null, usernames?: string[] | null): void;
    friendsBlock(userId: string, username: string, userIds?: string[] | null, usernames?: string[] | null): void;
  }

  interface Initializer {
    registerRpc(id: string, fn: RpcFunction): void;
    /** id: "ChannelJoin", "ChannelMessageSend", "ChannelMessageUpdate", "ChannelMessageRemove", "MatchmakerAdd", "MatchCreate", … */
    registerRtBefore(id: string, fn: RtBeforeHook): void;
    registerBeforeWriteStorageObjects(fn: BeforeHook): void;
    registerBeforeDeleteStorageObjects(fn: BeforeHook): void;
    registerBeforeCreateGroup(fn: BeforeHook): void;
    registerBeforeUpdateGroup(fn: BeforeHook): void;
    registerBeforeJoinGroup(fn: BeforeHook): void;
    registerBeforeAddGroupUsers(fn: BeforeHook): void;
    registerBeforePromoteGroupUsers(fn: BeforeHook): void;
    registerBeforeDemoteGroupUsers(fn: BeforeHook): void;
    registerBeforeAuthenticate(fn: BeforeHook): void;
    registerBeforeAuthenticateApple(fn: BeforeHook): void;
    registerBeforeAuthenticateCustom(fn: BeforeHook): void;
    registerBeforeAuthenticateDevice(fn: BeforeHook): void;
    registerBeforeAuthenticateEmail(fn: BeforeHook): void;
    registerBeforeAuthenticateFacebook(fn: BeforeHook): void;
    registerBeforeAuthenticateFacebookInstantGame(fn: BeforeHook): void;
    registerBeforeAuthenticateGameCenter(fn: BeforeHook): void;
    registerBeforeAuthenticateGoogle(fn: BeforeHook): void;
    registerBeforeAuthenticateSteam(fn: BeforeHook): void;
    registerBeforeSessionRefresh(fn: BeforeHook): void;
    registerBeforeLinkCustom(fn: BeforeHook): void;
    registerBeforeLink(fn: BeforeHook): void;
    registerBeforeLinkDevice(fn: BeforeHook): void;
    registerBeforeUnlinkCustom(fn: BeforeHook): void;
    registerBeforeUnlink(fn: BeforeHook): void;
    registerBeforeUnlinkDevice(fn: BeforeHook): void;
    registerBeforeLinkEmail(fn: BeforeHook): void;
    registerBeforeUnlinkEmail(fn: BeforeHook): void;
    registerBeforeLinkApple(fn: BeforeHook): void;
    registerBeforeLinkFacebook(fn: BeforeHook): void;
    registerBeforeLinkFacebookInstantGame(fn: BeforeHook): void;
    registerBeforeLinkGameCenter(fn: BeforeHook): void;
    registerBeforeLinkGoogle(fn: BeforeHook): void;
    registerBeforeLinkSteam(fn: BeforeHook): void;
    registerBeforeUnlinkApple(fn: BeforeHook): void;
    registerBeforeUnlinkFacebook(fn: BeforeHook): void;
    registerBeforeUnlinkFacebookInstantGame(fn: BeforeHook): void;
    registerBeforeUnlinkGameCenter(fn: BeforeHook): void;
    registerBeforeUnlinkGoogle(fn: BeforeHook): void;
    registerBeforeUnlinkSteam(fn: BeforeHook): void;
    registerBeforeDeleteAccount(fn: BeforeAccountHook): void;
    registerBeforeUpdateAccount(fn: BeforeHook): void;
    registerAfterLinkEmail(fn: AfterHook): void;
    registerAfterDeleteAccount(fn: AfterHook): void;
    registerBeforeAddFriends(fn: BeforeHook): void;
    registerBeforeBlockFriends(fn: BeforeHook): void;
    registerBeforeDeleteFriends(fn: BeforeHook): void;
    registerBeforeListFriends(fn: BeforeHook): void;
    registerBeforeImportFacebookFriends(fn: BeforeHook): void;
    /** Accepted by Nakama 3.41 and never called, like the one for ListFriendsOfFriends. */
    registerBeforeImportSteamFriends(fn: BeforeHook): void;
    registerBeforeGetUsers(fn: BeforeHook): void;
    registerBeforeGetAccount(fn: BeforeAccountHook): void;
  }

  type RpcFunction = (ctx: Context, logger: Logger, nk: Nakama, payload: string) => string;
  type AfterHook = (ctx: Context, logger: Logger, nk: Nakama) => void;
  type BeforeHook = (ctx: Context, logger: Logger, nk: Nakama, data: { [key: string]: unknown }) => { [key: string]: unknown };
  /** Get account and delete account: these requests have no body. The answer is ignored, null too; only a throw refuses the call. */
  type BeforeAccountHook = (ctx: Context, logger: Logger, nk: Nakama, data: null) => void;
}
