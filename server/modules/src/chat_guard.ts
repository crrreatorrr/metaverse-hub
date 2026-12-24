// Plaza chat guard (Contract C14): RT before-hooks for channel join and message
// send. ES5 re-implementation of packages/hub-sdk/src/realtime/chatRules.ts; a
// unit test checks both against the same fixture table.
namespace HubChat {
  export var TEXT_MAX = 120;
  export var RAW_MAX_BYTES = 512;
  export var RATE_BURST = 5;
  export var REFILL_MS = 1500;
  export var GUEST_REFILL_MS = 3000;
  export var DUPLICATE_MS = 30000;
  var MUTE_CACHE_S = 30;
  /** Accounts stay accounts; a guest can sign up at any time, perhaps on another node, so that answer is short. */
  var ACCOUNT_CACHE_S = 600;
  var GUEST_CACHE_S = 30;

  var COLORS: { [k: string]: boolean } = {
    yellow: true, red: true, green: true, cyan: true, purple: true, white: true,
    flash1: true, flash2: true, flash3: true, glow1: true, glow2: true, glow3: true,
  };
  var EFFECTS: { [k: string]: boolean } = { wave: true, wave2: true, shake: true, scroll: true, slide: true };
  var STRIP = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁤⁦-⁯﻿]/g;
  var SUFFIXES = ["", "s", "es", "er", "ers", "ing", "ed", "y", "z"];
  var LEET: { [k: string]: string } = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "8": "b", "@": "a", "$": "s", "!": "i", "|": "l", "+": "t" };
  var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  export interface Content {
    text: string;
    color?: string;
    effect?: string;
  }

  /** UTF-8 bytes, counted by hand: goja has no TextEncoder. */
  export function byteLength(text: string): number {
    var n = 0;
    for (var i = 0; i < text.length; i++) {
      var c = text.charCodeAt(i);
      if (c < 0x80) n += 1;
      else if (c < 0x800) n += 2;
      else if (c >= 0xd800 && c <= 0xdbff) {
        n += 4;
        i++;
      } else n += 3;
    }
    return n;
  }

  export function normalize(text: string): string {
    var out = text;
    var s = out as unknown as { normalize?: (form: string) => string };
    if (typeof s.normalize === "function") {
      try {
        out = s.normalize("NFC");
      } catch (_e) {
        out = text;
      }
    }
    return out.replace(/[\t\n\r\f\v]/g, " ").replace(STRIP, "").replace(/\s+/g, " ").replace(/^\s+|\s+$/g, "");
  }

  /** { ok, content } or { ok:false, code } with the same codes as validateChatContent in the SDK. */
  export function validate(raw: string): { ok: boolean; code?: string; content?: Content } {
    if (typeof raw !== "string" || byteLength(raw) > RAW_MAX_BYTES) return { ok: false, code: "chat_too_long" };
    var parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (_e) {
      return { ok: false, code: "chat_bad_json" };
    }
    if (!parsed || typeof parsed !== "object" || Object.prototype.toString.call(parsed) === "[object Array]") {
      return { ok: false, code: "chat_bad_json" };
    }
    var body = parsed as { [k: string]: unknown };
    if (typeof body.text !== "string") return { ok: false, code: "chat_bad_json" };
    var text = normalize(body.text);
    if (!text) return { ok: false, code: "chat_empty" };
    if (text.length > TEXT_MAX) return { ok: false, code: "chat_too_long" };
    var content: Content = { text: text };
    if (typeof body.color === "string" && COLORS[body.color]) content.color = body.color;
    if (typeof body.effect === "string" && EFFECTS[body.effect]) content.effect = body.effect;
    return { ok: true, content: content };
  }

  function rot13(word: string): string {
    return word.replace(/[a-z]/g, function (c) {
      return String.fromCharCode(((c.charCodeAt(0) - 97 + 13) % 26) + 97);
    });
  }

  var hardSet: { [w: string]: boolean } | null = null;
  var maskSet: { [w: string]: boolean } | null = null;
  var everydaySet: { [w: string]: boolean } | null = null;

  function sets(): { hard: { [w: string]: boolean }; mask: { [w: string]: boolean }; everyday: { [w: string]: boolean } } {
    if (!hardSet || !maskSet || !everydaySet) {
      hardSet = {};
      maskSet = {};
      everydaySet = {};
      for (var i = 0; i < HubChatWords.HARD_ROT13.length; i++) hardSet[rot13(HubChatWords.HARD_ROT13[i])] = true;
      for (var j = 0; j < HubChatWords.MASK.length; j++) maskSet[HubChatWords.MASK[j]] = true;
      for (var k = 0; k < HubChatWords.EVERYDAY.length; k++) everydaySet[HubChatWords.EVERYDAY[k]] = true;
    }
    return { hard: hardSet, mask: maskSet, everyday: everydaySet };
  }

  function fold(token: string): string {
    var lower = token.toLowerCase();
    var out = "";
    for (var i = 0; i < lower.length; i++) {
      var ch = lower.charAt(i);
      out += LEET[ch] !== undefined ? LEET[ch] : ch;
    }
    // Collapse runs of the same letter ("fuuuck" -> "fuck").
    return out.replace(/([a-z])\1{2,}/g, "$1").replace(/[^a-z]/g, "");
  }

  /** Own keys only: a plain lookup finds "constructor" on every object. */
  function listed(set: { [w: string]: boolean }, word: string): boolean {
    return Object.prototype.hasOwnProperty.call(set, word);
  }

  function hits(word: string, set: { [w: string]: boolean }): boolean {
    if (listed(sets().everyday, word)) return false;
    for (var i = 0; i < SUFFIXES.length; i++) {
      var sfx = SUFFIXES[i];
      if (sfx && word.length > sfx.length && word.slice(word.length - sfx.length) === sfx && listed(set, word.slice(0, word.length - sfx.length))) return true;
      if (!sfx && listed(set, word)) return true;
    }
    // "fuuck" style doubles that survived the 3+ collapse.
    var single = word.replace(/([a-z])\1+/g, "$1");
    return single !== word && listed(set, single);
  }

  /** Masks profanity; `hard` is true when a slur from the hard list appears (the caller rejects the line). */
  export function filter(text: string): { text: string; masked: boolean; hard: boolean } {
    var lists = sets();
    var masked = false;
    var hard = false;
    var out = text.replace(/[A-Za-z0-9@$!|+]+/g, function (token) {
      var word = fold(token);
      if (!word) return token;
      if (hits(word, lists.hard)) {
        hard = true;
        return token;
      }
      if (hits(word, lists.mask)) {
        masked = true;
        var stars = "";
        for (var i = 1; i < token.length; i++) stars += "*";
        return token.charAt(0) + stars;
      }
      return token;
    });
    // Spaced-out slurs ("n i g g e r"): runs of four or more single characters.
    if (!hard) {
      var runs = text.match(/(?:^|\s)(?:\S\s+){3,}\S(?=\s|$)/g) || [];
      for (var r = 0; r < runs.length && !hard; r++) {
        if (hits(fold(runs[r].replace(/\s+/g, "")), lists.hard)) hard = true;
      }
    }
    return { text: out, masked: masked, hard: hard };
  }

  /** Token bucket stored as "<tokens>:<lastMs>" (localcache values must be scalars, Contract C12). */
  export function takeToken(state: string | null, nowMs: number, refillMs: number): { allowed: boolean; state: string } {
    var tokens = RATE_BURST;
    var last = nowMs;
    if (state) {
      var parts = String(state).split(":");
      var pt = Number(parts[0]);
      var pl = Number(parts[1]);
      if (isFinite(pt) && isFinite(pl)) {
        tokens = Math.min(RATE_BURST, pt + Math.max(0, nowMs - pl) / refillMs);
      }
    }
    if (tokens < 1) return { allowed: false, state: String(tokens) + ":" + String(last) };
    return { allowed: true, state: String(tokens - 1) + ":" + String(last) };
  }

  function scopeOf(ctx: nkruntime.Context): string {
    return ctx.vars && ctx.vars.scope ? ctx.vars.scope : "";
  }

  function gameOf(ctx: nkruntime.Context): string {
    return ctx.vars && ctx.vars.game ? ctx.vars.game : "";
  }

  /** Guests are device-only accounts (no email). Cached as "1" (30 s) or "0" (10 min). */
  export function isGuest(nk: nkruntime.Nakama, logger: nkruntime.Logger, userId: string): boolean {
    var key = "guest:" + userId;
    var cached = nk.localcacheGet(key);
    if (cached === "1" || cached === "0") return cached === "1";
    var guest = true;
    try {
      var account = nk.accountGetId(userId);
      guest = !(account && account.email);
    } catch (e) {
      logger.warn("chat guest lookup failed " + String(e));
    }
    nk.localcachePut(key, guest ? "1" : "0", guest ? GUEST_CACHE_S : ACCOUNT_CACHE_S);
    return guest;
  }

  /**
   * The guest just became an account: replace the cached answer on this node at once. localcache is
   * per node, so another node keeps its "guest" for up to GUEST_CACHE_S.
   */
  export function markAccount(nk: nkruntime.Nakama, userId: string): void {
    nk.localcachePut("guest:" + userId, "0", ACCOUNT_CACHE_S);
  }

  /** Mute end in epoch ms (0 = not muted), read from game.chat_mute now. Throws when the read fails. */
  export function readMutedUntil(nk: nkruntime.Nakama, userId: string): number {
    var rows = nk.sqlQuery(
      "SELECT COALESCE(floor(extract(epoch FROM max(until)) * 1000), 0)::bigint::text AS until FROM game.chat_mute WHERE user_id = $1::uuid AND until > now()",
      [userId],
    );
    return rows && rows.length ? Number(rows[0].until) || 0 : 0;
  }

  /** Mute end in epoch ms (0 = not muted). game.chat_mute, cached 30 s. */
  export function mutedUntil(nk: nkruntime.Nakama, logger: nkruntime.Logger, userId: string): number {
    var key = "mute:" + userId;
    var cached = nk.localcacheGet(key);
    if (typeof cached === "string" && cached !== "" && isFinite(Number(cached))) return Number(cached);
    var until = 0;
    try {
      until = readMutedUntil(nk, userId);
    } catch (e) {
      logger.warn("chat mute lookup failed " + String(e));
    }
    nk.localcachePut(key, String(until), MUTE_CACHE_S);
    return until;
  }

  /** A row for whoever reads the reports. `reporter` null: the chat filter. The caller has cut the texts to their length. */
  export function storeReport(nk: nkruntime.Nakama, reporter: string | null, target: string, channelId: string, messageId: string, text: string, reason: string): void {
    // PostgreSQL has no NUL character. Encoded, because Nakama writes the arguments of a failed query into its log.
    var plain = function (value: string): string { return nk.base16Encode(value.replace(/\u0000/g, "")); };
    nk.sqlExec(
      "INSERT INTO game.chat_report (reporter, target, channel_id, message_id, text, reason) VALUES ($1::uuid, $2::uuid,"
        + " convert_from(decode($3::text, 'hex'), 'UTF8'), convert_from(decode($4::text, 'hex'), 'UTF8'), convert_from(decode($5::text, 'hex'), 'UTF8'), convert_from(decode($6::text, 'hex'), 'UTF8'))",
      [reporter, target, plain(channelId), plain(messageId), plain(text), plain(reason)],
    );
  }

  function reportAuto(nk: nkruntime.Nakama, logger: nkruntime.Logger, userId: string, channelId: string, text: string): void {
    try {
      storeReport(nk, null, userId, channelId.slice(0, 128), "", text.slice(0, 512), "auto");
    } catch (e) {
      logger.warn("chat auto report failed " + String(e));
    }
  }

  /**
   * Single place for an external moderation call later. Synchronous and local for
   * now; return a code to reject, or null.
   */
  export function onMessage(_nk: nkruntime.Nakama, _logger: nkruntime.Logger, _userId: string, _channelId: string, _content: Content): string | null {
    return null;
  }

  export function beforeJoin(ctx: nkruntime.Context, _logger: nkruntime.Logger, _nk: nkruntime.Nakama, envelope: nkruntime.Envelope): nkruntime.Envelope {
    var join = envelope.channelJoin;
    if (!join || !ctx.userId) throw new Error("room_not_allowed");
    var scope = scopeOf(ctx);
    var type = Number(join.type || 1);
    var target = typeof join.target === "string" ? join.target : "";
    // Direct chat is closed for everyone (docs/contracts/social-travel.md §9). Whoever opens it has to
    // check blocks, friendship and social_prefs.dms in beforeSend too: a channel outlives an unfriending.
    if (type === 2) throw new Error("not_allowed");
    if (type === 1) {
      if (!HubGames.roomAllowed(scope, gameOf(ctx), target)) throw new Error("room_not_allowed");
      return envelope;
    }
    if (scope !== "hub" && scope !== "") throw new Error("room_not_allowed");
    if (type === 3) return envelope; // Nakama enforces group membership.
    throw new Error("room_not_allowed");
  }

  export function beforeSend(ctx: nkruntime.Context, logger: nkruntime.Logger, nk: nkruntime.Nakama, envelope: nkruntime.Envelope): nkruntime.Envelope {
    var send = envelope.channelMessageSend;
    var userId = ctx.userId || "";
    if (!send || !UUID.test(userId)) throw new Error("chat_rejected");
    var checked = validate(typeof send.content === "string" ? send.content : "");
    if (!checked.ok || !checked.content) throw new Error(checked.code || "chat_rejected");
    var content = checked.content;
    var channelId = typeof send.channelId === "string" ? send.channelId : "";
    if (mutedUntil(nk, logger, userId) > Date.now()) throw new Error("chat_muted");
    var filtered = filter(content.text);
    if (filtered.hard) {
      reportAuto(nk, logger, userId, channelId, content.text);
      throw new Error("chat_rejected");
    }
    var now = Date.now();
    var refill = isGuest(nk, logger, userId) ? GUEST_REFILL_MS : REFILL_MS;
    var bucketKey = "chat:" + userId;
    var bucket = takeToken((nk.localcacheGet(bucketKey) as string | null) || null, now, refill);
    if (!bucket.allowed) {
      nk.localcachePut(bucketKey, bucket.state, 60);
      throw new Error("chat_rate_limited");
    }
    var dupKey = "chatlast:" + userId;
    var last = nk.localcacheGet(dupKey);
    var sig = nk.sha256Hash(content.text.toLowerCase());
    if (typeof last === "string" && last === sig) throw new Error("chat_duplicate");
    var verdict = onMessage(nk, logger, userId, channelId, content);
    if (verdict) throw new Error(verdict);
    nk.localcachePut(bucketKey, bucket.state, 60);
    nk.localcachePut(dupKey, sig, DUPLICATE_MS / 1000);
    content.text = filtered.text;
    send.content = JSON.stringify(content);
    return envelope;
  }

  export function beforeReadonly(_ctx: nkruntime.Context, _logger: nkruntime.Logger, _nk: nkruntime.Nakama, _envelope: nkruntime.Envelope): nkruntime.Envelope {
    throw new Error("chat_readonly");
  }
}
