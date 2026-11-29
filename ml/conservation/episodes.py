from dataclasses import dataclass

import numpy as np

HORIZON = 120
CALM_BEFORE = 30
ALARM_GAP = 5


@dataclass(frozen=True)
class Episode:
    start: int
    cause: str


def episode_starts(in_band: np.ndarray, causes: np.ndarray) -> list[Episode]:
    episodes: list[Episode] = []
    last_out = -(10**9)
    for t, ok in enumerate(in_band):
        if ok:
            continue
        if t - last_out > CALM_BEFORE and t >= CALM_BEFORE:
            episodes.append(Episode(start=t, cause=str(causes[t])))
        last_out = t
    return episodes


def lead_time(alarm: np.ndarray, in_band: np.ndarray, start: int) -> int:
    earliest = None
    quiet = 0
    for t in range(start - 1, max(-1, start - HORIZON - 1), -1):
        if alarm[t] and in_band[t]:
            earliest = t
            quiet = 0
        else:
            quiet += 1
            if quiet > ALARM_GAP:
                break
    return 0 if earliest is None else start - earliest


def alarm_onsets(alarm: np.ndarray, in_band: np.ndarray) -> list[int]:
    onsets: list[int] = []
    last_on = -(10**9)
    for t, on in enumerate(alarm & in_band):
        if not on:
            continue
        if t - last_on > CALM_BEFORE:
            onsets.append(t)
        last_on = t
    return onsets


def false_alarms(alarm: np.ndarray, in_band: np.ndarray) -> int:
    out = np.flatnonzero(~in_band)
    count = 0
    for onset in alarm_onsets(alarm, in_band):
        ahead = out[(out > onset) & (out <= onset + HORIZON)]
        if ahead.size == 0:
            count += 1
    return count
