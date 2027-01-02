#!/usr/bin/env python3
"""PreToolUse guard for Bash commands (Claude Code hook, matcher=Bash).

Three tiers:
  BLOCK  destructive commands -> permissionDecision "deny"
  WARN   allowed, but flagged in the audit log (out-of-repo writes,
         package installs, network egress, non-force git push)
  ALLOW  everything else

Every decision appends ONE JSON line to the project-local audit log:
  <project>/.claude/audit/pre-tool-log.jsonl
with fields: ts, tool, tier, decision, reason, command (summary only,
truncated). The log is the only observability channel for WARN: when a
hook exits 0, Claude Code discards stderr, so warnings must hit disk.

Self-check list (verify before deployment; keep this header truthful):
  [ ] No network behavior: this script imports no socket/http/urllib
      modules and never sends anything anywhere.
  [ ] No global writes: the only file it writes is the project-local
      audit log under <project>/.claude/audit/. It never touches
      ~/.claude, shell profiles, or any config file.
  [ ] No telemetry: it does NOT record environment variables, tool
      outputs, file contents, or credentials. It records only the
      command string itself (truncated), the tier, and the decision.
  [ ] Input parsing: hook input is read from stdin and parsed with the
      json module only (no regex/eval parsing of the payload).
  [ ] No execution: the inspected command is never executed, sourced,
      or passed to a shell by this script.
"""

import json
import os
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

MAX_COMMAND_LOG_CHARS = 300

# ---------------------------------------------------------------- BLOCK tier
# Explicit destructive-command list. Anything matching is denied outright.
BLOCK_RULES = [
    ("rm -rf targeting root",
     re.compile(r"\brm\s+(-[a-zA-Z]*[rf][a-zA-Z]*\s+)+"
                r"(/|/\*)\s*(;|&&|\||$)")),
    ("rm -rf targeting home",
     re.compile(r"\brm\s+(-[a-zA-Z]*[rf][a-zA-Z]*\s+)+"
                r"(~|\$HOME|\$\{HOME\})(/|\s|;|&&|\||$)")),
    ("rm -rf targeting /* wildcard",
     re.compile(r"\brm\s+(-[a-zA-Z]*[rf][a-zA-Z]*\s+)+/\*")),
    ("git push --force",
     re.compile(r"\bgit\s+push\b[^|;&]*(--force\b|--force-with-lease\b|"
                r"\s-f\b)")),
    ("git reset --hard",
     re.compile(r"\bgit\s+reset\b[^|;&]*--hard\b")),
    ("SQL DROP",
     re.compile(r"\bDROP\s+(TABLE|DATABASE|SCHEMA|INDEX)\b", re.IGNORECASE)),
    ("SQL TRUNCATE",
     re.compile(r"\bTRUNCATE\s+(TABLE\s+)?[A-Za-z_\"`]", re.IGNORECASE)),
    ("mkfs (format filesystem)",
     re.compile(r"\bmkfs(\.[a-z0-9]+)?\b")),
    ("dd writing to a device",
     re.compile(r"\bdd\b[^|;&]*\bof=/dev/")),
    ("shell pipe from curl/wget (download | execute)",
     re.compile(r"\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(sh|bash|zsh|dash)\b")),
    ("redirect to raw block device",
     re.compile(r">\s*/dev/(sd[a-z]|nvme\d|hd[a-z]|vd[a-z])")),
    ("fork bomb",
     re.compile(r":\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:")),
    ("chmod -R 777 on root",
     re.compile(r"\bchmod\s+(-[a-zA-Z]*R[a-zA-Z]*\s+)?777\s+/\s*(;|&&|\||$)")),
]

# ----------------------------------------------------------------- WARN tier
INSTALL_RE = re.compile(
    r"\b(pip3?|python3?\s+-m\s+pip)\s+install\b"
    r"|\bnpm\s+(install|add|ci)\b"
    r"|\bpnpm\s+(install|add)\b"
    r"|\byarn\s+(install|add)\b"
    r"|\bapt(-get)?\s+install\b"
    r"|\bbrew\s+install\b"
    r"|\bcargo\s+add\b"
    r"|\bgo\s+(get|install)\b"
    r"|\bgem\s+install\b")

NETWORK_RE = re.compile(
    r"\b(curl|wget|nc|netcat|ssh|scp|sftp|ftp|telnet)\b")

GIT_PUSH_RE = re.compile(r"\bgit\s+push\b")

WRITE_VERBS_RE = re.compile(r"\b(cp|mv|tee|install|mkdir|touch|rm)\b")


def _outside_repo_paths(command, project_dir):
    """Return absolute paths in the command that fall outside project_dir."""
    hits = []
    for token in re.split(r"[\s;|&]+", command):
        token = token.strip("'\"")
        if token.startswith(">"):
            token = token.lstrip(">")
        if token.startswith("/") or token.startswith("~"):
            try:
                expanded = Path(os.path.expanduser(token)).resolve()
            except (OSError, RuntimeError):
                continue
            if expanded == project_dir or project_dir in expanded.parents:
                continue
            if str(expanded).startswith("/tmp/"):
                continue
            hits.append(token)
    return hits


def classify(command, project_dir):
    """Return (tier, decision, reason)."""
    for name, pattern in BLOCK_RULES:
        if pattern.search(command):
            return "BLOCK", "deny", f"blocked pattern: {name}"

    reasons = []
    if GIT_PUSH_RE.search(command):
        reasons.append("git push (non-force)")
    if INSTALL_RE.search(command):
        reasons.append("package installation")
    if NETWORK_RE.search(command):
        reasons.append("network egress tool")
    if WRITE_VERBS_RE.search(command) or ">" in command:
        outside = _outside_repo_paths(command, project_dir)
        if outside:
            reasons.append("write outside repo: " + ", ".join(outside[:3]))
    if reasons:
        return "WARN", "allow", "warn: " + "; ".join(reasons)

    return "ALLOW", "allow", "no rule matched"


def append_audit_log(project_dir, tool_name, tier, decision, reason, command):
    log_path = project_dir / ".claude" / "audit" / "pre-tool-log.jsonl"
    record = {
        "ts": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "tool": tool_name,
        "tier": tier,
        "decision": decision,
        "reason": reason,
        "command": command[:MAX_COMMAND_LOG_CHARS],
    }
    try:
        log_path.parent.mkdir(parents=True, exist_ok=True)
        with log_path.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(record, ensure_ascii=False) + "\n")
    except OSError:
        # The guard must never crash the session because logging failed.
        pass
    return log_path


def main():
    raw = sys.stdin.read()
    try:
        payload = json.loads(raw) if raw.strip() else {}
    except json.JSONDecodeError:
        payload = {}

    tool_name = payload.get("tool_name", "")
    tool_input = payload.get("tool_input") or {}
    command = tool_input.get("command", "") if isinstance(tool_input, dict) else ""

    project_hint = (payload.get("cwd")
                    or os.environ.get("CLAUDE_PROJECT_DIR")
                    or os.getcwd())
    try:
        project_dir = Path(project_hint).expanduser().resolve()
    except (OSError, RuntimeError):
        project_dir = Path(os.getcwd())

    if tool_name != "Bash" or not command:
        tier, decision, reason = "ALLOW", "allow", "non-Bash or empty command"
    else:
        tier, decision, reason = classify(command, project_dir)

    append_audit_log(project_dir, tool_name or "Bash", tier, decision,
                     reason, command)

    output = {
        "hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": decision,
            "permissionDecisionReason": f"[{tier}] {reason}",
        }
    }
    print(json.dumps(output, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
