-- Closes Nakama's "friends of friends" call, which would show every login the friends of their friends,
-- also someone who blocked them. Nakama 3.41 accepts a JavaScript hook for it and never calls it, so this
-- one hook is Lua. The other stock calls are closed in modules/src/main.ts (docs/contracts/social-travel.md §9).
local nk = require("nakama")

nk.register_req_before(function(context, payload)
  error({ "social_rpc_only", 7 })
end, "ListFriendsOfFriends")
