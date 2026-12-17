"""Replay a display-only correction against the public, already graded answers."""

import json
import sys
from pathlib import Path


def display(record):
    text = record["answer"].strip()
    if record["status"] == "insufficient" and record["source"] == "none" and text.lower() in ("", "none"):
        return "В предоставленных стандартах недостаточно сведений, чтобы ответить на вопрос."
    return text


def main(path):
    data = json.loads(path.read_text())
    for version in ("A", "B"):
        original, revised, changed, gained = 0, 0, [], []
        for case in data["questions"]:
            record = case["versions"][version]
            passed = record["joint_pass"]
            original += passed
            if display(record) != record["answer"].strip():
                changed.append(case["id"])
                # The renderer above never sees this label. Use it only to grade the output.
                passed = record["valid"] and case["expected"] == "insufficient"
                if passed and not record["joint_pass"]:
                    gained.append(case["id"])
            revised += passed
        if original != data["summary"][version]["joint_total"]:
            raise ValueError("The published case labels disagree with the original summary")
        print(json.dumps({"version": version, "questions": len(data["questions"]),
                          "original_passes": original, "rendered_passes": revised,
                          "text_changed": changed, "gained": gained, "model_calls": 0}))


if __name__ == "__main__":
    main(Path(sys.argv[1]))
