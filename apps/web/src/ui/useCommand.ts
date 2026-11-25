import type { CommandRequest } from "@museum/api-contract";
import { useCallback, useState } from "react";
import { ApiError, api } from "../data/api.ts";

export interface CommandSender {
  readonly send: (request: CommandRequest) => void;
  readonly busy: boolean;
  readonly error: string | null;
}

export function useCommand(deviceId: string): CommandSender {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = useCallback(
    (request: CommandRequest) => {
      setBusy(true);
      setError(null);
      api
        .command(deviceId, request)
        .catch((failure: unknown) => {
          const message =
            failure instanceof ApiError ? (failure.detail ?? failure.message) : String(failure);
          setError(message);
        })
        .finally(() => setBusy(false));
    },
    [deviceId],
  );

  return { send, busy, error };
}
