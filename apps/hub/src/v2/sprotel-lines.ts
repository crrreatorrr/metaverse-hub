import type { GameId } from '@metaverse/hub-sdk';
import { ownsFourLights } from '../core/relics';

/**
 * Sprotel's act banks, everyday Club lines, and return callbacks.
 * Spoken lines never name a price, the Egregore, a Maker, or a creator, and they never call a sproto a robot.
 * The three shipped greetings stay in `SPROTEL_GREETINGS` (sprotel-talk.ts) and in the Act 1 pool.
 */

export type ClubAct = 1 | 2 | 3 | 4;

export type TalkTopicId = 'store' | 'verse' | 'cabinet' | 'place' | 'rumors' | 'doors' | 'wall' | 'come' | 'bye';

export const HATCHERY_KEYS = [
  'arc_the_remote',
  'duel_time_spirit_potion',
  'pb_space_goggles',
  'hub_v_coin',
  'hub_life_medal',
  'quantum_cell',
] as const;

/** Closed-store refusal. Currency is named. No item, no price, no rate. */
export const STORE_REFUSAL =
  "The Verse store isn't open yet. When it is, have a look. Everything on the shelf is priced in Verse.";

export const VERSE_ANSWER =
  'Win in the games and they pay you Tickets. Ten Tickets trade for one Verse, up to 50 Verse a day from each game.';

export const CABINET_ANSWER =
  'Sproto Arcade, Sproto Fighter and Sproto Coop Battle. Stand in front of it and press E, or A on a controller, to pick one.';

/** The three greetings the Bar shipped with. They stay the no-context pool and sit in the Act 1 pool. */
export const SHIPPED_GREETINGS: readonly string[] = [
  "Welcome to the Bar. What'll it be?",
  'Pull up a stool. Glass is clean, mostly.',
  "Back again? The cabinet's warm and the taps are cold.",
];

/** Everyday greetings from the Club banks. Kept as written. */
export const EVERYDAY_GREETINGS: readonly string[] = [
  'Welcome to the Club. Pull up a stool.',
  "Evening, wizard. Butterbeer's cold if you want one.",
  'Ah, a familiar bald head. Good to see you.',
  'Come in, come in. Kick the sand off your boots.',
  "Welcome back, Sproto. Your usual seat's free.",
  'Hey there. Quiet night. Well, quiet until the Big Ticker Party.',
  'Look who walked in. The 10 flickered, it only does that for regulars.',
  'Welcome to Club HPOS10I. Best view on the plaza.',
  'Oh good, company. The Firewhiskey was starting to look tempting.',
  "Ho ho. Yes, the hat stays on. It's always the season in here.",
  'Welcome, traveller. Long day in the portals?',
  'Gm, friend. Grab a seat. The nachos just came out.',
  "There you are. The Sprotos were wondering where you'd got to.",
  'Step inside. Dogs welcome, wizards too.',
  'Hey, wizard. Morelight said you might drop by.',
  "Welcome in. Mind the foosball table, it's been a rough night for it.",
  'Come on in. Every backpack needs somewhere to rest.',
  'Hello again. The Hall of Champions has had some movement since you left.',
  'Welcome, Sproto. Sit, stay a while.',
  'Ah, a customer. Ten out of ten timing.',
];

export const EVERYDAY_GOODBYES: readonly string[] = [
  'Mind the step on your way out.',
  'Come back when your pockets jingle.',
  'Cheers. Open ten till two, every day.',
  'Take care out there, wizard.',
  'Give Nobu a pat for me.',
  'Safe travels through the portals.',
  'See you around, Sproto.',
  'Off you go. Win one for the bar.',
  'Watch out for grey suits out there.',
  'Leaving already? Bring a friend next time.',
  "Bring back a good story. Tuesday's trivia could use some new ones.",
  'The light stays on for you.',
  "Keep your staff charged and your hat on. Darts on Wednesday if you're around.",
  'Until next time, friend.',
  "Go on, that leaderboard won't climb itself.",
  'Bye now. Mind the little blue one by the door.',
  "Same stool, same Butterbeer, whenever you're back.",
  'Farewell, wizard. Stay blue.',
  "Don't stay away too long. Friday's the Big Ticker Party.",
  'Ho ho. Off you go.',
];

const FIRST_VISIT_GREETINGS: readonly string[] = [
  'Welcome to the Club. Pull up a stool.',
  "Evening, wizard. Butterbeer's cold if you want one.",
  'Come in, come in. Kick the sand off your boots.',
  'Welcome to Club HPOS10I. Best view on the plaza.',
  'Come on in. Every backpack needs somewhere to rest.',
];

const PLACE_LINES: readonly string[] = [
  "A bar. Officially. Unofficially, it's where you sit when the portals have had enough of you.",
  'Sprotel. I pour, I polish, I listen more than I talk. That last part surprises people.',
  "They go where they say they go. The Castle, the White House, Green Hill, the Kennel. Cabinet's in the corner if you like your trouble smaller. I wouldn't start by asking what they're all for.",
];

const ACT_GREETINGS: Record<ClubAct, readonly string[]> = {
  1: [
    'Long day in the portals? Or have you not picked one yet.',
    "If you're new, start wherever the lights look friendly. They aren't, but you have to start somewhere.",
    "Cabinet in the corner does Fighter, Arcade, and a fight you shouldn't take alone. Rings are out on the plaza.",
    'People come in here to forget a loop. Funny thing is, this is the first room where they start to remember.',
    "Evening, wizard. You look like you just noticed the night is a copy. Sit anyway. Butterbeer's real enough.",
  ],
  2: [
    "Castle crowd's been in and out. Wipe your boots, and maybe your contracts.",
    "Grey suits have been asking for names. I don't do names. I do Butterbeer.",
    "Official stories are why I have a bar. Sit. We'll do unofficial.",
    'You look like someone offered you a shortcut. Take the stool instead.',
  ],
  3: [
    "You look like you've been collecting endings. I collect glasses. We should get along.",
    "If a white Akita trots through, he drinks water and I don't ask for Verse. House rule.",
    "Green on your boots, or dust that isn't Nassau sand. Yeah. I see it.",
    "Doors have been humming that didn't used to. I polish. I don't shush them.",
  ],
  4: [
    "You've brought a lot of endings back to my bar. That's usually when a place like this stops being a place.",
    "Quiet night. The kind that isn't peace. Sit if you need a glass. Then go together.",
    "Cabinet's third game still wants a crew. Hatchery's been listening. I wouldn't choose between them on an empty glass.",
    'Look who walked in. The 10 flickered. It only does that for regulars.',
  ],
};

const ACT_RUMORS: Record<ClubAct, readonly string[]> = {
  1: [
    "Trenches first, if you're the type who needs to hit something to understand it. First thing you knock loose might be a belt. Might be a person.",
    "Fat Head's machine spits a coin if you're kind about the breakwater. The Sheriff, if you get that far, hands out something you shouldn't point at my furniture.",
    "If they say you shouldn't be awake, you're probably doing it right. Don't tell them I said that.",
    "A fight in here gets you thrown out, not remembered. If you're going to wake somebody, do it in the cabinet, not on my pass.",
    'A fight in my Club gets you thrown out. A fight in that cabinet can wake somebody. Don\'t mix them up.',
  ],
  2: [
    "Castle's all ruggers and smiles. Don't sell anything you can't get back.",
    "They'll offer you money, tickets, a shortcut. Take the fight. Leave the contract on the table.",
    "If a man in a crown says he doesn't want your money, believe him. That's worse.",
    "There's a shard in that house older than the lockdown story. If you followed something in here that I didn't see, don't narrate it to the room.",
    "Official story is a lockdown and an accident. I wasn't there. That's what they all say.",
    'If Morelight is showing you the pillars, listen to the pillars, not just the mustache.',
    "No tabs. No soul-deals. Anyone selling an exit they don't have gets walked out. That's the Club.",
    "They wanted a receipt. I have glasses and a till Morelight already counted. That's the whole of my paperwork.",
    'Crown\'s at the end of a lot of bad deals. Potion comes off the same stool. Computer\'s how you leave, if you\'ve still got the money.',
  ],
  3: [
    "Give Nobu a pat for me. Mechanical or not, he's the only one in this plaza who always finds the dogs.",
    'He hates the cones. Good. Somebody should.',
    "If a white Akita trots past a door with no handle, I'd follow the dog, not the door.",
    "Green Hill's pretty until it isn't. Bring back what glows at the core, if you can keep your feet.",
    "Club's named after that backpack for a reason. Doesn't mean the green places are friendly.",
    "There's a paddock that isn't on my board yet. Win the lot, they say, and the last car isn't from any particular lap.",
    'Word is you don\'t buy that last car. You win every race until the clock gets confused.',
    "There's a country out there that still talks like a fairy tale. That's not the same as being safe. People come back talking about a wall. Walls only matter if somebody decided you shouldn't cross them.",
    'In the quiet country, the wall is the quest they don\'t write on the board. Hidden paths, old seals, a way over if you stay awake in the story.',
    "Some of those souvenirs only talk to a friend they haven't met yet. If a thing in your pocket feels unfinished, it probably is.",
    "If an old garden offers you a seed, take the seed. If a broken seal offers you a throne, don't.",
    "Some vehicles keep time. Some spend it. I know which kind I'd want if a door was closing.",
    'Farther in, if something tries to stop you leaving, the proof is how this house will know you made it.',
  ],
  4: [
    "Third game on the cabinet is shadows of us. Don't go alone if you can help it.",
    "I've stood in that lineup myself, on a good night. The shadows still know my hat.",
    "If you get past the machines, there's a layer the voice can't see. I won't try to describe it. I haven't got the glasses for it.",
    "Hatchery's cracked, or it will when you touch it. I wouldn't stay on this stool.",
    "I won't tell you what's on the other side. Not because I like secrets. Because a barman's job is to send you out standing.",
    "That's the one. Shadows of us, a crew at a time. If you get past the machines, there's a layer the voice can't see. I won't try to describe it. I haven't got the glasses for it.",
    "Go together. I keep the light on. I don't follow.",
    "Third one's a crew fight. Shadows of us. I wouldn't go in solo if you can help it, even early.",
  ],
};

const ACT_GOODBYES: Record<ClubAct, readonly string[]> = {
  1: [
    'Off you go. Win one for the bar.',
    'The light stays on for you.',
    "Cabinet'll keep. Start with the one that looks like a toy. That's how a lot of us started.",
  ],
  2: [
    'Watch out for grey suits out there.',
    'White House is on the plaza if the login said you were late for a swearing-in.',
    "Keep your soul on this side of the Castle gate. I'm particular about that.",
  ],
  3: [
    'Give Nobu a pat for me.',
    'If something out there tries to stop you leaving, come back standing. This house notices proof.',
    "Kennel, Green Hill, or a rumor I can't point at yet. Your feet know. I won't rank them.",
  ],
  4: [
    "Ho ho. Off you go. I'll polish this until the 10 flickers again.",
    'The light stays on for you.',
    "Don't go alone. I'm not coming. Those are both the job.",
  ],
};

const FOUR_LIGHTS_LINES: readonly string[] = [
  'Look at you. All four lights. Not many stools have seen that.',
  "The coin in the cabinet isn't a fifth, before you ask. I don't make the rules. I just notice them.",
  "If the Hall of Champions just got louder, that's not applause. That's a warning with good manners.",
  "Go stand in the list, don't just read it. Finished isn't holy. It's company.",
];

const WALL_LINES: readonly string[] = [
  "I poured the drinks. I didn't pour the ocean.",
  "If I had that answer, I wouldn't still be polishing this glass.",
  'Some doors you open with a key. Some you open by not asking me.',
  'Ask the rooms. They lie less than people. Still lie, though.',
];

const WALL_PUSH =
  "If there's a name, it isn't one I say over a Butterbeer. Go together. Come back standing. That's all I sell tonight.";

const COME_ALONG =
  "Somebody has to keep the light on. Go together. If the next room is quiet, that's not peace. That's a chance.";

const WHAT_I_AM =
  "Good. Belonging to the program is how people stay asleep. You're a mind on a stool, wizard. Drink, then go prove it somewhere louder.";

const PET_GREETING: Readonly<Record<string, string>> = {
  pet_nobu: "There's my favorite machine. Don't tell the other regulars I said that. Give him a pat for me.",
  pet_baby_sproto: "First honest Verse, first little shadow. Don't sell it a shortcut.",
  pet_four_lights_sproto: "That one only shows up when the Hall does. I don't make the rules.",
  pet_sproto_pup: "Hatchery's already got a cousin on your heels. Careful how you say that word in this room.",
  pet_duelist_sproto: 'Crown-shadow. No contracts. Good.',
  pet_speed_sproto: 'Green-hill quick. Wipe the grass.',
  pet_mecha_sproto: 'Kennel cousins. The mechanical one still gets the water. House rule is about Nobu, not every toy.',
  pet_conehead_sproto: 'Kennel cousins. The mechanical one still gets the water. House rule is about Nobu, not every toy.',
};

const DOOR_ASIDES = {
  picky: "That machine's picky. House Verse won't impress it. Neither will I.",
  pressStart: "PRESS START, is it. Don't wave any remotes at it. And don't ask me what game that is until you've come back.",
  noHandle: "No handle, see. I don't hang coats on it and I don't pretend it's a cellar.",
  sings: "Your dog brought something home that sings. Don't show me. I already hear it.",
  quietHall: "If that hallway is quiet, that's not peace. That's a chance. Take a crew if you can. I stay with the light.",
  notVerse: "That one isn't a cellar either. Don't offer it Verse. It isn't that kind of hungry.",
  thinner: "Thinner than last week, isn't it. I'm not counting. I'm just wiping a glass in front of it.",
  nest: "The nest was next to the bar the whole time. Of course it was. Go together if you can. I'll keep the light on.",
} as const;

export interface TalkInput {
  from: GameId | null;
  relics: ReadonlySet<string>;
  items: ReadonlySet<string>;
  pet: string | null;
  examinedDoor: boolean;
  firstVisit: boolean;
  askedCreator: boolean;
  callbackFresh: boolean;
}

export interface TalkContext {
  act: ClubAct;
  from: GameId | null;
  relics: ReadonlySet<string>;
  items: ReadonlySet<string>;
  pet: string | null;
  doorsKnown: boolean;
  firstVisit: boolean;
  askedCreator: boolean;
  callbackFresh: boolean;
  ownsFourLights: boolean;
}

export function clubAct(input: Pick<TalkInput, 'from' | 'relics' | 'items'>): ClubAct {
  const { from, relics, items } = input;
  const allSix = HATCHERY_KEYS.every((id) => items.has(id));
  // A Coop return counts as the breakthrough tell. The client has no separate deep-run flag.
  if (items.has('quantum_cell') || allSix || from === 'sproto-coop-battle') return 4;
  if (
    from === 'nobu' ||
    from === 'hpos10i' ||
    from === 'sproto-racer' ||
    from === 'sproto-open-world' ||
    relics.has('cones_tip') ||
    relics.has('hpos10i_core')
  ) {
    return 3;
  }
  if (from === 'sproto' || from === 'peoples-bitcoin' || relics.has('tinubu_crown') || relics.has('genesis_shard')) return 2;
  return 1;
}

export function talkContext(input: TalkInput): TalkContext {
  const holdsDoorKey = HATCHERY_KEYS.some((id) => input.items.has(id));
  return {
    act: clubAct(input),
    from: input.from,
    relics: input.relics,
    items: input.items,
    pet: input.pet,
    doorsKnown: input.examinedDoor || holdsDoorKey,
    firstVisit: input.firstVisit,
    askedCreator: input.askedCreator,
    callbackFresh: input.callbackFresh,
    ownsFourLights: ownsFourLights(input.relics),
  };
}

export function emptyTalkInput(from: GameId | null = null): TalkInput {
  return {
    from,
    relics: new Set(),
    items: new Set(),
    pet: null,
    examinedDoor: false,
    firstVisit: false,
    askedCreator: false,
    callbackFresh: Boolean(from),
  };
}

/** `pick` is in [0, 1). Skips `last` when the pool has another line. */
export function pickLine(lines: readonly string[], pick: number, last?: string): string {
  if (lines.length === 0) return '';
  const filtered = last && lines.some((line) => line !== last) ? lines.filter((line) => line !== last) : lines;
  const pool = filtered.length > 0 ? filtered : lines;
  const index = Math.min(pool.length - 1, Math.max(0, Math.floor(pick * pool.length)));
  return pool[index] ?? '';
}

/** A first stool: no return hash and no Relic yet. Starter items do not count as progress. */
function isNewRegular(ctx: TalkContext): boolean {
  return ctx.firstVisit && ctx.act === 1 && !ctx.from && ctx.relics.size === 0;
}

function has(ctx: TalkContext, id: string): boolean {
  return ctx.relics.has(id) || ctx.items.has(id);
}

function ownedCount(ctx: TalkContext, ids: readonly string[]): number {
  let count = 0;
  for (const id of ids) if (has(ctx, id)) count += 1;
  return count;
}

/** Return-callback lines. Item lines win over the mid-run lines. Prize lines we cannot detect stay out. */
export function returnLines(ctx: TalkContext): readonly string[] {
  switch (ctx.from) {
    case 'sproto-fighter':
      if (has(ctx, 'tidebreaker_belt')) {
        return [
          "That's a new belt. Mud still on it. The trenches don't let go easy.",
          "First thing you knocked loose took up space on my plinth. That's as close as I come to a speech.",
          "Freed ones have been coming in looking like they just remembered somebody else's dream. I pour. I don't interrogate.",
          "There's a voice in a lot of them. It's quieter when they sit here.",
          "You've been through a hatchery already, in a ring. Careful how you say that word in this room. We've got another door that likes it.",
          'You came back through a portal. Most people only go one way.',
          'If somebody in there offered to send you to answers, take the ride, not the speech.',
          "The cabinet's still humming. Arcade's the same places with worse manners. You'll know them and you won't.",
        ];
      }
      return [
        'You knocked somebody down and they got up different, didn\'t they. Happens.',
        "If they say you shouldn't be awake, you're probably doing it right. Don't tell them I said that.",
        "Mud on the boots, not on my floor if you can help it. Sit. The voice is quieter here. I don't know why, and I like not knowing some things.",
      ];
    case 'sproto-arcade':
      if (has(ctx, 'arc_the_remote')) {
        return [
          "Don't wave that thing at my cabinet. It already has enough opinions.",
          "Channel-changer, is it. Useful. Also how people disappear into computers. Keep it in a pocket, not a conversation.",
        ];
      }
      if (has(ctx, 'breakwater_coin')) {
        return ["That's a coin from a marina, not from my till. Good. I like souvenirs that aren't trying to be money."];
      }
      return [
        "Those machines look like rooms you've already walked. That's not a coincidence, and it's not an explanation.",
        "Everybody who plays that one comes back talking about a vault. I wouldn't go looking for a door with a nameplate.",
      ];
    case 'sproto': {
      const lines: string[] = [];
      if (has(ctx, 'tinubu_crown')) lines.push('Heavy hat. You can put it on the bar, not on a contract.');
      if (has(ctx, 'duel_time_spirit_potion')) {
        lines.push("That potion you took off the last one? No good in a duel. Doesn't mean it's no good. Doesn't mean I can pour it either.");
        lines.push('Time sits in a bottle and waits for a later door. Not this stool. Not tonight.');
      }
      if (lines.length > 0) return lines;
      return [
        "Castle crowd's all ruggers and smiles. Don't sell anything you can't get back.",
        "If a man in a crown says he doesn't want your money, believe him. That's worse.",
      ];
    }
    case 'peoples-bitcoin':
      if (has(ctx, 'hub_v_coin')) {
        return [
          "Did you hear that? Cabinet just took a breath. I didn't touch it.",
          "Slot's a funny shape tonight. I wouldn't feed it house change.",
          "You look like you followed something in here that I didn't see. That's fine. I only serve what I can see.",
        ];
      }
      if (has(ctx, 'genesis_shard')) {
        return ["Old light, that shard. Older than the story they handed you at the door. I don't do museums. I do notice."];
      }
      return [
        "Grey suits have been asking for names. I don't do names. I do Butterbeer.",
        'Official story is a lockdown and an accident. Official stories are why I have a bar.',
        'If Morelight is showing you the pillars, listen to the pillars, not just the mustache.',
      ];
    case 'nobu':
      if (has(ctx, 'quantum_cell')) {
        return [
          "Your dog brought something home that sings. Don't show me. I already hear it.",
          "Whatever you assembled out there, it isn't a treat and it isn't a tip. Keep it off the bar top.",
          "Door with no handle's been listening all week. I'd follow the song, when you're ready. I'd go with friends.",
        ];
      }
      if (ctx.pet === 'pet_nobu') {
        return ["There he is. Mechanical, loyal, and better at doors than I am. Water's on the house."];
      }
      return [
        'Give Nobu a pat for me. Looks like the cones finally lost a round.',
        "Tip's a mean little trophy. Keep it off the nachos.",
      ];
    case 'hpos10i':
      if (has(ctx, 'hub_life_medal')) {
        return [
          "That's a heavy little light you brought back. I'd keep it close. Not everything that hatches wants a prize. Some want proof.",
          'If you heard a dog bark when that world went quiet, you already know which ring to walk next.',
        ];
      }
      return [
        "That's a heavy little light you brought back. Core of something that didn't want to be carried. Careful on the stools.",
        "Grass on the boots. Darts regular's going to complain, and he'll be right, and I don't care.",
      ];
    case 'sproto-coop-battle':
      if (has(ctx, 'quantum_cell') || ownedCount(ctx, HATCHERY_KEYS) === HATCHERY_KEYS.length) {
        return [
          "If it was quiet in a way this bar isn't, that's not peace. That's a chance. Sit if you need to. Then decide if you're going back with a crew.",
          "You're back. Good. Questions aren't required. The light stayed on.",
          "You're back. Good. The nachos are the same. Questions aren't required.",
          "I kept the light on. That's the whole of my report.",
        ];
      }
      if (has(ctx, 'marina_anchor')) {
        return [
          "Anchor's a good thing to put down. Means you remember a marina that wasn't just a backdrop.",
          "I've stood in that lineup myself, on a good night. The shadows still know my hat.",
          "You went somewhere I can't follow from behind this bar. Come back when you can tell me what color it was. Or don't. I'll still pour.",
        ];
      }
      return [
        "I've stood in that lineup myself, on a good night. The shadows still know my hat.",
        "You went somewhere I can't follow from behind this bar. Come back when you can tell me what color it was. Or don't. I'll still pour.",
      ];
    case 'sproto-shooter':
      if (has(ctx, 'dragon_scale')) {
        return [
          "That's a trophy that knows what it is. Not every shiny thing opens a door, and that's a relief in a place like this. Shelf can take it.",
        ];
      }
      return [
        "Range is loud. You're louder. Welcome back.",
        "Range is loud, honest, and not a door out. If you like trophies that don't open anything, that's the one.",
      ];
    case 'sproto-racer':
      return [
        "There's a paddock that isn't on my board yet. Win the lot, they say, and the last car isn't from any particular lap.",
        "Some vehicles keep time. Some spend it. I know which kind I'd want if a door was closing.",
      ];
    case 'sproto-open-world':
      return [
        "There's a country out there that still talks like a fairy tale. That's not the same as being safe.",
        "People come back from that one talking about a wall. Walls only matter if somebody decided you shouldn't cross them.",
        "If an old garden offers you a seed, take the seed. If a broken seal offers you a throne, don't.",
      ];
    default:
      return [];
  }
}

export function greetingLines(ctx: TalkContext, last?: string): readonly string[] {
  if (ctx.callbackFresh && ctx.from) {
    const specific = returnLines(ctx);
    if (specific.length > 0) return specific;
  }
  const petLine = ctx.pet ? PET_GREETING[ctx.pet] : undefined;
  if (petLine && petLine !== last) return [petLine];
  if (isNewRegular(ctx)) return FIRST_VISIT_GREETINGS;
  const act = ACT_GREETINGS[ctx.act];
  if (ctx.act === 1) return [...act, ...SHIPPED_GREETINGS, ...EVERYDAY_GREETINGS];
  const fresh = last ? act.filter((line) => line !== last) : act;
  if (fresh.length > 0) return fresh;
  return [...act, ...EVERYDAY_GREETINGS];
}

export function rumorLines(ctx: TalkContext): readonly string[] {
  const specific = ctx.from ? returnLines(ctx) : [];
  const act = ACT_RUMORS[ctx.act];
  const lights = ctx.ownsFourLights ? FOUR_LIGHTS_LINES : [];
  const place = isNewRegular(ctx) ? PLACE_LINES : [];
  const belong = ctx.act === 1 ? [WHAT_I_AM] : [];
  return [...place, ...lights, ...specific, ...act, ...belong];
}

export function goodbyeLines(ctx: TalkContext): readonly string[] {
  return [...ACT_GOODBYES[ctx.act], ...EVERYDAY_GOODBYES];
}

export function doorAsideLines(ctx: TalkContext): readonly string[] {
  const keys = ownedCount(ctx, HATCHERY_KEYS);
  const lines: string[] = [];
  if (keys === HATCHERY_KEYS.length) lines.push(DOOR_ASIDES.nest);
  else if (keys > 0) lines.push(DOOR_ASIDES.thinner, DOOR_ASIDES.notVerse);
  else lines.push(DOOR_ASIDES.notVerse);
  if (has(ctx, 'quantum_cell')) lines.push(DOOR_ASIDES.sings, DOOR_ASIDES.quietHall);
  else lines.push(DOOR_ASIDES.noHandle);
  if (has(ctx, 'hub_v_coin')) lines.push(DOOR_ASIDES.pressStart);
  else lines.push(DOOR_ASIDES.picky);
  return lines;
}

export interface TalkAsk {
  id: TalkTopicId;
  ask: string;
}

const FAQ: readonly TalkAsk[] = [
  { id: 'store', ask: 'What are you selling?' },
  { id: 'verse', ask: 'How do I earn Verse?' },
  { id: 'cabinet', ask: "What's on the cabinet?" },
];

/** FAQ first, then the beats this visit has earned. `bye` stays last. */
export function topicsFor(ctx: TalkContext | null): readonly TalkAsk[] {
  const topics: TalkAsk[] = [...FAQ];
  const showPlace = Boolean(ctx && isNewRegular(ctx));
  if (showPlace) topics.push({ id: 'place', ask: 'What is this place?' });
  topics.push({ id: 'rumors', ask: 'Heard any rumors?' });
  if (ctx?.doorsKnown) topics.push({ id: 'doors', ask: "What's wrong with that door?" });
  topics.push({ id: 'wall', ask: 'Who built all this?' });
  if (ctx && ctx.act === 4) topics.push({ id: 'come', ask: 'Come with us.' });
  topics.push({ id: 'bye', ask: 'See you.' });
  return topics;
}

export function answerFor(id: TalkTopicId, ctx: TalkContext, pick: number, last?: string): string {
  switch (id) {
    case 'store':
      return STORE_REFUSAL;
    case 'verse':
      return VERSE_ANSWER;
    case 'cabinet':
      return CABINET_ANSWER;
    case 'place':
      return pickLine(PLACE_LINES, pick, last);
    case 'rumors':
      return pickLine(rumorLines(ctx), pick, last);
    case 'doors':
      return pickLine(doorAsideLines(ctx), pick, last);
    case 'wall':
      return ctx.askedCreator && ctx.act === 4 ? WALL_PUSH : pickLine(WALL_LINES, pick, last);
    case 'come':
      return COME_ALONG;
    case 'bye':
      return '';
    default:
      return '';
  }
}

export function goodbyeFor(ctx: TalkContext | null, pick: number, last?: string): string {
  const lines = ctx ? goodbyeLines(ctx) : EVERYDAY_GOODBYES;
  return pickLine(lines, pick, last);
}

/** Every Sprotel line this module can speak, for the banned-word scan. */
export function sprotelSpokenLines(): readonly string[] {
  const banks = [
    SHIPPED_GREETINGS,
    EVERYDAY_GREETINGS,
    EVERYDAY_GOODBYES,
    FIRST_VISIT_GREETINGS,
    PLACE_LINES,
    ...Object.values(ACT_GREETINGS),
    ...Object.values(ACT_RUMORS),
    ...Object.values(ACT_GOODBYES),
    FOUR_LIGHTS_LINES,
    WALL_LINES,
    [WALL_PUSH, COME_ALONG, WHAT_I_AM, STORE_REFUSAL, VERSE_ANSWER, CABINET_ANSWER],
    Object.values(PET_GREETING),
    Object.values(DOOR_ASIDES),
  ];
  const froms: GameId[] = [
    'sproto-fighter',
    'sproto-arcade',
    'sproto',
    'peoples-bitcoin',
    'nobu',
    'hpos10i',
    'sproto-coop-battle',
    'sproto-shooter',
    'sproto-racer',
    'sproto-open-world',
  ];
  const relics = ['tidebreaker_belt', 'breakwater_coin', 'tinubu_crown', 'genesis_shard', 'cones_tip', 'hpos10i_core', 'marina_anchor', 'dragon_scale'];
  const items = [...HATCHERY_KEYS];
  const spoken = banks.flat();
  for (const from of froms) {
    const bare = talkContext({ ...emptyTalkInput(from), callbackFresh: true });
    spoken.push(...returnLines(bare));
    const loaded = talkContext({
      ...emptyTalkInput(from),
      relics: new Set(relics),
      items: new Set(items),
      pet: 'pet_nobu',
      callbackFresh: true,
    });
    spoken.push(...returnLines(loaded));
  }
  return spoken;
}
