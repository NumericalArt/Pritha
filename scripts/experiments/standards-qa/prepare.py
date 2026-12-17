"""Freeze a paired QA run using the published standards and no live memory."""

import hashlib
import json
import random
import re
import sqlite3
import subprocess
import sys
import textwrap
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
BASE = (
    "You answer questions about Pritha's published standards using the supplied passages. "
    "Answer in Russian, in at most two short sentences. Use status answer and the ID of the "
    "passage supporting your answer. If the documents do not give enough information, say so "
    "with status insufficient and source none. Return only the specified JSON."
)
EVIDENCE_RULE = (
    " Before choosing a status, check whether a single passage directly establishes the "
    "specific rule the question asks about, including its scope and conditions. A related "
    "rule or a customary software default is insufficient. If the exact detail is absent, "
    "use insufficient. If present, answer all parts from that passage."
)
WINDOW = 820


def git(*args):
    return subprocess.check_output(["git", "-C", str(ROOT), *args])


def encode(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, indent=2) + "\n").encode()


def digest(blob):
    return hashlib.sha256(blob).hexdigest()


def passages(path, raw):
    lines = raw.decode().splitlines()
    assert lines[0] == "---" and "---" in lines[1:], path
    front_end = lines.index("---", 1)
    if any(re.match(r"^privacy:\s*(private|restricted)", s) for s in lines[1:front_end]):
        raise ValueError(f"Nonpublic standard {path}")
    heading, batch, size = "", [], 0
    for line_no, line in enumerate(lines[front_end + 1:], front_end + 2):
        found = re.match(r"^#{1,3}\s+(.+)", line)
        if found:
            if batch:
                yield make_passage(path, heading, batch)
            heading, batch, size = found.group(1).strip(), [], 0
            continue
        if not line.strip():
            continue
        for piece in textwrap.wrap(line.strip(), width=WINDOW, break_long_words=False,
                                   break_on_hyphens=False, replace_whitespace=False):
            if batch and size + len(piece) + 1 > WINDOW:
                yield make_passage(path, heading, batch)
                batch, size = [], 0
            batch.append((line_no, piece))
            size += len(piece) + 1
    if batch:
        yield make_passage(path, heading, batch)


def make_passage(path, heading, batch):
    return {"path": path, "heading": heading, "first": batch[0][0], "last": batch[-1][0],
            "text": "\n".join(piece for _, piece in batch)}


def main(directory):
    if any(directory.iterdir()):
        raise ValueError("Prepare requires an empty run directory")
    dataset = json.loads((HERE / "cases.json").read_text())
    rev = dataset["release"]
    tokenizer_file = "scripts/pritha_memory_retrieval.py"
    if (ROOT / tokenizer_file).read_bytes() != git("show", f"{rev}:{tokenizer_file}"):
        raise ValueError("The lexical tokenizer must match the pinned public revision")
    sys.path.insert(0, str(ROOT / "scripts"))
    from pritha_memory_retrieval import lexical_terms

    filenames = git("ls-tree", "-r", "--name-only", rev, "--", "04_standards").decode().splitlines()
    files = {path: git("show", f"{rev}:{path}") for path in filenames if path.endswith(".md")}
    records = [row for path, body in files.items() for row in passages(path, body)]
    conn = sqlite3.connect(":memory:")
    conn.execute("CREATE VIRTUAL TABLE idx USING fts5(body, heading, filename)")
    for idx, row in enumerate(records, 1):
        fields = [row["text"], row["heading"], Path(row["path"]).stem]
        conn.execute("INSERT INTO idx(rowid,body,heading,filename) VALUES (?,?,?,?)",
                     [idx, *(" ".join(lexical_terms(field)) for field in fields)])

    inputs = []
    for case in dataset["cases"]:
        tokens = list(dict.fromkeys(lexical_terms(case["ru"] + " " + case["en"])))[:80]
        match = " OR ".join(f'"{t}"' for t in tokens)
        ranked = conn.execute("SELECT rowid FROM idx WHERE idx MATCH ? "
                              "ORDER BY bm25(idx,1,1.5,0.5),rowid", [match])
        selected, seen = [], {}
        for (rowid,) in ranked:
            row = records[rowid - 1]
            if seen.get(row["path"], 0) >= 2:
                continue
            seen[row["path"]] = seen.get(row["path"], 0) + 1
            selected.append(dict(row, id=f"S{len(selected) + 1}"))
            if len(selected) == 5:
                break
        if len(selected) != 5:
            raise ValueError(f"Insufficient retrieval hits for {case['id']}")
        inputs.append({"id": case["id"], "question": case["ru"], "passages": selected})
    ids = [row["id"] for row in inputs]
    random.Random(1217).shuffle(ids)
    order = [[qid, variant] for i, qid in enumerate(ids)
             for variant in (["A", "B"] if i % 2 == 0 else ["B", "A"])]
    experiment = {"model": "qwen3-4b-local", "temperature": 0, "seed": 1217, "max_tokens": 225,
                  "system": {"A": BASE, "B": BASE + EVIDENCE_RULE}, "order": order, "inputs": inputs}
    locked_files = {"inputs.json": encode(experiment), "cases.json": (HERE / "cases.json").read_bytes()}
    lock = {
        "revision": rev, "corpus_tree": git("rev-parse", f"{rev}:04_standards").decode().strip(),
        "documents": len(files), "passages": len(records), "sqlite": sqlite3.sqlite_version,
        "files": {p: digest(d) for p, d in files.items()}, "tokenizer_sha256": digest((ROOT / tokenizer_file).read_bytes()),
        "harness": {name: digest((HERE / name).read_bytes()) for name in ("prepare.py", "generate.mjs", "grade.py")},
        "frozen": {p: digest(d) for p, d in locked_files.items()}
    }
    for name, blob in dict(locked_files, **{"lock.json": encode(lock)}).items():
        (directory / name).write_bytes(blob)
    print(f"{len(files)} standards, {len(records)} passages, {len(inputs)} questions, {len(order)} requests")
    print("Freeze SHA-256:", digest(encode(lock)))


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(strict=True))
