#!/usr/bin/env python3
"""Read-only repository rules for documentation, JSON, ArkUI state and HiLog access."""

import argparse
import html
import json
import os
from pathlib import Path
import re
import sys
from urllib.parse import unquote, urlsplit


REQUIRED = (
    "README.md",
    "AGENTS.md",
    "CONTRIBUTING.md",
    "SECURITY.md",
    "docs/logging.md",
    "docs/arkui-state-management.md",
    "tests/ui/README.md",
    "docs/project-charter.md",
    "docs/architecture.md",
    "docs/roadmap.md",
    "docs/status.md",
    "docs/workflow.md",
    "docs/testing.md",
    "docs/research/platform-feasibility.md",
    "docs/research/core-feasibility.md",
    "docs/templates/task.md",
    "docs/templates/experiment.md",
    "docs/templates/device-evidence.md",
)
IGNORED_DIRS = {
    ".git", ".hg", ".svn", ".hvigor", ".cxx", ".probe-inputs", ".idea", ".venv", ".pytest_cache",
    "__pycache__", "node_modules", "oh_modules", "build", "dist", "out",
    "target", "vendor", "venv", "coverage", "private-evidence",
}
CONFLICT = re.compile(r"^(?:(?:<{7}|>{7}|\|{7})(?: .*)?|={7})$")


LEGACY_STATE = re.compile(
    r"@\s*(?:Component|Reusable|State|Prop|Link|Provide|Consume|Observed|ObjectLink|Watch|Track|"
    r"(?:Local)?Storage(?:Link|Prop))\b|\b(?:AppStorage|PersistentStorage|LocalStorage|Environment)\b|\$\$this\b"
)
PREFERENCES = 'apps/harmony/entry/src/main/ets/control/DisplayPreferences.ets'
# Only the two original keys can be imported. Never exempt the entire module.
LEGACY_IMPORT = """function readLegacy(): DisplayPreferences {
  PersistentStorage.persistProp('appLanguage', 'system');
  PersistentStorage.persistProp('connectionStateFilter', 'active');
  const data = new DisplayPreferences();
  data.language = languagePreference(AppStorage.get<string>('appLanguage') ?? 'system');
  data.filter = validFilter(AppStorage.get<string>('connectionStateFilter'));
  return data;
}"""


LOG_ADAPTERS = {
    'apps/harmony/vpn/HarmonyLog.ets',
    'modules/profile-store/harmony/StoreLog.ets',
}
# Mask comments without treating // inside a quoted URL as a line comment.
LOG_TRIVIA = re.compile(r"""//[^\n]*|/\*.*?\*/|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*" """, re.DOTALL | re.VERBOSE)
# Check imported names too, so aliasing the kit export cannot bypass a call-site check.
DIRECT_HILOG = re.compile(
    r"""['"]@ohos\.hilog['"]|\[\s*['"]hilog['"]\s*\]|\.\s*hilog\b|\bhilog\s*(?:\?\.|\.|\[)|"""
    r"""\b(?:import|export)\s*\{[^}]*\bhilog\b[^}]*\}\s*from\s*['"]@kit\.PerformanceAnalysisKit['"]"""
)


def log_access(document):
    def mask(match):
        text = match[0]
        if text[1:-1] in ('@ohos.hilog', '@kit.PerformanceAnalysisKit', 'hilog') and text[0] != '/':
            return text
        return ' ' * len(text)

    return DIRECT_HILOG.search(LOG_TRIVIA.sub(mask, document))


def log_source(name):
    return name.startswith(('apps/harmony/', 'modules/')) and name.endswith(('.ets', '.ts'))


def state_source(name):
    return (name.startswith('apps/harmony/') and name.endswith(('.ets', '.ts'))
            or name.startswith('tests/ui/') and name.endswith(('.ets', '.ts', '.py')))


def state_errors(name, document):
    if name == PREFERENCES:
        document = document.replace(LEGACY_IMPORT, '\n' * LEGACY_IMPORT.count('\n'), 1)
    return [f"{name}:{document.count(chr(10), 0, match.start()) + 1}: V1 state {match.group()} is forbidden"
            for match in LEGACY_STATE.finditer(document)]


def source_files(root):
    """Prune generated/dependency directories and never follow symlinks."""
    for directory, dirs, files in os.walk(root, followlinks=False):
        dirs[:] = sorted(
            name for name in dirs
            if name not in IGNORED_DIRS
            and not (Path(directory) / name).is_symlink()
        )
        for name in sorted(files):
            path = Path(directory) / name
            relative = path.relative_to(root).as_posix()
            if not path.is_symlink() and (path.suffix.lower() in {".md", ".json"}
                                          or state_source(relative) or log_source(relative)):
                yield path


def prose_lines(document, *, keep_inline=False):
    """Skip fenced/indented code and inline code, preserving line numbers."""
    fence_char, fence_size = None, 0
    for number, line in enumerate(document.splitlines(), 1):
        fence = re.match(r"^ {0,3}(`{3,}|~{3,})(.*)$", line)
        if fence_char:
            if (fence and fence[1][0] == fence_char
                    and len(fence[1]) >= fence_size and not fence[2].strip()):
                fence_char = None
            continue
        if fence:
            fence_char, fence_size = fence[1][0], len(fence[1])
            continue
        if line.startswith(("    ", "\t")):
            continue
        yield number, line if keep_inline else re.sub(r"(`+).*?\1", "", line)


def heading_ids(document):
    """Repository ATX headings, with inline labels, code and repeated titles."""
    ids = set()
    for _, line in prose_lines(document, keep_inline=True):
        heading = re.match(r"^ {0,3}#{1,6}\s+(.+)", line)
        if not heading:
            continue
        title = re.sub(r"\s+#+$", "", heading[1]).strip()
        title = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", title)
        slug = re.sub(r"[^\w -]", "", html.unescape(title).lower()).replace(" ", "-")
        candidate, index = slug, 0
        while candidate in ids:
            index += 1
            candidate = f"{slug}-{index}"
        ids.add(candidate)
    return ids


def destination(text):
    """Read a Markdown destination, including balanced/escaped parentheses."""
    text = text.lstrip()
    if text.startswith("<"):
        end = text.find(">", 1)
        return text[1:end] if end >= 0 else None
    result, depth, index = [], 0, 0
    while index < len(text):
        char = text[index]
        if char == "\\" and index + 1 < len(text):
            result.append(text[index:index + 2])
            index += 2
            continue
        if char.isspace() or (char == ")" and depth == 0):
            break
        if char == "(":
            depth += 1
        elif char == ")":
            depth -= 1
        result.append(char)
        index += 1
    return "".join(result)


def relative_links(document):
    for number, line in prose_lines(document):
        # Inline links/images and reference definitions. Reference uses share
        # their definition's destination, which is checked once here.
        for match in re.finditer(r"(?<!\\)\]\(", line):
            yield number, destination(line[match.end():])
        reference = re.match(r"^ {0,3}\[[^\]]+\]:\s*(.*)$", line)
        if reference:
            yield number, destination(reference[1])


def local_path(target):
    if not target:
        return None
    target = html.unescape(re.sub(r"\\([!\"#$%&'()*+,\-./:;<=>?@\[\\\]^_`{|}~])", r"\1", target))
    if target.startswith(("#", "/", "~")) or re.match(r"^[A-Za-z][A-Za-z0-9+.-]*:", target):
        return None
    return unquote(urlsplit(target).path) or None


def reject_constant(value):
    raise ValueError("non-JSON numeric constant: " + value)


TASK_STATES = ("todo", "ready", "in_progress", "blocked", "done")
DECISION_STATES = ("proposed", "accepted", "superseded", "rejected")
RESULT_WORDS = ("PASS", "FAIL", "NOT RUN")
PERSONAL_PATH = re.compile(r"/Users/|/home/|[A-Za-z]:\\Users\\")
STATUS_LINE = re.compile(r"^- 状态：(.*)$", re.M)


def record_status(document):
    match = STATUS_LINE.search(document)
    return match[1].strip() if match else None


SUPERSEDED = re.compile(r"superseded|替代")
EVIDENCE_LIMITS = re.compile(r"^#{1,6}\s.*(限制|不证明|未覆盖|边界)", re.M)
DECISION_LINK = re.compile(r"\]\(([^)\s]*\d{4}-[^)\s]*\.md)")


def supersession_errors(root, name, status):
    """A superseded decision must link its successor, and the successor must link back."""
    source = root / name
    targets = {t for t in DECISION_LINK.findall(status)
               if (source.parent / t).resolve() != source.resolve()}
    if not targets:
        return [f"{name}: a superseded decision must link the decision that replaces it"]
    errors = []
    for target in sorted(targets):
        other = (source.parent / target).resolve()
        if not other.is_file():
            continue  # reported as a missing link target
        try:
            text = other.read_text(encoding="utf-8")
        except (OSError, UnicodeError):
            continue  # reported when that file is read
        back = {Path(local_path(t) or "").name for _, t in relative_links(text)}
        if source.name not in back:
            errors.append(f"{name}: {target} does not link back to {source.name}")
    return errors


OPEN_SECTIONS = {"in_progress": "### 进行中", "blocked": "### 等待条件"}


def status_errors(root, name, document):
    """Check the mainline task index independently of surrounding prose and section order."""
    errors = []
    known = {m[0]: path for path in (root / "docs/tasks").glob("M*-*.md")
             if (m := re.match(r"M\d+-\d+\b", path.name))}
    listed = {}
    section = None
    raw = document.splitlines()
    for number, line in prose_lines(document):
        if re.match(r"^ {0,3}#{1,6}\s", line):
            section = line.strip()
            if re.match(r"^#{1,6}\s+已完成的?(?:任务|工作包|清单)", section):
                errors.append(f"{name}:{number}: keep completed lists in task records")
        # Keep numeric anchors in local evidence links distinct from review numbers.
        text = re.sub(r"\]\([^)]+\)", "]", raw[number - 1])
        if re.search(r"/pull/\d+", raw[number - 1], re.I) or re.search(r"#\d+|\bPR\s*\d+", text, re.I | re.ASCII):
            errors.append(f"{name}:{number}: keep PR references in task or release records")
        ids = set(re.findall(r"\bM\d+-\d+\b", text, re.ASCII))
        ids.update(re.findall(r"tasks/(M\d+-\d+)\b", raw[number - 1], re.ASCII))
        for task_id in sorted(ids):
            if task_id not in known:
                errors.append(f"{name}:{number}: {task_id} has no file in docs/tasks/")
        if section not in OPEN_SECTIONS.values() or not line.lstrip().startswith("|"):
            continue
        cell = raw[number - 1].lstrip().split("|", 2)[1].strip()
        task = re.search(r"\bM\d+-\d+\b", cell, re.ASCII)
        if not task:
            continue  # Header or separator.
        task_id = task[0]
        link = re.fullmatch(rf"\[{task_id}\b[^\]]*\]\((.+)\)", cell, re.ASCII)
        target = local_path(destination(link[1])) if link else None
        if not target or root / "docs" / target != known.get(task_id):
            errors.append(f"{name}:{number}: expected link to task {task_id}")
        if task_id in listed:
            errors.append(f"{name}:{number}: duplicate open task {task_id}")
        listed[task_id] = section
    for task_id, path in known.items():
        try:
            status = record_status(path.read_text(encoding="utf-8"))
        except (OSError, UnicodeError):
            continue  # check() reports unreadable files separately.
        state = re.match(r"[a-z_]+", status or "")
        if not state:
            continue
        expected = OPEN_SECTIONS.get(state[0])
        if expected and task_id not in listed:
            errors.append(f"{name}: {task_id} missing from open tasks")
        elif task_id in listed and not expected:
            errors.append(f"{name}: {task_id} is {state[0]} but still listed as open")
        elif expected and listed.get(task_id) != expected:
            errors.append(f"{name}: {task_id} belongs under {expected}")
    return errors


def workflow_errors(root, name, document):
    """Rules from docs/workflow.md that can be checked mechanically."""
    errors = []
    if name.startswith("docs/tasks/"):
        status = record_status(document)
        word = re.match(r"[a-z_]+", status or "")
        if not word or word[0] not in TASK_STATES:
            errors.append(f"{name}: task status must start with one of "
                          f"{', '.join(TASK_STATES)} (got {status!r})")
        elif word[0] == "done":
            for number, line in prose_lines(document):
                if re.match(r"^\s*(?:[-*+]|\d+[.)])\s+\[ \](?:\s|$)", line):
                    errors.append(f"{name}:{number}: unchecked item in done task")
            linked = [
                target for _, target in relative_links(document)
                if (local := local_path(target)) and "evidence/" in local
                and (root / name).parent.joinpath(local).is_file()
            ]
            if not linked:
                errors.append(f"{name}: a done task must link an existing docs/evidence/ file")
    elif name.startswith("docs/decisions/"):
        status = record_status(document)
        if not status or not any(word in status for word in DECISION_STATES):
            errors.append(f"{name}: decision status must contain one of "
                          f"{', '.join(DECISION_STATES)} (got {status!r})")
        elif SUPERSEDED.search(status):
            errors.extend(supersession_errors(root, name, status))
    elif name.startswith("docs/evidence/"):
        if not any(w in document for w in RESULT_WORDS):
            errors.append(f"{name}: evidence must record PASS, FAIL or NOT RUN")
        if not EVIDENCE_LIMITS.search(document):
            errors.append(f"{name}: evidence needs a heading naming its limits "
                          "(限制, 不证明, 未覆盖 or 边界)")
    if not name.startswith("scripts/"):
        for number, line in prose_lines(document):
            if PERSONAL_PATH.search(line):
                errors.append(f"{name}:{number}: personal or absolute home path")
    if name == "docs/status.md":
        errors.extend(status_errors(root, name, document))
    return errors


def check(root):
    errors, markdown_count, json_count = [], 0, 0
    headings, fragments = {}, []
    for name in REQUIRED:
        if not (root / name).is_file():
            errors.append(f"{name}: required document is missing")
    for path in source_files(root):
        name = path.relative_to(root).as_posix()
        try:
            document = path.read_text(encoding="utf-8")
        except (OSError, UnicodeError) as error:
            errors.append(f"{name}: cannot read UTF-8 text ({error})")
            continue
        if log_source(name) and name not in LOG_ADAPTERS:
            match = log_access(document)
            if match:
                line = document.count('\n', 0, match.start()) + 1
                errors.append(f"{name}:{line}: direct HiLog access outside logging adapters")
        if state_source(name):
            errors.extend(state_errors(name, document))
        if path.suffix.lower() not in {".md", ".json"}:
            continue
        if path.suffix.lower() == ".json":
            json_count += 1
            try:
                json.loads(document, parse_constant=reject_constant)
            except (ValueError, RecursionError) as error:
                errors.append(f"{name}: invalid JSON ({error})")
            continue
        markdown_count += 1
        headings[path.resolve()] = heading_ids(document)
        if not document.endswith("\n"):
            errors.append(f"{name}: document must end with a newline")
        errors.extend(workflow_errors(root, name, document))
        for number, line in enumerate(document.splitlines(), 1):
            if CONFLICT.fullmatch(line):
                errors.append(f"{name}:{number}: merge conflict marker")
        for number, target in relative_links(document):
            try:
                relative = local_path(target)
                if relative and not (path.parent / relative).exists():
                    errors.append(f"{name}:{number}: missing local link target: {target}")
                elif target and "#" in target and (relative or target.startswith("#")):
                    fragment = unquote(target.split("#", 1)[1])
                    linked = (path.parent / relative).resolve() if relative else path.resolve()
                    if re.fullmatch(r"L\d+(?:-L?\d+)?", fragment):
                        if not name.startswith(("docs/reviews/", "docs/evidence/")):
                            errors.append(f"{name}:{number}: use a symbol instead of a local line link: {target}")
                    elif fragment and linked.suffix.lower() == ".md":
                        fragments.append((linked, fragment, f"{name}:{number}", target))
            except (OSError, ValueError) as error:
                errors.append(f"{name}:{number}: invalid local link ({error})")
    for linked, fragment, source, target in fragments:
        if linked in headings and fragment not in headings[linked]:
            errors.append(f"{source}: missing Markdown heading: {target}")
    for error in errors:
        print("ERROR " + error, file=sys.stderr)
    print(f"{'FAIL' if errors else 'PASS'}: {markdown_count} Markdown files, "
          f"{json_count} JSON files, {len(errors)} errors.")
    print("Scope: documentation, JSON syntax, ArkUI state tokens and HiLog access; no HarmonyOS build or device validation.")
    return 1 if errors else 0


def main():
    parser = argparse.ArgumentParser(
        description="Read-only project checks: required documents, Markdown local "
        "link destinations/newlines/conflict markers, strict JSON syntax, ArkUI state tokens and HiLog access.",
        epilog="Skips generated/dependency directories, symlinks, Markdown code "
        "blocks/spans, external URLs, absolute paths. Checks local ATX headings. Does not fetch "
        "remote URLs, build native code or modify files.",
    )
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parent.parent,
                        help="repository directory (default: parent of scripts/)")
    args = parser.parse_args()
    root = args.root.resolve()
    if not root.is_dir():
        parser.error("--root must be an existing directory")
    return check(root)


if __name__ == "__main__":
    sys.exit(main())
