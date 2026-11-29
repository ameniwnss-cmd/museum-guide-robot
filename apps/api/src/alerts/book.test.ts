import type { Alert } from "@museum/api-contract";
import { describe, expect, it } from "vitest";
import { MemoryStore } from "../testing/memoryStore.ts";
import { AlertBook } from "./book.ts";
import { keyFor } from "./rules.ts";

const staffCall = {
  key: keyFor("staff-call", "guide-1"),
  kind: "staff-call" as const,
  severity: "critical" as const,
  deviceId: "guide-1",
  roomId: "gallery",
  message: "guide-1 asks for staff: visitor fainted",
};

describe("AlertBook staff calls", () => {
  it("raises one open alert per robot until staff respond", async () => {
    const changes: Alert[] = [];
    const book = new AlertBook(new MemoryStore(), (alert) => changes.push(alert));
    const first = await book.raise(staffCall, 1_000);
    const again = await book.raise({ ...staffCall, message: "again" }, 2_000);
    expect(again.id).toBe(first.id);
    expect(book.openAlerts()).toHaveLength(1);
    expect(changes).toHaveLength(1);
  });

  it("retires open alerts of devices that are no longer installed", async () => {
    const store = new MemoryStore();
    const removed = await store.insertAlert(
      { ...staffCall, key: "old", deviceId: "art-243" },
      1,
      null,
    );
    const kept = await store.insertAlert(staffCall, 1, null);
    const book = new AlertBook(store, () => {});
    await book.load(new Set(["guide-1"]), 9_000);
    expect(book.openAlerts().map((a) => a.id)).toEqual([kept.id]);
    expect((await store.openAlerts()).map((a) => a.id)).not.toContain(removed.id);
  });

  it("closes a staff call once it is acknowledged", async () => {
    const book = new AlertBook(new MemoryStore(), () => {});
    const alert = await book.raise(staffCall, 1_000);
    const handled = await book.acknowledge(alert.id, 5_000);
    expect(handled?.resolvedMs).toBe(5_000);
    expect(book.openAlerts()).toEqual([]);
  });
});
