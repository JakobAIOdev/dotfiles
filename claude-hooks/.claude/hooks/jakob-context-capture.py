#!/usr/bin/env python3
"""Silent Claude Code statusLine: records Claude Code's own context-window numbers for Herdr.

Writes ~/.local/state/jakob-herdr/context/<claude_pid>.json with
{pid, session_id, model, context_window, updated_ms}. Prints nothing, so the
Claude Code UI is unchanged. Stores no prompts or output. Always exits 0.
"""
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from importlib import import_module

STATE = os.path.expanduser("~/.local/state/jakob-herdr/context")


def main():
    try:
        data = json.load(sys.stdin)
    except Exception:
        return
    try:
        pid = import_module("jakob-session-map").claude_pid()
    except Exception:
        pid = None
    if not pid:
        return
    model = data.get("model") or {}
    record = {
        "pid": pid,
        "session_id": data.get("session_id"),
        "model": model.get("id") if isinstance(model, dict) else model,
        "context_window": data.get("context_window"),
        "rate_limits": data.get("rate_limits"),
        "keys": sorted(data.keys()),
        "updated_ms": int(time.time() * 1000),
    }
    os.makedirs(STATE, exist_ok=True)
    tmp = os.path.join(STATE, f".{pid}.tmp")
    with open(tmp, "w") as f:
        json.dump(record, f)
    os.replace(tmp, os.path.join(STATE, f"{pid}.json"))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
