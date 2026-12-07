export type CharacterId = "avo" | "apricot" | "hatopus" | "pm1" | "routary" | "potato";

export type CharacterSpec = {
  id: CharacterId;
  name: string;
  line: string;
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
    name: "Avo Janitor",
    line: "Cleans up the backlog nobody else wants.",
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
    name: "Apricot Orchestrator",
    line: "Keeps a tiny robot team working in time.",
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
    name: "Hatopus",
    line: "Wears multiple hats, but not quite the right ones.",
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
    name: "PMStation",
    line: "Owns the launch but controls almost nothing.",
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
    name: "Routary",
    line: "Sends every question to the person who can answer it.",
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
    name: "Product Potato",
    line: "Makes the plan, then loses it near the bar.",
    actionLabel: "Make Product Potato dance",
    actionAnnouncement: "Product Potato dances.",
    image: new URL("../assets/characters/product-potato.avif", import.meta.url).href,
    thumb: new URL("../assets/characters/thumbs/potato.avif", import.meta.url).href,
    width: 1194,
    height: 1317,
    groundV: 0.916,
  },
];
