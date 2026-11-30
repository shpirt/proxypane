"""Stable case evidence for directed mutants; never accept a bare exit 1."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

BUILD_CASE = 'backup Extension accepted'
BUILD_METHOD = 'scripts.tests.test_build_app.Package.test_module_config'


def classify_outcome(stage, returncode, name, witnessed=False):
    if returncode == 124:
        reason = 'timed out'
    elif returncode == 3 or (stage == 'compile' and returncode == 1):
        reason = 'compile error'
    elif stage == 'test' and returncode == 0:
        reason = 'survived'
    elif stage == 'test' and returncode == 1:
        if witnessed:
            return True, f'PASS: mutation rejected: {name}'
        reason = 'failed outside its expected assertion'
    else:
        reason = f'runner error (exit {returncode})'
    return False, f'FAIL: mutation {reason}: {name}'


def matches_case(evidence, name, target, suite_dir):
    if not isinstance(evidence, dict) or evidence.get('test') != target:
        return False
    if target == 'build':
        return evidence.get('case') == name == BUILD_CASE
    line = evidence.get('line')
    if type(line) is not int or line < 1:
        return False
    source = (suite_dir / target).read_text(encoding='utf-8').splitlines()
    if line > len(source):
        return False
    # IDs travel with their statements across insertions/refactors. Only this
    # assertion's case can reject the mutant, not another failure in the file.
    _, marker, ids = source[line - 1].partition('// rejects: ')
    return bool(marker) and name in ids.strip().split(' | ')


def check_target(root, command, timeout, name, target, suite_dir):
    with tempfile.TemporaryDirectory(prefix='pp-mutation-witness-') as work:
        witness = Path(work) / 'witness.json'
        env = dict(os.environ, PP_MUTATION_WITNESS=str(witness))
        try:
            result = subprocess.run(command, cwd=root, env=env, capture_output=True, timeout=timeout)
        except subprocess.TimeoutExpired:
            return classify_outcome('test', 124, name)
        except OSError as error:
            return False, f'FAIL: mutation runner error: {name} ({error})'
        matched = False
        if result.returncode == 1 and witness.is_file():
            try:
                matched = matches_case(json.loads(witness.read_bytes()), name, target, suite_dir)
            except (OSError, ValueError):
                pass  # Invalid evidence is never a match.
        ok, message = classify_outcome('test', result.returncode, name, matched)
        if not ok and result.returncode not in (0, 124):
            message += '\n' + (result.stdout + result.stderr).decode(errors='replace')[-1400:]
        return ok, message


def build_control():
    # Only the backup-Extension subtest is a witness, not arbitrary unittest
    # assertion/import/setup failures in this module (all normally exit 1).
    sys.path.insert(0, str(Path.cwd()))
    suite = unittest.defaultTestLoader.loadTestsFromName(BUILD_METHOD)
    result = unittest.TextTestRunner().run(suite)
    witness = os.environ.get('PP_MUTATION_WITNESS')
    if (witness and result.testsRun == 1 and not result.errors and not result.skipped
            and len(result.failures) == 1 and result.failures[0][0].id() == BUILD_METHOD + ' [backup Extension]'):
        Path(witness).write_text(json.dumps({'test': 'build', 'case': BUILD_CASE}))
    return int(not result.wasSuccessful())


if __name__ == '__main__':
    sys.exit(build_control())
