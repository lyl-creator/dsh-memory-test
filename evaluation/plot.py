"""Plot the evaluation runner's JSON summary with Matplotlib."""

import argparse
import json
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
from matplotlib import pyplot as plt
from matplotlib.ticker import PercentFormatter, StrMethodFormatter


def draw(summary, output):
    mock = "Mock model / estimated tokens" if summary["mode"] == "mock" else "Provider-reported tokens"
    groups = summary["groups"]
    single_turn = summary.get("protocol") == "longmemeval-single-turn"
    figure, (quality, retention) = plt.subplots(1, 2, figsize=(12, 4.8), layout="constrained")
    figure.suptitle(f"DeepSeek Harness memory evaluation · {mock}", fontweight="bold")
    palette = {group["id"]: f"C{index % 10}" for index, group in enumerate(groups)}

    complete = [
        group for group in groups
        if group["runs"] == group["valid"] and group["runs"] > 0
        and group.get("conversationsCompleted", group["valid"]) == group["completeUsage"]
        and group.get("accuracy") is not None and group.get("averageTokens") is not None
    ]
    # Coincident variants share one annotation so each group remains legible.
    points = {}
    for group in complete:
        points.setdefault((group["averageTokens"], group["accuracy"]), []).append(group["id"])
    for (tokens, accuracy), ids in points.items():
        quality.scatter(tokens, accuracy, s=46, color=palette[ids[0]])
        quality.annotate(", ".join(ids), (tokens, accuracy), xytext=(5, 6), textcoords="offset points", fontsize=8)
    if not points:
        quality.text(0.5, 0.5, "No variant has complete usage", ha="center", transform=quality.transAxes)
    quality.set(
        title="Accuracy vs. token usage",
        xlabel="Mean tokens per question" if single_turn else "Mean full-case tokens",
        ylabel="Exact match" if single_turn else "Accuracy",
    )
    quality.xaxis.set_major_formatter(StrMethodFormatter("{x:,.0f}"))
    quality.margins(x=0.18)

    if single_turn:
        available = [group for group in groups if group["candidateRecall"] is not None]
        if available:
            retention.bar(
                [group["id"] for group in available],
                [group["candidateRecall"] for group in available],
                color=[palette[group["id"]] for group in available],
            )
        else:
            retention.text(0.5, 0.5, "No group reports retrieval candidates", ha="center", transform=retention.transAxes)
        retention.set(title="Evidence recall", ylabel="Recall@K")
    else:
        controlled = bool(summary.get("extraTurns"))
        curves = {}
        series = summary.get("decay") or summary.get("delayed")
        xlabel = "Turns since oldest annotated evidence"
        if series and not controlled:
            xlabel = "Turns since latest annotated evidence" if summary.get("decay") else "Added waiting turns"
            for index, score in enumerate(series[0]["scores"]):
                curve = tuple((p["distance"], p["scores"][index]["accuracy"]) for p in series)
                if any(value is not None for _, value in curve):
                    curves.setdefault(curve, []).append(score["id"])
        elif controlled or "decay" not in summary:
            for group in groups:
                samples = group["controlledRetention"] if controlled else group["retention"]
                if samples:
                    curve = tuple((sample["distance"], sample["accuracy"]) for sample in samples)
                    curves.setdefault(curve, []).append(group["id"])
        for curve, ids in curves.items():
            distance, accuracy = zip(*curve)
            retention.plot(distance, accuracy, marker="o", label=", ".join(ids), color=palette[ids[0]])
        if retention.lines:
            retention.legend(fontsize=8)
        else:
            retention.text(0.5, 0.5, "No valid labelled evidence", ha="center", transform=retention.transAxes)
        retention.set(
            title="Accuracy by evidence distance",
            xlabel="Added distractor turns" if controlled else xlabel,
            ylabel="Accuracy",
        )
    for axis in (quality, retention):
        axis.set_ylim(-0.05, 1.10)
        axis.yaxis.set_major_formatter(PercentFormatter(xmax=1))
        axis.grid(axis="y", alpha=0.25)
        axis.spines[["top", "right"]].set_visible(False)
    figure.savefig(output, dpi=160, facecolor="white")
    plt.close(figure)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("summary", type=Path)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    summary = json.loads(args.summary.read_text(encoding="utf-8"))
    output = args.output or args.summary.with_name("charts.png")
    draw(summary, output)
    print(output)


if __name__ == "__main__":
    main()
