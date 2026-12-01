# Cutscene index

28 stills. All 28 are new pictures. The hub tells this story in Sprotel's talk panel, patron barks, door examines, signs, and HUD cards. It has no story-image player to replace. Acts are the saga's themes as they land in the Club. The Club itself sits beside every act. Act 4 here is last call and the three doors. It is not the Coop-Battle reveal, and it does not show who holds the minds.

Priority: **must** is the spine. **should** is the set a full pass wants. **nice** is the one still the room already implies with a flicker of neon.

**First entry, and the only player figure:** CS-01. There is no fixed player character and no fight in the Club. Avatars are chosen in `CHARACTERS` (`apps/hub/src/config.ts`) and stored in `hub.look.v1`. The default body is `wizard`. CS-01 is the first time the account walks into the bar (`enterInterior` in `content.ts`, `hub.club.visited` still unset). That one picture may show the default wizard as a generic stand-in, in the doorway. Every other row is an NPC, an enemy-at-the-door, or an object. The near floor is empty.

A name leads two stills only when the plan is one before-and-after pair:

- Sprotel: CS-01 arrival, CS-26 last call.
- The cabinet: CS-04 the toy, CS-14 the slot that wakes.
- The heartbeat door: CS-16 shut, CS-25 listening.
- The Hatchery shell: CS-23 warm, CS-24 cracked.

No other lead repeats.

| ID | Title | Act | Lead | Where | Priority |
| --- | --- | --- | --- | --- | --- |
| CS-01 | Sand on the Threshold | 1 | Sprotel Bitcoin. The generic wizard is also in the doorway, first entry only | Club door, first visit | must |
| CS-02 | The Alarm Slips | 1 | A wall speaker with no mouth | Inside the glass, the ripple dying | must |
| CS-03 | Same Stool, Same Night | 1 | Stool Regular | The eight stools | should |
| CS-04 | A Toy in the Corner | 1 | The arcade cabinet | Back wall, `arcade_spot` | must |
| CS-05 | Mud on the Plinth | 1 | Tidebreaker Belt | Plinth beside the cabinet | must |
| CS-06 | Little Blue Stays | 1 | Little Blue | Threshold, club-local (1.7, 1.6) | should |
| CS-07 | Tubes, Not a Name | 1 | The neon, as blank tubes | Above the back bar, `neon_sign_slot` | nice |
| CS-08 | Thinner in Here | 1 | Awakened Sproto | A stool, after a Fighter return | should |
| CS-09 | Walked Out | 2 | Rugger | Outside the glass, after `#from=sproto` | must |
| CS-10 | No Grey Seats | 2 | Grey Suit | The entrance, after `#from=peoples-bitcoin` | must |
| CS-11 | The Till Won't Print | 2 | The register | On the bar top | should |
| CS-12 | Never the Real One | 2 | Tinubu's Crown | On the bar, unworn | must |
| CS-13 | The Name That Left | 2 | The leaderboard TV, blank | Back wall, `leaderboard_tv` | should |
| CS-14 | The Slot Takes a Breath | 2 | The cabinet's odd slot (pair with CS-04) | Left of the cabinet, spot (-7.35, 12.33) | must |
| CS-15 | Seams in the Floor | 3 | Nobu, the mechanical dog | The club floor, after `#from=nobu` or while `pet_nobu` follows | must |
| CS-16 | No Handle | 3 | The heartbeat door (pair with CS-25) | Back wall, spot (-9.9, 12.15) | must |
| CS-17 | Left at the Fence | 3 | A cone | Outside the picket fence | should |
| CS-18 | Heavy Little Light | 3 | HPOS10I Core | On the bar | must |
| CS-19 | Don't Wear Them | 3 | Space Goggles, unworn | On a stool | must |
| CS-20 | A Wall in the Mural | 3 | The mural panel | Left wall, `mural_panel` | should |
| CS-21 | Not From One Lap | 3 | A driverless car, double-exposed | Seen through the club glass, paddock colour `#19d3c5` | should |
| CS-22 | The Lights Agree | 3 | The four lit sockets | Plaza monument, hall door shut behind | must |
| CS-23 | Warm Shell | 4 | The Hatchery shell (pair with CS-24) | Floor beside the bar, spot (-8.8, 6.8) | must |
| CS-24 | Wet Horizon | 4 | The same shell, cracked | Same spot, open | must |
| CS-25 | The Door Listens | 4 | The heartbeat door, singing | Same door as CS-16 | must |
| CS-26 | The Light Stays On | 4 | Sprotel Bitcoin (pair with CS-01) | Behind the stick, stools empty | must |
| CS-27 | Shadows in the Glass | 4 | One hollow sproto in the cabinet glass | The cabinet screen, before Coop | must |
| CS-28 | An Anchor on the Bar | 4 | Marina Anchor | On the bar, after `#from=sproto-coop-battle` | should |

Counts: Act 1, 8. Act 2, 6. Act 3, 8. Act 4, 6.

Must: 18. Should: 9. Nice: 1.

Files: [act-1-waking.md](cutscenes/act-1-waking.md), [act-2-the-lies.md](cutscenes/act-2-the-lies.md), [act-3-escape-pieces.md](cutscenes/act-3-escape-pieces.md), [act-4-breakthrough.md](cutscenes/act-4-breakthrough.md).
