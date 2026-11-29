import json
from pathlib import Path

import lightgbm as lgb
import numpy as np
import onnxruntime as ort
import pandas as pd
from onnxmltools import convert_lightgbm
from onnxmltools.convert.common.data_types import FloatTensorType
from sklearn.metrics import average_precision_score, precision_score, recall_score

from conservation.episodes import HORIZON, episode_starts, false_alarms, lead_time

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "ml" / "data" / "conservation.csv"
MODEL_DIR = ROOT / "packages" / "conservation" / "model"
REPORT_DIR = ROOT / "ml" / "conservation"
META_COLUMNS = [
    "split",
    "room",
    "day",
    "minute",
    "in_band",
    "label",
    "trend_alarm",
    "minutes_to_excursion",
    "incident",
]
USEFUL_WARNING = 10
FALSE_ALARM_BUDGET = 1.0
STOPPING_STRIDE = 5
TRADE_OFF_THRESHOLDS = [0.02, 0.05, 0.1, 0.2, 0.5]
SEED = 7


def load() -> tuple[pd.DataFrame, list[str]]:
    frame = pd.read_csv(DATA)
    features = [c for c in frame.columns if c not in META_COLUMNS]
    return frame, features


def fit(train: pd.DataFrame, validation: pd.DataFrame, features: list[str]) -> lgb.LGBMClassifier:
    model = lgb.LGBMClassifier(
        n_estimators=2000,
        learning_rate=0.05,
        num_leaves=15,
        min_child_samples=200,
        reg_lambda=1.0,
        subsample=0.8,
        subsample_freq=1,
        colsample_bytree=0.8,
        random_state=SEED,
        verbose=-1,
    )
    model.fit(
        train[features],
        train["label"],
        eval_X=validation[features],
        eval_y=validation["label"],
        eval_metric="average_precision",
        callbacks=[lgb.early_stopping(100, verbose=False)],
    )
    return model


def choose_threshold(validation: pd.DataFrame, scores: np.ndarray) -> float:
    in_band = validation["in_band"].to_numpy(bool)
    best = (-1.0, 0.0)
    for t in np.linspace(0.02, 0.9, 45):
        result = episode_report(validation, (scores >= t) & in_band)["model"]
        if result["false_alarms_per_room_day"] <= FALSE_ALARM_BUDGET:
            best = max(best, (result["warned"], float(t)))
    return best[1]


def episode_report(test: pd.DataFrame, model_alarm: np.ndarray) -> dict:
    rows = []
    false_model = false_trend = 0
    room_days = 0
    for _, group in test.groupby("room", sort=False):
        order = group.sort_values(["day", "minute"]).index
        in_band = test.loc[order, "in_band"].to_numpy(bool)
        causes = test.loc[order, "incident"].to_numpy()
        alarms = {
            "model": model_alarm[test.index.get_indexer(order)],
            "trend": test.loc[order, "trend_alarm"].to_numpy(bool),
        }
        room_days += test.loc[order, "day"].nunique()
        false_model += false_alarms(alarms["model"], in_band)
        false_trend += false_alarms(alarms["trend"], in_band)
        for episode in episode_starts(in_band, causes):
            rows.append(
                {
                    "cause": episode.cause,
                    "model": lead_time(alarms["model"], in_band, episode.start),
                    "trend": lead_time(alarms["trend"], in_band, episode.start),
                }
            )
    episodes = pd.DataFrame(rows)

    def summary(column: str) -> dict:
        warned = episodes[column] >= USEFUL_WARNING
        return {
            "warned": float(warned.mean()),
            "median_lead": float(episodes.loc[warned, column].median()) if warned.any() else 0.0,
        }

    by_cause = (
        episodes.assign(
            model_warned=episodes["model"] >= USEFUL_WARNING,
            trend_warned=episodes["trend"] >= USEFUL_WARNING,
        )
        .groupby("cause")
        .agg(
            episodes=("cause", "size"),
            model_warned=("model_warned", "mean"),
            trend_warned=("trend_warned", "mean"),
            model_lead=("model", "median"),
        )
        .sort_values("episodes", ascending=False)
    )
    return {
        "episodes": int(len(episodes)),
        "room_days": int(room_days),
        "model": {**summary("model"), "false_alarms_per_room_day": false_model / room_days},
        "trend": {**summary("trend"), "false_alarms_per_room_day": false_trend / room_days},
        "by_cause": by_cause.reset_index().to_dict(orient="records"),
    }


def export(model: lgb.LGBMClassifier, features: list[str], sample: pd.DataFrame) -> list[dict]:
    onnx_model = convert_lightgbm(
        model,
        initial_types=[("features", FloatTensorType([None, len(features)]))],
        zipmap=False,
        target_opset=15,
    )
    MODEL_DIR.mkdir(parents=True, exist_ok=True)
    path = MODEL_DIR / "conservation-risk.onnx"
    path.write_bytes(onnx_model.SerializeToString())

    options = ort.SessionOptions()
    options.log_severity_level = 3
    session = ort.InferenceSession(str(path), options)
    inputs = sample[features].to_numpy(np.float32)
    onnx_scores = session.run(None, {"features": inputs})[1][:, 1]
    native = model.predict_proba(sample[features].astype(np.float32))[:, 1]
    gap = float(np.max(np.abs(onnx_scores - native)))
    if gap > 1e-4:
        raise RuntimeError(f"ONNX output differs from LightGBM by {gap}")
    return [
        {"features": [float(v) for v in row], "probability": float(p)}
        for row, p in zip(inputs, onnx_scores, strict=True)
    ]


def pct(value: float) -> str:
    return f"{value * 100:.1f}%"


def report(metrics: dict, importance: list[tuple[str, float]]) -> str:
    rows = metrics["rows"]
    ep = metrics["episodes"]
    trade_off = "\n".join(
        f"| {'**' if t['chosen'] else ''}{t['threshold']:.2f}{'** (chosen)' if t['chosen'] else ''} | {pct(t['warned'])} | {t['median_lead']:.0f} min | {t['false_alarms_per_room_day']:.2f} |"
        for t in metrics["trade_off"]
    )
    causes = "\n".join(
        f"| {c['cause']} | {c['episodes']} | {pct(c['model_warned'])} | {pct(c['trend_warned'])} | {c['model_lead']:.0f} min |"
        for c in ep["by_cause"]
    )
    top = "\n".join(f"| {name} | {share * 100:.1f}% |" for name, share in importance[:8])
    return f"""# Conservation risk model

Predicts, from the last 30 minutes of one gallery's sensors, whether temperature, humidity or light will leave the safe range for paintings within the next {HORIZON} minutes.

Trained on synthetic sensor histories from the simulator's climate model: {metrics['days']['train']} days for training, {metrics['days']['validation']} for early stopping and the alarm threshold, and {metrics['days']['test']} unseen days for every number below. Each day has its own weather; galleries suffer air-conditioning failures and slow degradation, dehumidifier failures, tour groups, sun patches creeping across a window and sudden direct sunlight, with sensor noise. The data is synthetic, so these numbers show how the model behaves on this simulator, not in a real museum.

## Compared with the alternatives

| | Fixed alarm | Trend extrapolation | Model |
| --- | --- | --- | --- |
| Episodes warned at least {USEFUL_WARNING} min ahead | 0% | {pct(ep['trend']['warned'])} | {pct(ep['model']['warned'])} |
| Median warning when warned | 0 min | {ep['trend']['median_lead']:.0f} min | {ep['model']['median_lead']:.0f} min |
| False alarms per gallery per day | 0 | {ep['trend']['false_alarms_per_room_day']:.2f} | {ep['model']['false_alarms_per_room_day']:.2f} |
| Precision, minute by minute | - | {pct(rows['trend_precision'])} | {pct(rows['precision'])} |
| Recall, minute by minute | - | {pct(rows['trend_recall'])} | {pct(rows['recall'])} |

- **Fixed alarm**: the existing rule, which fires when a reading is already outside the range.
- **Trend extrapolation**: extends the last 30 minutes' straight-line trend {HORIZON} minutes ahead.
- **Model**: gradient-boosted trees (LightGBM, {metrics['trees']} trees), alarm threshold {metrics['threshold']:.2f} chosen on the validation days as the one that warns of the most episodes with at most {FALSE_ALARM_BUDGET:g} false alarm per gallery per day. PR-AUC {rows['average_precision']:.3f}.

An episode starts when a reading leaves the range after at least 30 calm minutes; {ep['episodes']} episodes occur over {ep['room_days']} gallery-days of test data. A false alarm is an alarm not followed by an episode within {HORIZON} minutes.

## By cause

| Cause at the start of the episode | Episodes | Model warned | Trend warned | Model median lead |
| --- | --- | --- | --- | --- |
{causes}

Failures that start abruptly (a full air-conditioning failure, direct sunlight) push a reading out of range within minutes, so no method gets much warning; the fixed alarm remains the backstop there. Slow changes, like a sun patch creeping across a window, are where the model earns its keep.

## Choosing the threshold

Lowering the threshold catches more episodes early at the cost of more false alarms. The trend baseline sits at one point: {pct(ep['trend']['warned'])} warned with {ep['trend']['false_alarms_per_room_day']:.2f} false alarms per gallery per day.

| Model threshold | Episodes warned at least {USEFUL_WARNING} min ahead | Median warning | False alarms per gallery per day |
| --- | --- | --- | --- |
{trade_off}

## Running it live

The API averages each artwork sensor's readings into one-minute steps, scores the last 30 minutes once a minute with the exported ONNX model, and raises a conservation-risk alert while the readings are still in range: informational below 30%, a warning above. Once a reading leaves the range the fixed alarm takes over. The features are computed by one TypeScript module for both the training data and the live API, and a parity test checks that the ONNX model in Node scores sample rows exactly as LightGBM did in Python.

The training world has sun patches that creep across a window; the live simulator only has sudden sunlight. The model therefore reports a modest midday risk in the windowed galleries even on days when the live simulator will not produce that slow event.

## Most useful inputs

| Feature | Share of gain |
| --- | --- |
{top}
"""


def main() -> None:
    frame, features = load()
    train = frame[(frame["split"] == "train") & (frame["in_band"] == 1)]
    validation = frame[frame["split"] == "validation"].reset_index(drop=True)
    stopping = validation[
        (validation["in_band"] == 1) & (validation["minute"] % STOPPING_STRIDE == 0)
    ]
    test = frame[frame["split"] == "test"].reset_index(drop=True)

    model = fit(train, stopping, features)
    threshold = choose_threshold(
        validation, model.predict_proba(validation[features].astype(np.float32))[:, 1]
    )

    scores = model.predict_proba(test[features].astype(np.float32))[:, 1]
    in_band = test["in_band"].to_numpy(bool)
    labels = test["label"].to_numpy()[in_band]
    alarm = (scores >= threshold) & in_band
    trend = test["trend_alarm"].to_numpy(bool)[in_band]
    rows = {
        "average_precision": float(average_precision_score(labels, scores[in_band])),
        "precision": float(precision_score(labels, alarm[in_band])),
        "recall": float(recall_score(labels, alarm[in_band])),
        "trend_precision": float(precision_score(labels, trend)),
        "trend_recall": float(recall_score(labels, trend)),
    }
    gains = model.booster_.feature_importance(importance_type="gain")
    importance = sorted(
        zip(features, (gains / gains.sum()).tolist(), strict=True), key=lambda x: -x[1]
    )

    metrics = {
        "days": {s: int(frame.loc[frame["split"] == s, "day"].nunique()) for s in ["train", "validation", "test"]},
        "trees": int(model.booster_.num_trees()),
        "threshold": threshold,
        "rows": rows,
        "episodes": episode_report(test, alarm),
    }
    metrics["trade_off"] = [
        {
            "threshold": float(t),
            "chosen": bool(abs(t - threshold) < 1e-9),
            **episode_report(test, (scores >= t) & in_band)["model"],
        }
        for t in sorted({*TRADE_OFF_THRESHOLDS, threshold})
    ]

    rng = np.random.default_rng(SEED)
    positives = test.index[in_band & (test["label"] == 1)]
    negatives = test.index[in_band & (test["label"] == 0)]
    picks = np.concatenate([rng.choice(positives, 10, replace=False), rng.choice(negatives, 10, replace=False)])
    parity = export(model, features, test.loc[picks])

    (MODEL_DIR / "model.json").write_text(
        json.dumps(
            {
                "features": features,
                "threshold": threshold,
                "horizonMinutes": HORIZON,
                "trees": metrics["trees"],
            },
            indent=2,
        )
        + "\n"
    )
    (MODEL_DIR / "parity.json").write_text(json.dumps(parity) + "\n")
    (REPORT_DIR / "results.json").write_text(json.dumps(metrics, indent=2) + "\n")
    (REPORT_DIR / "results.md").write_text(report(metrics, importance))
    print(report(metrics, importance))


if __name__ == "__main__":
    main()
