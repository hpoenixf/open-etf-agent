#!/usr/bin/env python3
"""Rehearse two releases against scratch state. Requires Python 3.12+ and Node."""

import argparse
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import select
import shutil
import signal
import subprocess
import sys
import tarfile
import tempfile


class RehearsalError(Exception):
    pass


class ReaderStartError(RehearsalError):
    pass


def require(condition, message):
    if not condition:
        raise RehearsalError(message)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def install(root, archive, expected_commit, expected_tree, expected_digest, runtime):
    require(all(re.fullmatch(r"[0-9a-f]{40}", pin) for pin in (expected_commit, expected_tree))
            and re.fullmatch(r"[0-9a-f]{64}", expected_digest), "invalid release pins")
    target = root / expected_digest
    # The opened file supplies both the hash and the archive to the extractor.
    # Callers supply immutable, locally built artifacts in private directories.
    with open(archive, "rb") as source:
        require(hashlib.file_digest(source, "sha256").hexdigest() == expected_digest,
                "artifact digest mismatch")
        source.seek(0)
        target.mkdir()
        with tarfile.open(fileobj=source, mode="r:gz") as package:
            package.extractall(target, filter="data")
    receipt = {}
    for line in (target / "release.receipt").read_text().splitlines():
        key, value = line.split("=", 1)
        require(key not in receipt, "duplicate release receipt field")
        receipt[key] = value
    for key, expected in (("commit", expected_commit), ("tree", expected_tree),
                          ("node", runtime["version"]), ("platform", runtime["platform"]),
                          ("lock_sha256", digest((target / "package-lock.json").read_bytes()))):
        require(receipt.get(key) == expected, f"release receipt mismatch: {key}")
    return expected_digest


def save_json(path, data):
    path.write_text(json.dumps(data, sort_keys=True) + "\n")


def seed(host, release, case, node, env):
    host.mkdir()
    state = host / "state"
    result = subprocess.run(
        [node, release / "dist/src/cli.mjs", "--case", case, "--output", state],
        cwd=host, env=env, capture_output=True, timeout=45, check=True)
    output = json.loads(result.stdout)
    selected = [row for row in output["cases"] if row["caseId"] == case]
    require(output["mode"] == "fixture" and len(selected) == 1
            and selected[0]["status"] == "completed", "CLI fixture did not complete")
    run = selected[0]
    directory = Path(run["directory"]).resolve()
    require(directory.parent == state.resolve(), "unexpected synthetic run directory")
    report = run["receipt"]
    require(re.fullmatch(r"[0-9a-f]{64}", report["sha256"])
            and re.fullmatch(r"artifact:sha256:[0-9a-f]{64}", report["artifactId"]),
            "invalid saved report identity")
    config = {"run": str(directory.relative_to(host.resolve())), "report": report["sha256"],
              "artifactId": report["artifactId"]}
    save_json(host / "previous.json", config)
    save_json(host / "candidate.json", {**config, "revision": "candidate"})
    return config


def probe(host, releases, node, env):
    # Reopen the pointer and immutable config on each cold process start.
    binding = current(host)["active"]
    release = releases / binding["artifact"]
    config = json.loads((host / binding["config"]).read_bytes())
    with subprocess.Popen(
        [node, release / "dist/src/reader-cli.mjs", "--run", host / config["run"], "--port", "0"],
        env=env, cwd=host, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as reader:
        try:
            if not select.select([reader.stdout], [], [], 12)[0]:
                raise RehearsalError("reader readiness timeout")
            line = reader.stdout.readline()
            if not line:
                # Distinguish the expected configuration rejection from a missing runtime,
                # permission failure, unhandled exception or damaged reader executable.
                code = reader.wait(timeout=3)
                if code == 1 and reader.stderr.read().strip() == b"READER_START_FAILED":
                    raise ReaderStartError("reader rejected run directory")
                raise RehearsalError("unexpected reader startup failure")
            announcement = json.loads(line)
            origin = re.fullmatch(r"http://127\.0\.0\.1:([0-9]{1,5})", announcement["origin"])
            require(origin and announcement["readOnly"] is True and announcement["modelCalls"] == 0,
                    "unexpected reader readiness contract")
            connection = http.client.HTTPConnection("127.0.0.1", int(origin[1]), timeout=5)
            try:
                connection.request("GET", "/artifacts/" + config["artifactId"])
                response = connection.getresponse()
                require(response.status == 200 and response.getheader("ETag") == '"' + config["report"] + '"'
                        and digest(response.read()) == config["report"], "saved report health check failed")
            finally:
                connection.close()
        finally:
            if reader.poll() is None:
                reader.terminate()
                try:
                    reader.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    reader.kill()
                    reader.wait()
    return binding


def current(host):
    pointer = host / "current.json"
    return json.loads(pointer.read_bytes()) if pointer.exists() else None


def switch(host, binding, *, pending=False, fallback=None):
    # Keep the code/config pair and its recovery decision in the same atomic write.
    selection = {"active": binding}
    if pending:
        selection["pending"] = {"fallback": fallback}
    temporary = host / "current.next"
    with temporary.open("w") as output:
        json.dump(selection, output, sort_keys=True)
        output.flush()
        os.fsync(output.fileno())
    temporary.replace(host / "current.json")
    directory = os.open(host, os.O_RDONLY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)


def recover(host, health):
    selection = current(host)
    if not selection:
        return None
    if "pending" not in selection:
        return selection["active"]
    previous = selection["pending"]["fallback"]
    if previous is None:
        (host / "current.json").unlink()
        return None
    # Keep recovery pending until the restored reader serves its expected bytes.
    switch(host, previous, pending=True, fallback=previous)
    try:
        require(health(host) == previous, "restored binding identity mismatch")
    except Exception as error:
        raise RehearsalError("rollback health check failed") from error
    switch(host, previous)
    return previous


def activate(host, binding, health):
    previous = recover(host, health)
    switch(host, binding, pending=True, fallback=previous)
    try:
        require(health(host) == binding, "selected binding identity mismatch")
    except Exception:
        recover(host, health)
        raise
    switch(host, binding)


def interrupt_activation(host, candidate, previous, health):
    pid = os.fork()
    if pid == 0:
        try:
            # Terminate the controller after the rename, before any readiness ack.
            activate(host, candidate, lambda _host: os.kill(os.getpid(), signal.SIGKILL))
        finally:
            os._exit(2)
    _, status = os.waitpid(pid, 0)
    require(os.waitstatus_to_exitcode(status) == -signal.SIGKILL,
            "activation process did not reach the interruption point")
    require(current(host) == {"active": candidate, "pending": {"fallback": previous}},
            "interrupted activation was not recoverable")
    # This process recovers using the persisted manifest and launches a new reader.
    require(recover(host, health) == previous and current(host) == {"active": previous},
            "interrupted activation did not restore the healthy binding")


def rehearse(root, previous_pins, candidate_pins):
    node = shutil.which("node")
    require(node, "Node executable unavailable")
    env = {"PATH": os.defpath, "HOME": str(root), "NODE_NO_WARNINGS": "1"}
    runtime = json.loads(subprocess.check_output([node, "-p",
        'JSON.stringify({version:process.versions.node,platform:process.platform+"/"+process.arch})'],
        cwd=root, env=env, timeout=5))
    releases = root / "releases"
    releases.mkdir()
    require(previous_pins[-1] != candidate_pins[-1], "a code rollback needs distinct artifact digests")
    previous = install(releases, *previous_pins, runtime)
    candidate = install(releases, *candidate_pins, runtime)
    old = {"artifact": previous, "config": "previous.json"}
    new = {"artifact": candidate, "config": "candidate.json"}
    def health(host):
        return probe(host, releases, node, env)

    stage, production = root / "stage-fixture", root / "production-fixture"
    stage_config = seed(stage, releases / previous, "T1", node, env)
    production_config = seed(production, releases / previous, "T2", node, env)
    require(stage_config["report"] != production_config["report"], "fixture reports must differ")
    activate(stage, old, health)
    activate(production, old, health)

    # The candidate reader itself must reject this uninitialized synthetic run.
    save_json(stage / "invalid.json", {**stage_config, "run": "missing-run"})
    try:
        activate(stage, {"artifact": candidate, "config": "invalid.json"}, health)
    except ReaderStartError:
        require(current(stage) == {"active": old}, "previous pair not restored")
    else:
        raise RehearsalError("unhealthy candidate unexpectedly activated")
    interrupt_activation(stage, new, old, health)
    require(health(production) == old, "independent fixture was changed by rollback")
    activate(stage, new, health)
    activate(production, new, health)
    for host in (stage, production):
        require(health(host) == new, "cold restart did not reopen candidate")
    return {"previousCommit": previous_pins[1], "previousSha256": previous,
            "candidateCommit": candidate_pins[1], "candidateSha256": candidate,
            "toolchain": runtime, "distinctFixtureReports": 2, "candidateHealthyBindings": 2,
            "observedCandidateStartupRejection": True, "restoredPreviousArtifactAndConfig": True,
            "interruptedActivationRecovered": True, "independentFixtureStayedHealthy": True,
            "healthyCandidateColdRestarts": 2}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("previous", "candidate"):
        parser.add_argument("--" + name, required=True, nargs=4,
                            metavar=("ARCHIVE", "COMMIT", "TREE", "SHA256"))
    args = parser.parse_args()
    try:
        require(sys.version_info >= (3, 12), "Python 3.12 or later required")
        with tempfile.TemporaryDirectory(prefix="open-etf-recovery-") as directory:
            print(json.dumps(rehearse(Path(directory), args.previous, args.candidate), sort_keys=True))
    except (RehearsalError, OSError, ValueError, tarfile.TarError, subprocess.SubprocessError) as error:
        # No process output, run paths or environment values are published by the harness.
        sys.exit(str(error) if isinstance(error, RehearsalError) else type(error).__name__)
