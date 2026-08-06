"""V6.3 Q1 performance boundary fixture for the real reverse-inference state machine.

The fixture uses the production ``ReverseInferenceEngine`` and replaces only its
expensive model calculation with a deterministic, interruptible calculation.  It
therefore exercises the actual submit/busy/cancel/recovery state transitions
without depending on a particular model artifact or pretending that a cancelled
job produced a prediction.
"""

from __future__ import annotations

import json
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(__file__)), "ml"))

from engines.reverse import ReverseInferenceEngine


def main() -> None:
    engine = ReverseInferenceEngine(object())

    def fake_infer(payload, progress_cb=None):
        for step in range(21):
            if progress_cb is not None:
                progress_cb(step * 5, f"fixture step {step}")
            time.sleep(0.01)
        return {"ok": True, "result": {"value": payload.get("value", 1)}}

    # This is an instance seam for a deterministic performance fixture; the
    # production engine's submit/cancel/job-lock implementation remains real.
    engine.infer = fake_infer

    first = engine.submit({"process_code": "Q1_PERF", "value": 1})
    if not first.get("ok"):
        raise AssertionError(f"first submit failed: {first}")

    busy = engine.submit({"process_code": "Q1_PERF", "value": 2})
    if busy.get("ok") or busy.get("errorCode") != "REVERSE_BUSY":
        raise AssertionError(f"concurrent submit must be rejected as REVERSE_BUSY: {busy}")

    cancel = engine.cancel_job()
    if cancel.get("status") != "cancelling":
        raise AssertionError(f"cancel must enter cancelling state: {cancel}")

    deadline = time.monotonic() + 2.0
    cancelled = None
    while time.monotonic() < deadline:
        cancelled = engine.get_job()
        if cancelled.get("status") == "cancelled":
            break
        time.sleep(0.01)
    if not cancelled or cancelled.get("status") != "cancelled":
        raise AssertionError(f"cancelled job did not reach terminal cancelled state: {cancelled}")

    recovered = engine.submit({"process_code": "Q1_PERF", "value": 3})
    if not recovered.get("ok"):
        raise AssertionError(f"new job after cancellation must be accepted: {recovered}")
    deadline = time.monotonic() + 2.0
    completed = None
    while time.monotonic() < deadline:
        completed = engine.get_job()
        if completed.get("status") == "done":
            break
        time.sleep(0.01)
    if not completed or completed.get("status") != "done":
        raise AssertionError(f"recovered job did not complete: {completed}")

    print(json.dumps({
        "status": "PASS",
        "concurrent_submit": busy.get("errorCode"),
        "cancelled_status": cancelled.get("status"),
        "recovered_status": completed.get("status"),
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
