"""Compare two reviewed document-QA runs by case, without calling a model."""

import argparse
import json
import sys
from pathlib import Path

from grade import frozen_run, load


def index_cases(rows, context):
    indexed = {}
    for row in rows:
        case_id = row["id"]
        if not case_id or case_id in indexed:
            raise ValueError(f"{context} contains an empty or duplicate case ID")
        indexed[case_id] = row
    if not indexed:
        raise ValueError(f"{context} contains no cases")
    return indexed


def case_result(question, packet_hash, expected, rubric, evidence, grade):
    if expected not in ("answer", "insufficient") or not packet_hash or not rubric:
        raise ValueError("Missing or invalid case definition")
    if any(type(grade[key]) is not bool for key in ("valid", "semantic", "joint_pass")):
        raise ValueError("Missing Boolean grade")
    positive = expected == "answer"
    supported = grade["cited_support"]
    if supported is not None and type(supported) is not bool:
        raise ValueError("Invalid citation grade")
    source_ok = (supported is True and grade["source"] in evidence) if positive else grade["source"] == "none"
    passed = grade["valid"] and grade["semantic"] and grade["status"] == expected and source_ok
    if passed != grade["joint_pass"]:
        raise ValueError("Saved strict verdict disagrees with its component grades")
    definition = {"question": question, "packet_hash": packet_hash, "expected": expected,
                  "rubric": rubric, "evidence": sorted(evidence)}
    scores = {"pass": passed, "valid": grade["valid"], "status": grade["status"],
              "text_correct": grade["semantic"], "cited_support": supported}
    return definition, scores


def read_run(path, arm):
    if path.is_dir():
        # A normal generate -> blind review -> grade run. Verify its frozen
        # inputs and bind the selected grades to the original final answers.
        _, cases, pairs = frozen_run(path)
        lock = load(path, "lock.json")
        comparison = load(path, "comparison.json")
        judgments = load(path, "adjudication.json")
        blind_key = load(path, "blind-key.json")
        grades = index_cases((g for g in comparison["cases"] if g["version"] == arm), "Selected grades")
        cases = index_cases(cases, "Frozen fixture")
        if grades.keys() != cases.keys():
            raise ValueError("Graded cases differ from the frozen fixture")
        results = {}
        for case_id, case in cases.items():
            grade = grades[case_id]
            row = pairs[case_id, arm]
            response = row["response"] or {}
            if any(response.get(key) != grade[key] for key in ("answer", "source", "status")):
                raise ValueError(f"{case_id} changed since grading")
            label = judgments["answers"][blind_key[case_id][arm]]
            if (grade["semantic"], grade["cited_support"], grade["evidence_ids"]) != (
                    label["meaning"], label["support"], judgments["evidence"][case_id]):
                raise ValueError(f"{case_id} has updated judgments. Recalculate the grades first.")
            expected = "answer" if case["document"] is not None else "insufficient"
            results[case_id] = case_result(case["ru"], row["user_sha256"], expected, case["rubric"],
                                           grade["evidence_ids"], grade)
        fixture = lock["corpus_tree"], lock["frozen"]["cases.json"], lock["harness"]["grade.py"]
        conventions = judgments.get("conventions", judgments.get("interpretations"))
        return fixture, conventions, comparison["runtime"]["model"], results

    data = json.loads(path.read_text())
    code = data["frozen_code"] if "frozen_code" in data else data["qwen_reference_harness_hashes"]
    fixture = data["standards_tree"], data["frozen_files"]["cases.json"], code["grade.py"]
    questions = index_cases(data["questions"], "Public results")
    scheduled = [case_id for case_id, version in data["request_order"] if version == arm]
    if len(scheduled) != len(questions) or set(scheduled) != questions.keys():
        raise ValueError("Archived cases differ from the scheduled arm")
    results = {case_id: case_result(q["question"], q["user_message_sha256"], q["expected"], q["rubric"],
                                    q["supporting_passage_ids"], q["versions"][arm])
               for case_id, q in questions.items()}
    return fixture, data.get("conventions"), data["model"]["model"], results


def compare(baseline, candidate, baseline_arm, candidate_arm):
    old_fixture, old_conventions, old_model, old = read_run(baseline, baseline_arm)
    new_fixture, new_conventions, new_model, new = read_run(candidate, candidate_arm)
    if old_fixture != new_fixture or old.keys() != new.keys():
        raise ValueError("Corpus, case set or frozen grader differs between runs")
    if old_conventions is not None and new_conventions is not None and old_conventions != new_conventions:
        raise ValueError("Recorded grading conventions differ between runs")
    cases, gained, lost = [], [], []
    for case_id in old:
        definition, before = old[case_id]
        candidate_definition, after = new[case_id]
        if definition != candidate_definition:
            raise ValueError(f"{case_id} has different question text, evidence, packet hash or rubric")
        if before["pass"] and not after["pass"]:
            lost.append(case_id)
        if after["pass"] and not before["pass"]:
            gained.append(case_id)
        cases.append({"id": case_id, "expected": definition["expected"], "baseline": before, "candidate": after})

    def summary(side, model, arm):
        return {"model": model, "arm": arm, "cases": len(cases), "strict_passes": sum(c[side]["pass"] for c in cases),
                "supported_answers": sum(c[side]["pass"] for c in cases if c["expected"] == "answer"),
                "readable_abstentions": sum(c[side]["pass"] for c in cases if c["expected"] == "insufficient")}

    return {"baseline": summary("baseline", old_model, baseline_arm),
            "candidate": summary("candidate", new_model, candidate_arm),
            "gained": gained, "lost": lost, "cases": cases}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("baseline", type=Path, help="graded run directory or portable results JSON")
    parser.add_argument("candidate", type=Path, help="graded run directory or portable results JSON")
    parser.add_argument("--baseline-arm", default="A", choices=["A", "B"])
    parser.add_argument("--candidate-arm", default="A", choices=["A", "B"])
    args = parser.parse_args()
    try:
        result = compare(args.baseline, args.candidate, args.baseline_arm, args.candidate_arm)
    except (OSError, KeyError, TypeError, ValueError) as error:
        sys.exit(f"Cannot compare saved results: {error}")
    print(json.dumps(result, indent=2))
