# Conservation risk model

Predicts, from the last 30 minutes of one gallery's sensors, whether temperature, humidity or light will leave the safe range for paintings within the next 120 minutes.

Trained on synthetic sensor histories from the simulator's climate model: 240 days for training, 60 for early stopping and the alarm threshold, and 60 unseen days for every number below. Each day has its own weather; galleries suffer air-conditioning failures and slow degradation, dehumidifier failures, tour groups, sun patches creeping across a window and sudden direct sunlight, with sensor noise. The data is synthetic, so these numbers show how the model behaves on this simulator, not in a real museum.

## Compared with the alternatives

| | Fixed alarm | Trend extrapolation | Model |
| --- | --- | --- | --- |
| Episodes warned at least 10 min ahead | 0% | 47.3% | 56.0% |
| Median warning when warned | 0 min | 19 min | 87 min |
| False alarms per gallery per day | 0 | 4.76 | 0.86 |
| Precision, minute by minute | - | 3.1% | 21.2% |
| Recall, minute by minute | - | 27.6% | 41.5% |

- **Fixed alarm**: the existing rule, which fires when a reading is already outside the range.
- **Trend extrapolation**: extends the last 30 minutes' straight-line trend 120 minutes ahead.
- **Model**: gradient-boosted trees (LightGBM, 133 trees), alarm threshold 0.06 chosen on the validation days as the one that warns of the most episodes with at most 1 false alarm per gallery per day. PR-AUC 0.243.

An episode starts when a reading leaves the range after at least 30 calm minutes; 91 episodes occur over 300 gallery-days of test data. A false alarm is an alarm not followed by an episode within 120 minutes.

## By cause

| Cause at the start of the episode | Episodes | Model warned | Trend warned | Model median lead |
| --- | --- | --- | --- | --- |
| hvac-degraded | 28 | 32.1% | 57.1% | 8 min |
| hvac-failure | 22 | 40.9% | 50.0% | 8 min |
| sun-patch | 22 | 90.9% | 22.7% | 120 min |
| dehumidifier-failure | 11 | 72.7% | 72.7% | 16 min |
| direct-sunlight | 5 | 40.0% | 0.0% | 0 min |
| hvac-degraded+hvac-failure | 1 | 100.0% | 100.0% | 40 min |
| hvac-degraded+tour-group | 1 | 100.0% | 100.0% | 87 min |
| sun-patch+tour-group | 1 | 100.0% | 100.0% | 120 min |

Failures that start abruptly (a full air-conditioning failure, direct sunlight) push a reading out of range within minutes, so no method gets much warning; the fixed alarm remains the backstop there. Slow changes, like a sun patch creeping across a window, are where the model earns its keep.

## Choosing the threshold

Lowering the threshold catches more episodes early at the cost of more false alarms. The trend baseline sits at one point: 47.3% warned with 4.76 false alarms per gallery per day.

| Model threshold | Episodes warned at least 10 min ahead | Median warning | False alarms per gallery per day |
| --- | --- | --- | --- |
| 0.02 | 71.4% | 120 min | 7.87 |
| 0.05 | 57.1% | 92 min | 1.06 |
| **0.06** (chosen) | 56.0% | 87 min | 0.86 |
| 0.10 | 52.7% | 78 min | 0.82 |
| 0.20 | 44.0% | 28 min | 0.60 |
| 0.50 | 29.7% | 17 min | 0.09 |

## Running it live

The API averages each artwork sensor's readings into one-minute steps, scores the last 30 minutes once a minute with the exported ONNX model, and raises a conservation-risk alert while the readings are still in range: informational below 30%, a warning above. Once a reading leaves the range the fixed alarm takes over. The features are computed by one TypeScript module for both the training data and the live API, and a parity test checks that the ONNX model in Node scores sample rows exactly as LightGBM did in Python.

The training world has sun patches that creep across a window; the live simulator only has sudden sunlight. The model therefore reports a modest midday risk in the windowed galleries even on days when the live simulator will not produce that slow event.

## Most useful inputs

| Feature | Share of gain |
| --- | --- |
| tightest_headroom | 66.5% |
| projected_headroom | 5.1% |
| visitors_mean | 2.8% |
| lux_slope | 2.3% |
| lux | 2.1% |
| minutes_to_crossing | 1.8% |
| humidity_d5 | 1.5% |
| lux_projected | 1.5% |
