export type CharacterId = "avo" | "apricot" | "hatopus" | "pm1" | "routary" | "potato";

export type CharacterSpec = {
  id: CharacterId;
  indexLabel: string;
  shortName: string;
  name: string;
  trait: string;
  line: string;
  moveLabel: string;
  actionLabel: string;
  actionAnnouncement: string;
  image: string;
  thumb: string;
  width: number;
  height: number;
  groundV: number;
};

export const CHARACTERS: CharacterSpec[] = [
  {
    id: "avo",
    indexLabel: "01",
    shortName: "Avo",
    name: "Avo Janitor",
    trait: "Backlog Hygiene",
    line: "Cleans up the backlog nobody else wants.",
    moveLabel: "Sweep floor",
    actionLabel: "Make Avo Janitor mop the floor",
    actionAnnouncement: "Avo Janitor mops the floor.",
    image: new URL("../assets/characters/avo-janitor.avif", import.meta.url).href,
    thumb: new URL("../assets/characters/thumbs/avo.avif", import.meta.url).href,
    width: 1101,
    height: 1429,
    groundV: 0.947,
  },
  {
    id: "apricot",
    indexLabel: "02",
    shortName: "Apricot",
    name: "Apricot Orchestrator",
    trait: "Multi-Agent Sync",
    line: "Keeps a tiny robot team working in time.",
    moveLabel: "Conduct bots",
    actionLabel: "Make Apricot Orchestrator conduct the bots",
    actionAnnouncement: "Apricot Orchestrator conducts the bots.",
    image: new URL("../assets/characters/apricot-orchestrator.avif", import.meta.url).href,
    thumb: new URL("../assets/characters/thumbs/apricot.avif", import.meta.url).href,
    width: 1102,
    height: 1427,
    groundV: 0.955,
  },
  {
    id: "hatopus",
    indexLabel: "03",
    shortName: "Hatopus",
    name: "Hatopus",
    trait: "Context Switching",
    line: "Wears multiple hats, but not quite the right ones.",
    moveLabel: "Juggle hats",
    actionLabel: "Make Hatopus juggle the hats",
    actionAnnouncement: "Hatopus juggles the hats.",
    image: new URL("../assets/characters/hatopus.avif", import.meta.url).href,
    thumb: new URL("../assets/characters/thumbs/hatopus.avif", import.meta.url).href,
    width: 1060,
    height: 1484,
    groundV: 0.951,
  },
  {
    id: "pm1",
    indexLabel: "04",
    shortName: "PMStation",
    name: "PMStation",
    trait: "Launch Control",
    line: "Owns the launch but controls almost nothing.",
    moveLabel: "Power cycle",
    actionLabel: "Make PMStation power cycle",
    actionAnnouncement: "PMStation performs a power cycle.",
    image: new URL("../assets/characters/pm-one.avif", import.meta.url).href,
    thumb: new URL("../assets/characters/thumbs/pm1.avif", import.meta.url).href,
    width: 1103,
    height: 1426,
    groundV: 0.952,
  },
  {
    id: "routary",
    indexLabel: "05",
    shortName: "Routary",
    name: "Routary",
    trait: "Signal Triage",
    line: "Sends every question to the person who can answer it.",
    moveLabel: "Route call",
    actionLabel: "Make Routary route a call",
    actionAnnouncement: "Routary routes a call.",
    image: new URL("../assets/characters/routary-phone.avif", import.meta.url).href,
    thumb: new URL("../assets/characters/thumbs/routary.avif", import.meta.url).href,
    width: 1105,
    height: 1424,
    groundV: 0.958,
  },
  {
    id: "potato",
    indexLabel: "06",
    shortName: "Potato",
    name: "Product Potato",
    trait: "Roadmap Vibes",
    line: "Makes the plan, then loses it near the bar.",
    moveLabel: "Hit the floor",
    actionLabel: "Make Product Potato dance",
    actionAnnouncement: "Product Potato dances.",
    image: new URL("../assets/characters/product-potato.avif", import.meta.url).href,
    thumb: new URL("../assets/characters/thumbs/potato.avif", import.meta.url).href,
    width: 1194,
    height: 1317,
    groundV: 0.916,
  },
];
