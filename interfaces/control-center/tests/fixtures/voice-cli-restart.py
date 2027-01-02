"""Exercise Voice recovery using two processes of the same compiled Control Center."""
import ctypes
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import sqlite3
import subprocess
import sys
import time
from contextlib import closing, contextmanager
from urllib.error import HTTPError, URLError
from urllib.request import build_opener, ProxyHandler, Request


def wait_for(description, read, ready=bool, timeout=15):
    deadline = time.monotonic() + timeout
    while True:
        value = read()
        if ready(value):
            return value
        if time.monotonic() >= deadline:
            raise AssertionError(f"Timed out waiting for {description}. Last observation: {value!r}")
        time.sleep(0.05)


http = build_opener(ProxyHandler({}))


def request(origin, route, body=None):
    data = None if body is None else json.dumps(body).encode()
    headers = {"Content-Type": "application/json", "Origin": origin}
    try:
        with http.open(Request(origin + route, data=data, headers=headers), timeout=10) as response:
            return json.load(response)
    except HTTPError as error:
        raise AssertionError(f"{route} returned HTTP {error.code}: {error.read(512)!r}") from error


@contextmanager
def control_center(node, env, origin):
    port = env["PRITHA_CONTROL_CENTER_PORT"]
    server = subprocess.Popen([node, "node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", port],
                              env=env, stdout=subprocess.DEVNULL)

    def healthy():
        assert server.poll() is None, f"Control Center exited with {server.returncode}"
        try:
            health = request(origin, "/api/health")
        except URLError:
            return False
        assert health["instance"]["id"] == env["PRITHA_INSTANCE_ID"]
        return health["ok"] and health["instance"]["port"] == int(port)

    try:
        wait_for("the isolated Control Center", healthy, timeout=20)
        yield server.pid
    finally:
        if server.poll() is None:
            server.terminate()
        try:
            server.wait(timeout=5)
        except subprocess.TimeoutExpired:
            server.kill()
            server.wait(timeout=5)


def snapshot(db, task):
    # One read transaction observes both intents and their claims at the same instant.
    with db:
        db.execute("BEGIN")
        records = [json.loads(row[0]) for row in db.execute(
            "SELECT value FROM execution_intents WHERE kind IN ('voice-cli', 'voice-workflow')")]
        assert len(records) == 2 and all(r["taskId"] == task for r in records), records
        intents = {r["kind"]: r for r in records}
        cli, workflow = intents["voice-cli"], intents["voice-workflow"]
        claims = db.execute("SELECT kind, resource, owner, generation FROM execution_claims ORDER BY kind, resource, owner").fetchall()
        events = [json.loads(row[0]) for row in db.execute("SELECT value FROM execution_events")]
        return {
            "states": (cli["state"], workflow["state"]), "code": cli.get("code"), "signal": cli.get("signal"),
            "identity": (cli["id"], workflow["id"], cli.get("processGeneration")), "group": cli.get("processGroup"),
            "claims": claims, "slots": sum(kind == "turn" for kind, *_ in claims),
            "dispatches": sum(e.get("executionId") == cli["id"] and e.get("state") == "dispatching" for e in events),
            "completions": [sum(e.get("executionId") == i["id"] and e.get("state") == "completed" for e in events)
                            for i in (cli, workflow)],
        }


def member_exited(pid):
    # In Linux containers PID 1 may not reap orphans. This test adopts its own CLI member.
    try:
        os.waitpid(pid, os.WNOHANG)
    except ChildProcessError:
        pass
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return True
    return False


def group_exited(group, member):
    member_exited(member)
    try:
        os.killpg(group, 0)
    except ProcessLookupError:
        return True
    return False


def run(node, directory):
    assert os.environ.get("PRITHA_E2E_ISOLATED_STATE") == "1"
    assert os.environ["PRITHA_CONTROL_CENTER_DIST_DIR"] == ".next-pritha-e2e"
    state, home, children = (directory / name for name in ("state", "home", "children"))
    for folder in (home, children, home / ".codex"):
        folder.mkdir()
    peer = directory / "voice-routing-peer.mjs"
    shutil.copyfile(Path(__file__).with_name(peer.name), peer)
    peer.chmod(0o700)
    (directory / "routing-fixture").touch()
    finish = directory / "finish"
    pidfile = directory / "group-member"
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    origin = f"http://127.0.0.1:{port}"
    env = dict(os.environ, HOME=str(home), CODEX_HOME=str(home / ".codex"),
               PRITHA_STATE_ROOT=str(state), PRITHA_AGENT_PARENT=str(children),
               PRITHA_INSTANCE_ID=directory.name, PRITHA_INSTANCE_ROLE="developer", PRITHA_CONTROL_CENTER_PORT=str(port),
               PRITHA_CONTROL_CENTER_ENV_FILE=str(state / "runtime.env"),
               PRITHA_REALTIME_CODEX_BIN=str(peer), PRITHA_REALTIME_CODEX_CLI_BIN=str(peer),
               PRITHA_CODEX_CHAT_CLI_BIN=str(peer), PRITHA_CODEX_CHAT_DESKTOP_BIN=str(peer))
    if sys.platform == "linux":
        # PR_SET_CHILD_SUBREAPER makes the orphan a child of this test, across both servers.
        if ctypes.CDLL(None, use_errno=True).prctl(36, 1, 0, 0, 0) != 0:
            raise OSError(ctypes.get_errno(), "Cannot adopt the test process group member")

    question = "release smoke check: 37 + 46"
    route = {"connectorId": "codex", "transport": "codex-cli", "modelId": "voice-restart-model",
             "questionSandbox": "read-only"}
    database = (state / "codex-chat" / "execution" / "execution.sqlite").as_uri() + "?mode=ro"

    def launches():
        return [json.loads(line) for line in (directory / "invocations.jsonl").read_text().splitlines()]

    def card():
        return request(origin, "/api/realtime/codex-task/" + task)

    try:
        with control_center(node, env, origin) as first:
            assert request(origin, "/api/task-runtime/assignments")["data"]["voiceDelegate"] == route
            job = request(origin, "/api/realtime/tool", {"name": "run_codex_task", "arguments": {
                "task": question, "continuation_mode": "force_new", "expected_result": "Return just the integer."}})
            assert job["status"] == "running" and job["effective_transport"] == "codex-cli", job
            task = job["task_id"]
            answer = wait_for("the saved CLI answer", card, lambda c: c["status"] == "complete")
            assert answer["result_excerpt"].strip() == "83"
            assert answer["status_detail"]["sandbox"] == "read-only"
            with closing(sqlite3.connect(database, uri=True)) as db:
                held = wait_for("the durable CLI exit receipt", lambda: snapshot(db, task),
                                lambda s: s["states"] == ("unknown", "unknown") and s["code"] == 0)
            group, member = held["group"], int(pidfile.read_text())
            assert group > 1 and os.getpgid(member) == group
            assert held["slots"] == held["dispatches"] == 1 and held["completions"] == [0, 0], held
            original_launch = [{"task": task, "model": route["modelId"], "pid": group}]
            assert launches() == original_launch

        # The first server has exited. This read-only observer cannot settle the task.
        with closing(sqlite3.connect(database, uri=True)) as db:
            assert os.getpgid(member) == group and snapshot(db, task) == held
            with control_center(node, env, origin) as second:
                assert second != first and os.getpgid(member) == group
                # Keep the group alive across the startup observer's first deferred checks.
                hold_until = time.monotonic() + 0.8
                while True:
                    restarted = snapshot(db, task)
                    assert os.getpgid(member) == group and restarted == held and launches() == original_launch
                    if time.monotonic() >= hold_until:
                        break
                    time.sleep(0.05)
                finish.touch()
                wait_for("the original OS process group to exit", lambda: group_exited(group, member))

                # Do not open the task or call a reconciliation API until boot recovery finishes.
                done = wait_for("automatic completion after restart", lambda: snapshot(db, task),
                                lambda s: s["states"] == ("completed", "completed"))
                assert done["identity"] == held["identity"] and done["group"] == group
                assert (done["code"], done["signal"], done["claims"]) == (0, None, [])
                assert done["dispatches"] == 1 and done["completions"] == [1, 1], done
                reopened = card()
                assert reopened["task_id"] == task and reopened["status"] == "complete"
                assert reopened["result_excerpt"].strip() == "83"
                assert snapshot(db, task) == done and launches() == original_launch
                return {"taskId": task, "answer": reopened["result_excerpt"].strip(), "serverPids": [first, second],
                        "cliLaunches": len(launches()), "terminalStates": done["states"],
                        "dispatches": done["dispatches"], "completionEvents": done["completions"],
                        "turnSlots": [held["slots"], restarted["slots"], done["slots"]]}
    finally:
        finish.touch()
        if pidfile.exists():
            wait_for("fixture cleanup", lambda: member_exited(int(pidfile.read_text())))


if __name__ == "__main__":
    def interrupted(signum, frame):
        raise SystemExit(128 + signum)

    signal.signal(signal.SIGTERM, interrupted)
    print(json.dumps(run(sys.argv[1], Path(sys.argv[2]))))
