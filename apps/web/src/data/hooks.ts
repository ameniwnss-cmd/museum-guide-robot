import type { HistoryPoint, WorldSnapshot } from "@museum/api-contract";
import { useCallback, useEffect, useState } from "react";
import { api, openLiveFeed, openWorldFeed } from "./api.ts";
import { initialLiveState, type LiveState, reduceLive } from "./live.ts";

export function useStaff() {
  const [staff, setStaff] = useState(false);

  useEffect(() => {
    api
      .session()
      .then((session) => setStaff(session.staff))
      .catch(() => {});
  }, []);

  const signIn = useCallback(async (user: string, password: string) => {
    setStaff((await api.signIn(user, password)).staff);
  }, []);
  const signOut = useCallback(async () => {
    setStaff((await api.signOut()).staff);
  }, []);

  return { staff, signIn, signOut };
}

export function useLive(staff: boolean): LiveState {
  const [state, setState] = useState<LiveState>(initialLiveState);

  useEffect(() => {
    let current = true;
    if (!staff) setState((before) => ({ ...before, alerts: new Map(), commands: new Map() }));
    const close = openLiveFeed({
      onMessage: (message) => {
        if (current) setState((before) => reduceLive(before, message));
      },
      onConnectionChange: (connected) => {
        if (current) setState((before) => ({ ...before, connected }));
      },
    });
    return () => {
      current = false;
      close();
    };
  }, [staff]);

  return state;
}

export interface WorldFeed {
  readonly snapshot: WorldSnapshot | null;
  readonly receivedAt: number;
  readonly connected: boolean;
}

export function useWorld(): WorldFeed {
  const [feed, setFeed] = useState<WorldFeed>({ snapshot: null, receivedAt: 0, connected: false });

  useEffect(
    () =>
      openWorldFeed({
        onMessage: (snapshot) =>
          setFeed((current) => ({ ...current, snapshot, receivedAt: performance.now() })),
        onConnectionChange: (connected) => setFeed((current) => ({ ...current, connected })),
      }),
    [],
  );

  return feed;
}

export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

export function useHistory(deviceId: string, minutes: number, refreshMs: number): HistoryPoint[] {
  const [points, setPoints] = useState<HistoryPoint[]>([]);

  useEffect(() => {
    let cancelled = false;
    const load = () =>
      api
        .history(deviceId, minutes)
        .then((result) => {
          if (!cancelled) setPoints(result);
        })
        .catch(() => {});
    load();
    const timer = setInterval(load, refreshMs);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [deviceId, minutes, refreshMs]);

  return points;
}
