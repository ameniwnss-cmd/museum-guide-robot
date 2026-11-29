import numpy as np

from conservation.episodes import (
    CALM_BEFORE,
    HORIZON,
    alarm_onsets,
    episode_starts,
    false_alarms,
    lead_time,
)


def series(length: int, out: list[int]) -> np.ndarray:
    in_band = np.ones(length, dtype=bool)
    in_band[out] = False
    return in_band


def test_flickering_readings_count_as_one_episode():
    in_band = series(200, [100, 102, 105, 120])
    causes = np.array(["hvac"] * 200)
    starts = episode_starts(in_band, causes)
    assert [e.start for e in starts] == [100]
    assert starts[0].cause == "hvac"


def test_a_new_episode_needs_a_calm_spell_first():
    gap = CALM_BEFORE + 1
    in_band = series(300, [100, 100 + gap + 1])
    assert [e.start for e in episode_starts(in_band, np.array(["x"] * 300))] == [100, 100 + gap + 1]


def test_lead_time_follows_the_alarm_still_ringing_at_the_start():
    in_band = series(400, [300])
    alarm = np.zeros(400, dtype=bool)
    alarm[250:300] = True
    alarm[[262, 263, 264]] = False
    assert lead_time(alarm, in_band, 300) == 50


def test_an_earlier_alarm_that_went_quiet_gets_no_credit():
    in_band = series(400, [300])
    alarm = np.zeros(400, dtype=bool)
    alarm[[150, 250, 290]] = True
    assert lead_time(alarm, in_band, 300) == 0


def test_lead_time_is_capped_at_the_horizon():
    in_band = series(400, [300])
    alarm = np.zeros(400, dtype=bool)
    alarm[:300] = True
    assert lead_time(alarm, in_band, 300) == HORIZON


def test_no_alarm_means_no_warning():
    in_band = series(400, [300])
    assert lead_time(np.zeros(400, dtype=bool), in_band, 300) == 0


def test_alarm_onsets_merge_nearby_alarms():
    in_band = np.ones(200, dtype=bool)
    alarm = np.zeros(200, dtype=bool)
    alarm[[10, 11, 20, 120]] = True
    assert alarm_onsets(alarm, in_band) == [10, 120]


def test_false_alarm_is_one_not_followed_by_an_excursion():
    in_band = series(600, [150])
    alarm = np.zeros(600, dtype=bool)
    alarm[[100, 400]] = True
    assert false_alarms(alarm, in_band) == 1
    assert HORIZON == 120
