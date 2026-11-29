import { artworkById } from "@museum/collection";
import { museum } from "@museum/venue";

export const GUIDE_NAME = "Ami";
export const USHER_NAME = "Milo";

export function deviceName(id: string): string {
  const device = museum.devices.find((d) => d.id === id);
  if (!device) return id;
  if (device.kind === "robot") return device.role === "usher" ? USHER_NAME : GUIDE_NAME;
  if (device.kind === "room") return "Room sensors";
  const exhibit = museum.exhibits.find((e) => e.id === device.exhibitId);
  const title = exhibit ? artworkById(exhibit.artworkId)?.title : undefined;
  return title?.split(" — ")[0] ?? id;
}
