import type { HistoryPoint } from "@museum/api-contract";
import { useEffect, useState } from "react";
import { api, openLiveFeed } from "./api.ts";
import { initialLiveState, type LiveState, reduceLive } from "./live.ts";

export function useLive(): LiveState {
  const [state, setState] = useState<LiveState>(initialLiveState);

  useEffect(
    () =>
      openLiveFeed({
        onMessage: (message) => setState((current) => reduceLive(current, message)),
        onConnectionChange: (connected) => setState((current) => ({ ...current, connected })),
      }),
    [],
  );

  return state;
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
