import data from "./museum.json" with { type: "json" };
import { Venue } from "./schema.ts";

export * from "./schema.ts";

export const museum: Venue = Venue.parse(data);
