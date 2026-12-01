// Fills the three saga doors' locked hint pools. 0034 inserted the gates with NULL pools.
// The column is one text value: newline-separated examine lines. Clients pick one line and
// never render missing item ids. Closer and unlock copy stays on the client.
// Each statement writes only while the pool is still NULL, so a later edit is left alone.
HubSchema.register({
  id: "0082_hub_gate_hints",
  statements: [
    "UPDATE game.hub_gate SET locked_hint_pool = $hub_vcoin$\n" +
      "The screen's dark. The coin slot isn't the usual shape.\n" +
      "INSERT V. ...Whatever that means.\n" +
      "It hums like it's waiting for someone in particular.\n" +
      "Regular coins just bounce back out.\n" +
      "Someone scratched a tiny letter next to the slot. Just one.\n" +
      "$hub_vcoin$ WHERE gate_id = 'hub_arcade_vcoin_game' AND locked_hint_pool IS NULL",
    "UPDATE game.hub_gate SET locked_hint_pool = $hub_quantum$\n" +
      "No handle. No keyhole. Just a slot shaped like a heartbeat.\n" +
      "Something hums on the other side. It wants what you don't have yet.\n" +
      "It's listening for a song. You're not humming it.\n" +
      "Whatever opens this was broken up and scattered a long way from here.\n" +
      "Put your ear to it. Somewhere, very far off, a dog barks.\n" +
      "$hub_quantum$ WHERE gate_id = 'hub_quantum_door' AND locked_hint_pool IS NULL",
    "UPDATE game.hub_gate SET locked_hint_pool = $hub_hatchery$\n" +
      "Something about this door wants proof you've been everywhere.\n" +
      "Warm, like an egg nobody's ready to hatch yet.\n" +
      "You've stood in this place before. In a ring, in a cabinet, in a coin queue. Never like this.\n" +
      "Scratches on the shell-shaped door. Souvenirs from every world, it seems to say. Bring them home.\n" +
      "Not yet. Eggs don't hatch because you knock.\n" +
      "It doesn't want money. It wants the things you only get by finishing.\n" +
      "$hub_hatchery$ WHERE gate_id = 'hub_hatchery' AND locked_hint_pool IS NULL",
  ],
});
