"""Blind the outputs, then grade and compare the saved traces without model calls."""

import hashlib
import json
import random
import secrets
import statistics
import sys
from pathlib import Path


def load(directory, name):
    return json.loads((directory / name).read_text())


def save(directory, name, data):
    (directory / name).write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n")


def frozen_run(directory):
    lock = load(directory, "lock.json")
    for name, expected in lock["frozen"].items():
        if hashlib.sha256((directory / name).read_bytes()).hexdigest() != expected:
            raise ValueError(f"Freeze mismatch for {name}")
    if hashlib.sha256(Path(__file__).read_bytes()).hexdigest() != lock["harness"]["grade.py"]:
        raise ValueError("Grader differs from the frozen version")
    inputs = load(directory, "inputs.json")
    cases = load(directory, "cases.json")["cases"]
    rows = [json.loads(line) for line in (directory / "responses.jsonl").read_text().splitlines()]
    ids = {case["id"] for case in cases}
    pairs = {(r["id"], r["variant"]): r for r in rows}
    if len(rows) != len(pairs) or set(pairs) != {(q, v) for q in ids for v in ("A", "B")}:
        raise ValueError("Incomplete or duplicated pair")
    for q in ids:
        a, b = [pairs[(q, v)] for v in ("A", "B")]
        if a["user_sha256"] != b["user_sha256"] or any(
                r["inputs_sha256"] != lock["frozen"]["inputs.json"] for r in (a, b)):
            raise ValueError("Input mismatch")
    return inputs, cases, pairs


def blind(directory):
    inputs, cases, pairs = frozen_run(directory)
    if (directory / "blind-key.json").exists():
        raise ValueError("The blind packets have already been created")
    rng = random.SystemRandom()
    key, packets = {}, []
    for case in cases:
        q = case["id"]
        rows = [pairs[q, v] for v in ("A", "B")]
        rng.shuffle(rows)
        seen, answers = {}, []
        key[q] = {}
        for r in rows:
            value = {"response": r["response"], "finish": r["finish"]}
            identity = json.dumps(value, sort_keys=True)
            if identity not in seen:
                token = secrets.token_hex(4)
                seen[identity] = token
                answers.append(dict(value, token=token))
            key[q][r["variant"]] = seen[identity]
        item = next(i for i in inputs["inputs"] if i["id"] == q)
        packets.append({"case": case, "passages": item["passages"], "answers": answers})
    save(directory, "blind-key.json", key)
    save(directory, "blind-review.json", packets)
    print(f"{len(cases)} packets ready for arm-blind review")


def compare(directory):
    inputs, cases, pairs = frozen_run(directory)
    key = load(directory, "blind-key.json")
    judgements = load(directory, "adjudication.json")
    available = judgements["evidence"]
    labels = judgements["answers"]
    if set(available) != {case["id"] for case in cases} or set(labels) != {
            token for mapping in key.values() for token in mapping.values()}:
        raise ValueError("Missing or unexpected judgement")
    records = []
    for case in cases:
        q, positive = case["id"], case["document"] is not None
        ids = {r["id"] for r in next(i for i in inputs["inputs"] if i["id"] == q)["passages"]}
        if not set(available[q]) <= ids or (not positive and available[q]):
            raise ValueError("Invalid evidence availability")
        for v in ("A", "B"):
            r = pairs[q, v]
            resp = r["response"] or {}
            label = labels[key[q][v]]
            if type(label["meaning"]) is not bool or not (label["support"] is None or type(label["support"]) is bool):
                raise ValueError("Invalid adjudication")
            answer = resp.get("status") == "answer"
            abstain = resp.get("status") == "insufficient"
            citation = resp.get("source") in ids
            valid = (r["finish"] == "stop" and set(resp) == {"status", "answer", "source"} and
                     bool(str(resp.get("answer", "")).strip()) and
                     ((answer and citation) or (abstain and resp.get("source") == "none")))
            correct = valid and label["meaning"] and ((answer and positive) or (abstain and not positive))
            ok = correct and (label["support"] is True if positive else abstain)
            if positive and ok and resp["source"] not in available[q]:
                raise ValueError(f"Supported answer cites a passage missing from the evidence annotation for {q}")
            records.append({"id": q, "version": v, "answerable": positive, "evidence_ids": available[q],
                            "valid": valid, "status": resp.get("status"), "source": resp.get("source"),
                            "answer": resp.get("answer"), "semantic": label["meaning"], "cited_support": label["support"],
                            "correct": correct, "joint_pass": ok, "note": label["note"],
                            "elapsed_ms": r["elapsed_ms"], "input_tokens": r["usage"]["input"],
                            "output_tokens": r["usage"]["output"]})
    summary = {}
    for v in ("A", "B"):
        arm = [r for r in records if r["version"] == v]
        pos = [r for r in arm if r["answerable"]]
        neg = [r for r in arm if not r["answerable"]]
        summary[v] = {"questions": len(arm), "answerable": len(pos), "unanswerable": len(neg),
                      "positive_evidence_in_top5": sum(bool(r["evidence_ids"]) for r in pos),
                      "correct_positive_answers": sum(r["correct"] for r in pos),
                      "joint_positive": sum(r["joint_pass"] for r in pos),
                      "correct_abstentions": sum(r["joint_pass"] for r in neg),
                      "positive_abstentions": sum(r["status"] == "insufficient" for r in pos),
                      "substantive_on_unanswerable": sum(r["status"] == "answer" for r in neg),
                      "invalid": sum(not r["valid"] for r in arm), "joint_total": sum(r["joint_pass"] for r in arm),
                      "median_ms": statistics.median(r["elapsed_ms"] for r in arm),
                      "total_ms": sum(r["elapsed_ms"] for r in arm),
                      "input_tokens": sum(r["input_tokens"] for r in arm),
                      "output_tokens": sum(r["output_tokens"] for r in arm)}
    by_id = {c["id"]: [r["joint_pass"] for r in records if r["id"] == c["id"]] for c in cases}
    difference = {"gained": [q for q, x in by_id.items() if x == [False, True]],
                  "lost": [q for q, x in by_id.items() if x == [True, False]]}
    result = {"runtime": load(directory, "runtime.json"), "summary": summary, "difference": difference, "cases": records}
    save(directory, "comparison.json", result)
    print(json.dumps({"summary": summary, "difference": difference}, indent=2))


if __name__ == "__main__":
    {"blind": blind, "compare": compare}[sys.argv[1]](Path(sys.argv[2]))
