import { artworkById } from "@museum/collection";
import type { Venue } from "@museum/venue";

export const LINES = {
  full: "Sorry, the room is full right now. Please come back in about fifteen minutes.",
  welcome: "Welcome in! Enjoy the paintings.",
  groupWelcome: "Welcome, everyone! Please come in, and keep an arm's length from the paintings.",
  groupSplit:
    "Welcome! The room is almost full, so only some of you can come in now. Everyone else, please come back in about fifteen minutes.",
  climateGo: "The climate control needs help. I'm going to start the backup unit.",
  climate: "The climate unit is running. The paintings are safe.",
  climateAlready: "The climate unit is already running, so it is covering this too.",
  lightGo: "Too much sunlight on the paintings! I'm going to close the blinds.",
  light: "The blinds are closed. The paintings are safe.",
  touchGo: (work: string) => `Someone is touching ${work}. I'm on my way!`,
  touch: (work: string) =>
    `Please do not touch ${work}. Kindly step back, the painting is very fragile.`,
  thanks: "Thank you!",
} as const;

export function workName(venue: Venue, exhibitId: string): string {
  const exhibit = venue.exhibits.find((e) => e.id === exhibitId);
  const title = exhibit ? artworkById(exhibit.artworkId)?.title : undefined;
  return title ? `"${title}"` : "this painting";
}

export function everyLine(venue: Venue): string[] {
  const watched = venue.devices.flatMap((d) =>
    d.kind === "artwork" ? [workName(venue, d.exhibitId)] : [],
  );
  const { touchGo, touch, ...fixed } = LINES;
  return [...watched.flatMap((work) => [touchGo(work), touch(work)]), ...Object.values(fixed)];
}
