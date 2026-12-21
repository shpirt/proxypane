"""DevEco output is evidence only when complete and consistent."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import ark_lint as lint


class ArkLintTests(unittest.TestCase):
    def setUp(self):
        quiet = patch("builtins.print")
        quiet.start()
        self.addCleanup(quiet.stop)
        self.probe = Path(lint.PROBE)
        self.report = dict(summary=dict(filesChecked=1, issues=1, warnings=1, errors=0, suggestions=0),
                           issues=[dict(file=str(self.probe), rule=lint.RULE, severity='Warning')])

    def test_control_must_match_exactly(self):
        self.assertEqual(lint.validate(self.report, self.probe), [])
        with self.assertRaises(ValueError):
            lint.validate(self.report, Path('other.ets'))
        self.report['issues'][0]['rule'] = 'different'
        with self.assertRaises(ValueError):
            lint.validate(self.report, self.probe)

    def test_empty_inconsistent_or_unknown(self):
        for key in ('filesChecked', 'issues', 'warnings'):
            with self.subTest(key=key), self.assertRaises(ValueError):
                lint.validate(dict(self.report, summary=dict(self.report['summary'], **{key: 0})))
        for key, value in [('filesChecked', True), ('filesChecked', 1.5), ('warnings', 1.0), ('errors', False)]:
            with self.subTest(key=key, value=value), self.assertRaises(ValueError):
                lint.validate(dict(self.report, summary=dict(self.report['summary'], **{key: value})))
        self.report['issues'][0]['severity'] = 'Other'
        with self.assertRaises(ValueError):
            lint.validate(self.report)

    def test_file_count_includes_control_before_filtering(self):
        self.report['issues'].append(dict(file='Other.ets', rule=lint.RULE, severity='Warning'))
        self.report['summary'].update(issues=2, warnings=2)
        with self.assertRaises(ValueError):
            lint.validate(self.report, self.probe)
        self.report['summary']['filesChecked'] = 2
        self.assertEqual(lint.validate(self.report, self.probe), self.report['issues'][1:])

    def test_multiple_diagnostics_per_file_and_clean_files(self):
        self.report['issues'].append(dict(self.report['issues'][0], rule='another-rule'))
        self.report['summary'].update(issues=2, warnings=2)
        for checked in (1, 3):
            with self.subTest(filesChecked=checked):
                self.report['summary']['filesChecked'] = checked
                self.assertEqual(lint.validate(self.report), self.report['issues'])

    def test_cli_failure_or_report_error_blocks(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(lint.subprocess, 'run') as run:
            output = Path(tmp) / 'lint.json'
            self.report['issues'][0].update(line=1, column=2, message='fixture')
            output.write_text(json.dumps(self.report))
            run.return_value.returncode = 0
            self.assertTrue(lint.scan('cli', tmp, output))
            run.return_value.returncode = 1
            self.assertFalse(lint.scan('cli', tmp, output))
            run.return_value.returncode = 0
            self.report['summary'].update(errors=1, warnings=0)
            self.report['issues'][0]['severity'] = 'Error'
            output.write_text(json.dumps(self.report))
            self.assertFalse(lint.scan('cli', tmp, output))

    def test_clean_report_requires_a_successful_control(self):
        clean = dict(issues=[], summary=dict(filesChecked=0, issues=0, warnings=0, errors=0, suggestions=0))
        with tempfile.TemporaryDirectory() as tmp, patch.object(lint.subprocess, 'run') as run:
            root = Path(tmp)
            output = root / 'app.json'
            output.write_text(json.dumps(clean))
            verified = root / 'verified.json'
            verified.write_text(json.dumps(self.report))
            run.return_value.returncode = 0
            with patch.object(lint, 'stage_clean_check', return_value=root / 'clean-check' / self.probe) as stage:
                self.assertTrue(lint.scan('cli', root, output))
                self.assertEqual(run.call_count, 2)
                verified.write_text(json.dumps(clean))
                with self.assertRaises(ValueError):
                    lint.scan('cli', root, output)
                stage.reset_mock()
                run.return_value.returncode = 1
                with self.assertRaises(ValueError):
                    lint.scan('cli', root, output)
                stage.assert_not_called()

    def test_staging_rejects_empty_inputs_and_excludes_symlinks(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(lint.subprocess, 'check_output') as names:
            root = Path(tmp)
            source = root / 'File.ets'
            source.touch()
            (root / 'Link.ets').symlink_to(source)
            names.return_value = 'Link.ets\0File.ets\0'
            self.assertEqual(lint.sources_under(root), [source])
            names.return_value = ''
            with self.assertRaises(ValueError):
                lint.stage_clean_check(root / 'copy')

    def test_missing_tool(self):
        with patch.object(lint.shutil, 'which', return_value=None):
            self.assertEqual(lint.main(), 2)
