#!/usr/bin/env python3
"""Map a running Claude Code process to its session for Herdr mods.

PostToolUse (Edit/Write/MultiEdit/NotebookEdit) appends file paths to
~/.local/state/jakob-herdr/edits/<session_id>.jsonl for overlap detection.

Writes ~/.local/state/jakob-herdr/sessions/<claude_pid>.json with
{pid, session_id, transcript_path, cwd, event, updated_ms}. The jakob-bar mod
matches the pid against `hc get <terminal>` foreground.pid, so attribution is
exact. Stores no prompts and no output. Never blocks Claude: always exits 0.
"""
import json
import os
import subprocess
import sys
import time

STATE = os.path.expanduser("~/.local/state/jakob-herdr/sessions")


def claude_pid():
    """Walk up from this hook to the nearest process named `claude`."""
    pid = os.getppid()
    for _ in range(8):
        try:
            out = subprocess.run(["ps", "-o", "ppid=,comm=", "-p", str(pid)],
                                 capture_output=True, text=True, timeout=2).stdout.strip()
        except Exception:
            return None
        if not out:
            return None
        ppid, _, comm = out.partition(" ")
        if os.path.basename(comm.strip()) == "claude":
            return pid
        pid = int(ppid)
        if pid <= 1:
            return None
    return None


def alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


EDITS = os.path.expanduser("~/.local/state/jakob-herdr/edits")
EDIT_TOOLS = {"Edit", "Write", "MultiEdit", "NotebookEdit"}
MAX_EDIT_BYTES = 256 * 1024


def record_edit(data, session, pid):
    """Append {ts, session, pid, tool, file, cwd} — paths only, never content."""
    tool = data.get("tool_name")
    inp = data.get("tool_input") or {}
    path = inp.get("file_path") or inp.get("notebook_path")
    if tool not in EDIT_TOOLS or not isinstance(path, str):
        return
    os.makedirs(EDITS, exist_ok=True)
    target = os.path.join(EDITS, f"{os.path.basename(session)}.jsonl")
    line = json.dumps({"ts": int(time.time() * 1000), "session": session, "pid": pid,
                       "tool": tool, "file": os.path.abspath(path), "cwd": data.get("cwd")})
    with open(target, "a") as f:
        f.write(line + "\n")
    # Keep the log bounded: drop the older half once it grows past the cap.
    if os.path.getsize(target) > MAX_EDIT_BYTES:
        with open(target) as f:
            lines = f.readlines()
        tmp = target + ".tmp"
        with open(tmp, "w") as f:
            f.writelines(lines[len(lines) // 2:])
        os.replace(tmp, target)


def main():
    try:
        data = json.load(sys.stdin)
    except Exception:
        return
    pid = claude_pid()
    session = data.get("session_id")
    if not pid or not isinstance(session, str):
        return
    if data.get("hook_event_name") == "PostToolUse":
        record_edit(data, session, pid)
        return
    os.makedirs(STATE, exist_ok=True)
    record = {
        "pid": pid,
        "session_id": session,
        "transcript_path": data.get("transcript_path"),
        "cwd": data.get("cwd"),
        "event": data.get("hook_event_name"),
        "updated_ms": int(time.time() * 1000),
    }
    path = os.path.join(STATE, f"{pid}.json")
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        json.dump(record, f)
    os.replace(tmp, path)
    # Drop records of Claude processes that are gone.
    for name in os.listdir(STATE):
        if name.endswith(".json") and name[:-5].isdigit() and not alive(int(name[:-5])):
            try:
                os.remove(os.path.join(STATE, name))
            except OSError:
                pass


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
    sys.exit(0)
