"""Run DevEco locally, including external HAR sources outside the project root."""
from collections import Counter
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
APP = ROOT / 'apps/harmony'
PROBE = 'LintProbe.ets'
RULE = '@performance/avoid-overusing-custom-component-check'


def validate(report, probe=None):
    summary, issues = report['summary'], report['issues']
    counts = Counter(item['severity'] for item in issues)
    # Clean files need not appear in issues. Count the control before filtering it out.
    diagnosed = {Path(item['file']).resolve() for item in issues}
    if (summary['filesChecked'] < max(1, len(diagnosed)) or summary['issues'] != len(issues)
            or set(counts) - {'Warning', 'Suggestion', 'Error'}
            or any(summary[key] != counts[level] for key, level in
                   [('errors', 'Error'), ('warnings', 'Warning'), ('suggestions', 'Suggestion')])):
        raise ValueError('Empty scan or inconsistent DevEco report')
    if probe:
        control = [i for i in issues if Path(i['file']).resolve() == probe.resolve()]
        if len(control) != 1 or control[0]['rule'] != RULE or control[0]['severity'] != 'Warning':
            raise ValueError('External HAR lint control missing or unexpected')
        issues = [i for i in issues if i not in control]
    return issues


def scan(cli, project, output, probe=None):
    result = subprocess.run([cli, 'check', 'lint', '--format', 'json', '--output-path', str(output)],
                            cwd=project, timeout=180)
    issues = validate(json.loads(output.read_bytes()), probe)
    for item in issues:
        print(f"{item['file']}:{item['line']}:{item['column']} {item['severity']} "
              f"{item['rule']} {item['message']}")
    return result.returncode == 0 and not any(i['severity'] == 'Error' for i in issues)


def stage_external(project):
    # DevEco ignores build/ even when it contains the project root. Use OS temporary storage.
    target = project / 'entry/src/main/ets'
    target.mkdir(parents=True)
    for name in ('code-linter.json5', 'oh-package.json5', 'hvigorfile.ts', 'entry/build-profile.json5',
                 'entry/oh-package.json5', 'entry/src/main/module.json5', 'entry/hvigorfile.ts'):
        shutil.copyfile(APP / name, project / name)
    # Never copy local signing material.
    product = dict(name='default', targetSdkVersion='26.0.0', compatibleSdkVersion='26.0.0', runtimeOS='HarmonyOS')
    (project / 'build-profile.json5').write_text(json.dumps({
        'app': {'products': [product]}, 'modules': [{'name': 'entry', 'srcPath': './entry'}]}))
    sources = subprocess.check_output(['git', 'ls-files', '-z', '--cached', '--others', '--exclude-standard',
                                       '--', 'modules/*.ets'], cwd=ROOT, text=True)
    files = [ROOT / f for f in sources.split('\0') if f and (ROOT / f).is_file()]
    if not files:
        raise ValueError('No external ArkTS inputs')
    for source in files:
        dest = target / source.relative_to(ROOT / 'modules')
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, dest)
    print(f'External ArkTS inputs: {len(files)} plus one expected control warning', flush=True)
    probe = target / files[0].relative_to(ROOT / "modules").parent / PROBE
    if probe.exists():
        raise ValueError("Lint control conflicts with an input")
    probe.write_text('@Component\nexport struct LintProbe {\n value: number = 0;\n'
                     ' build() { Text(this.value.toString()) }\n}\n')
    return probe


def main():
    cli = shutil.which('devecocli')
    if not cli:
        print('NOT RUN: devecocli not found', file=sys.stderr)
        return 2
    try:
        with tempfile.TemporaryDirectory(prefix='pp-lint-') as tmp:
            root = Path(tmp).resolve()
            app_ok = scan(cli, APP, root / 'app.json')
            project = root / 'external'
            probe = stage_external(project)
            external_ok = scan(cli, project, root / 'external.json', probe)
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError) as error:
        print('FAIL: DevEco lint', error, file=sys.stderr)
        return 1
    print('PASS' if app_ok and external_ok else 'FAIL', 'DevEco lint')
    return 0 if app_ok and external_ok else 1


if __name__ == '__main__':
    sys.exit(main())
