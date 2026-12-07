#!/usr/bin/env python3
import argparse
import json
import signal


def fail(message):
    raise SystemExit(message)


def array_field(report, name):
    value = report.get(name)
    if not isinstance(value, list):
        fail(f"{name} is not an array: {value!r}")
    return value


def delegated_common(report, expected_root, expected_unit):
    root = report.get("delegatedRoot")
    if expected_root:
        if root != expected_root:
            fail(f"delegatedRoot {root!r} is not the transient scope {expected_root!r}")
    elif expected_unit:
        if not isinstance(root, str) or not root.endswith("/" + expected_unit):
            fail(f"delegatedRoot {root!r} is not the transient scope unit {expected_unit!r}")
    else:
        fail("validator requires expected root or unit")
    if not isinstance(root, str) or not root.startswith("/sys/fs/cgroup/user.slice/"):
        fail(f"delegatedRoot {root!r} is not a user systemd scope cgroup")
    logical_root = root.removeprefix("/sys/fs/cgroup")
    if report.get("cgroupSelf") != "0::" + logical_root + "/seed":
        fail(f"cgroupSelf {report.get('cgroupSelf')!r} is not post-drain seed under the transient scope")
    controllers = set(str(report.get("delegatedSubtreeControl") or "").split())
    if not {"cpu", "memory", "pids"}.issubset(controllers):
        fail(f"delegatedSubtreeControl lacks required controllers: {report.get('delegatedSubtreeControl')!r}")
    return root


def validate_worker_shape(report, root, label_prefix, expected_count):
    workers = array_field(report, "workerCgroupPaths")
    labels = array_field(report, "workerAppArmorLabels")
    if not workers:
        fail("workerCgroupPaths is empty")
    if len(workers) != len(labels):
        fail(
            "worker cgroup/label cardinality mismatch: "
            f"{len(workers)} workers vs {len(labels)} labels"
        )
    if expected_count is not None and len(workers) != expected_count:
        fail(
            "worker/scenario cardinality mismatch: "
            f"{len(workers)} workers, {len(labels)} labels, {expected_count} scenarios"
        )
    if any(not str(worker).startswith(root + "/modus-worker-") for worker in workers):
        fail(f"worker cgroups are not children of the transient scope: {workers!r}")
    if any(not str(label).startswith(label_prefix) for label in labels):
        fail(f"workers did not inherit the {label_prefix} AppArmor label: {labels!r}")
    return len(workers)


def validate_boot(report, root, label_prefix, packaged):
    required = {
        "outcome": "pass",
        "landlockNegative": True,
        "seccompNegative": True,
        "handshake": True,
        "teardown": True,
    }
    if packaged:
        required.update({"bootUnderCsp": True, "packaged": True})
    for key, expected in required.items():
        if report.get(key) != expected:
            fail(f"boot probe {key}: expected {expected!r}, got {report.get(key)!r}")
    count = validate_worker_shape(report, root, label_prefix, None)
    return count, 0


def validate_sec12(report, root, label_prefix):
    if report.get("outcome") != "pass":
        fail("SEC-12 sandbox probe did not pass")
    scenarios = array_field(report, "scenarios")
    if not scenarios:
        fail("SEC-12 report has no scenarios")
    scenario_names = [scenario.get("scenario") for scenario in scenarios]
    expected_scenarios = {"filesystem", "socket", "exec", "mount"}
    if len(scenario_names) != len(expected_scenarios) or set(scenario_names) != expected_scenarios:
        fail(f"SEC-12 scenarios {scenario_names!r} are not exactly {sorted(expected_scenarios)!r}")
    scenario_status = {}
    for scenario in scenarios:
        name = scenario.get("scenario")
        if scenario.get("bootstrap") != "pass":
            fail(f"SEC-12 scenario {name!r} bootstrap did not pass: {scenario!r}")
        status = scenario.get("exitStatus")
        if not isinstance(status, dict):
            fail(f"SEC-12 scenario {name!r} lacks exitStatus: {scenario!r}")
        if name == "filesystem":
            if status.get("kind") != "exit" or status.get("code") != 0 or status.get("signal") is not None:
                fail(f"SEC-12 filesystem scenario did not exit normally: {status!r}")
        elif (
            status.get("kind") != "signal"
            or status.get("signal") != signal.SIGSYS
            or status.get("signalName") != "SIGSYS"
            or status.get("code") is not None
        ):
            fail(f"SEC-12 fatal scenario {name!r} did not terminate with SIGSYS: {status!r}")
        scenario_status[name] = status

    probes = report.get("probes")
    if not isinstance(probes, dict) or not probes:
        fail("SEC-12 report has no probe results")
    landlock_probe_count = 0
    fatal_probe_scenarios = set()
    for name, probe in probes.items():
        if probe.get("enforced") is not True:
            fail(f"SEC-12 probe {name} is not enforced")
        if probe.get("workerObserved") is not True:
            fail(f"SEC-12 probe {name} lacks worker observation")
        if probe.get("bootstrap") != "pass":
            fail(f"SEC-12 probe {name} bootstrap did not pass")
        if probe.get("expected") == "denied" and probe.get("observed") == "denied":
            if probe.get("errno") not in {1, 13}:
                fail(f"SEC-12 Landlock probe {name} errno is not EPERM/EACCES: {probe.get('errno')!r}")
            expected_status = scenario_status["filesystem"]
            landlock_probe_count += 1
        elif probe.get("expected") == "denied-by-sigsys" and probe.get("observed") == "denied-by-sigsys":
            if name not in scenario_status or name == "filesystem":
                fail(f"SEC-12 fatal probe {name} does not correspond to a fatal scenario")
            expected_status = scenario_status[name]
            fatal_probe_scenarios.add(name)
        else:
            fail(f"SEC-12 probe {name} has unknown enforcement attribution: {probe!r}")
        if probe.get("exitStatus") != expected_status:
            fail(
                f"SEC-12 probe {name} exitStatus does not match its scenario: "
                f"{probe.get('exitStatus')!r} != {expected_status!r}"
            )
    if landlock_probe_count == 0:
        fail("SEC-12 report has no Landlock errno-attributed probe")
    missing_fatal = {"socket", "exec", "mount"} - fatal_probe_scenarios
    if missing_fatal:
        fail(f"SEC-12 report lacks fatal probes for scenarios: {sorted(missing_fatal)!r}")
    scenario_count = len(scenarios)
    count = validate_worker_shape(report, root, label_prefix, scenario_count)
    return count, scenario_count


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=["boot", "sec12"], required=True)
    parser.add_argument("--report", required=True)
    parser.add_argument("--expected-root", default="")
    parser.add_argument("--expected-unit", default="")
    parser.add_argument("--label-prefix", default="modus")
    parser.add_argument("--packaged", action="store_true")
    args = parser.parse_args()

    with open(args.report) as handle:
        report = json.load(handle)
    print(f"{args.mode}-report=" + json.dumps(report, sort_keys=True))
    root = delegated_common(report, args.expected_root, args.expected_unit)
    if args.mode == "boot":
        workers, scenarios = validate_boot(report, root, args.label_prefix, args.packaged)
    else:
        workers, scenarios = validate_sec12(report, root, args.label_prefix)
    print(
        f"{args.mode}-validation=pass workers={workers} "
        f"labels={workers} scenarios={scenarios}"
    )


if __name__ == "__main__":
    main()
