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


def zero_summary(summary):
    values = [summary[key] for key in ('filesChecked', 'issues', 'errors', 'warnings', 'suggestions')]
    if any(type(value) is not int or value < 0 for value in values):
        raise ValueError('DevEco counts must be non-negative integers')
    return not any(values)


def validate(report, probe=None, project=APP):
    summary, issues = report['summary'], report['issues']
    counts = Counter(item['severity'] for item in issues)
    # Clean files need not appear in issues. Count the control before filtering it out.
    diagnosed = {(Path(project) / item['file']).resolve() for item in issues}
    if (zero_summary(summary) or summary['filesChecked'] < len(diagnosed)
            or summary['issues'] != len(issues)
            or set(counts) - {'Warning', 'Suggestion', 'Error'}
            or any(summary[key] != counts[level] for key, level in
                   [('errors', 'Error'), ('warnings', 'Warning'), ('suggestions', 'Suggestion')])):
        raise ValueError('Empty scan or inconsistent DevEco report')
    if probe:
        control = [i for i in issues if (Path(project) / i['file']).resolve() == (Path(project) / probe).resolve()]
        if len(control) != 1 or control[0]['rule'] != RULE or control[0]['severity'] != 'Warning':
            raise ValueError('ArkTS lint control missing or unexpected')
        issues = [i for i in issues if i not in control]
    return issues


def scan(cli, project, output, probe=None):
    result = subprocess.run([cli, 'check', 'lint', '--format', 'json', '--output-path', str(output)],
                            cwd=project, timeout=180)
    report = json.loads(output.read_bytes())
    # CLI 1.3.1 reports zero files for both a clean project and a skipped scan.
    # Only retry an internally consistent clean result, never a failed command.
    if (probe is None and result.returncode == 0 and report['issues'] == []
            and zero_summary(report['summary'])):
        copy = output.parent / 'clean-check'
        control = stage_clean_check(copy)
        return scan(cli, copy, output.with_name('verified.json'), control)
    issues = validate(report, probe, project)
    for item in issues:
        print(f"{item['file']}:{item['line']}:{item['column']} {item['severity']} "
              f"{item['rule']} {item['message']}")
    return result.returncode == 0 and not any(i['severity'] == 'Error' for i in issues)


def sources_under(folder):
    names = subprocess.check_output(['git', 'ls-files', '-z', '--cached', '--others', '--exclude-standard',
                                     '--', '*.ets'], cwd=folder, text=True)
    return [folder / f for f in names.split('\0')
            if f and not (folder / f).is_symlink() and (folder / f).is_file()
            and not any(f'/src/{part}/' in '/' + f for part in ('ohosTest', 'test', 'mock'))]


def stage_clean_check(project):
    # Recheck actual inputs with their relative paths, without touching the live project.
    files = sources_under(APP)
    if not files:
        raise ValueError('No project ArkTS inputs')
    stage_metadata(project, vpn=True)
    for source in files:
        dest = project / source.relative_to(APP)
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, dest)
    return add_control(project / files[0].relative_to(APP).parent)


def stage_metadata(project, vpn=False):
    # DevEco ignores build/ even when it contains the project root. Use OS temporary storage.
    target = project / 'entry/src/main/ets'
    target.mkdir(parents=True)
    modules = ['entry', 'vpn'] if vpn else ['entry']
    for name in ('code-linter.json5', 'oh-package.json5', 'hvigorfile.ts'):
        shutil.copyfile(APP / name, project / name)
    for module in modules:
        for name in ('build-profile.json5', 'oh-package.json5', 'src/main/module.json5', 'hvigorfile.ts'):
            dest = project / module / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(APP / module / name, dest)
    # Never copy local signing material.
    product = dict(name='default', targetSdkVersion='26.0.0', compatibleSdkVersion='26.0.0', runtimeOS='HarmonyOS')
    (project / 'build-profile.json5').write_text(json.dumps({
        'app': {'products': [product]}, 'modules': [{'name': m, 'srcPath': './' + m} for m in modules]}))


def stage_external(project):
    stage_metadata(project)
    target = project / 'entry/src/main/ets'
    files = sources_under(ROOT / 'modules')
    if not files:
        raise ValueError('No external ArkTS inputs')
    for source in files:
        dest = target / source.relative_to(ROOT / 'modules')
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, dest)
    print(f'External ArkTS inputs: {len(files)} plus one expected control warning', flush=True)
    return add_control(target / files[0].relative_to(ROOT / 'modules').parent)


def add_control(folder):
    probe = folder / PROBE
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
