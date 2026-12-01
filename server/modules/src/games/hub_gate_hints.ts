// Fills the three saga doors' locked hint pools. 0034 inserted the gates with NULL pools.
// The column is one text value: newline-separated examine lines. Clients pick one line and
// never render missing item ids. Closer and unlock copy stays on the client.
// Each statement writes only while the pool is still NULL, so a later edit is left alone.
// Statements are plain template literals: the migration checksum reader rejects concatenation.
HubSchema.register({
  id: "0082_hub_gate_hints",
  statements: [
    `UPDATE game.hub_gate SET locked_hint_pool = $hub_vcoin$The screen's dark. The coin slot isn't the usual shape.
INSERT V. ...Whatever that means.
It hums like it's waiting for someone in particular.
Regular coins just bounce back out.
Someone scratched a tiny letter next to the slot. Just one.
$hub_vcoin$ WHERE gate_id = 'hub_arcade_vcoin_game' AND locked_hint_pool IS NULL`,
    `UPDATE game.hub_gate SET locked_hint_pool = $hub_quantum$No handle. No keyhole. Just a slot shaped like a heartbeat.
Something hums on the other side. It wants what you don't have yet.
It's listening for a song. You're not humming it.
Whatever opens this was broken up and scattered a long way from here.
Put your ear to it. Somewhere, very far off, a dog barks.
$hub_quantum$ WHERE gate_id = 'hub_quantum_door' AND locked_hint_pool IS NULL`,
    `UPDATE game.hub_gate SET locked_hint_pool = $hub_hatchery$Something about this door wants proof you've been everywhere.
Warm, like an egg nobody's ready to hatch yet.
You've stood in this place before. In a ring, in a cabinet, in a coin queue. Never like this.
Scratches on the shell-shaped door. Souvenirs from every world, it seems to say. Bring them home.
Not yet. Eggs don't hatch because you knock.
It doesn't want money. It wants the things you only get by finishing.
$hub_hatchery$ WHERE gate_id = 'hub_hatchery' AND locked_hint_pool IS NULL`,
  ],
});
