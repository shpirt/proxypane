"""Each workflow rule in scripts/check.py must reject an invalid input."""

import contextlib
import io
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import check  # noqa: E402


class WorkflowRules(unittest.TestCase):
    def run_check(self, files):
        """Return (exit code, stderr) for a repo made of `files`, plus the required set."""
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for name in check.REQUIRED:
                self.write(root, name, "# stub\n")
            for name, text in files.items():
                self.write(root, name, text)
            err = io.StringIO()
            with contextlib.redirect_stderr(err), contextlib.redirect_stdout(io.StringIO()):
                code = check.check(root)
            return code, err.getvalue()

    @staticmethod
    def write(root, name, text):
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")

    def assertRejected(self, files, message):
        code, err = self.run_check(files)
        self.assertEqual(code, 1, err)
        self.assertIn(message, err)

    def assertAccepted(self, files):
        code, err = self.run_check(files)
        self.assertEqual(code, 0, err)

    def test_hilog_boundary(self):
        direct = "import { hilog } from '@kit.PerformanceAnalysisKit';"
        for name, source in (
            ('apps/harmony/entry/src/main/ets/Home.ets', direct),
            ('modules/profile-store/harmony/HarmonyStore.ets',
             "import {\n  hilog as log\n} from '@kit.PerformanceAnalysisKit';"),
            ('apps/harmony/vpn/Other.ts', "import log from '@ohos.hilog';"),
            ('modules/other/Logger.ets', 'const sink = kit.hilog; sink.warn(0, "sample", "sample");'),
            ('modules/other/Log.ets', "kit['hilog'].warn(0, 'sample', 'sample');"),
            ('modules/other/Import.ts', "import /* adapter */ { hilog as L } from '@kit.PerformanceAnalysisKit';"),
            ('modules/other/StoreLog.ets', 'hilog.warn(0, "test", "test");'),
            ('modules/contract/Logger.ts', "export { hilog as logger } from '@kit.PerformanceAnalysisKit';"),
            ('apps/harmony/entry/src/main/ets/Example.ets', 'kit.hilog.info(0, "sample", "sample");'),
        ):
            with self.subTest(name=name):
                self.assertRejected({name: source}, 'direct HiLog')
        self.assertAccepted({
            'apps/harmony/vpn/HarmonyLog.ets': direct,
            'modules/profile-store/harmony/StoreLog.ets': direct,
            'modules/contract/Example.ts': "// hilog.info()\n/* hilog.warn() */ const message = 'hilog.info';",
            'modules/contract/Events.ts': "import { hiAppEvent } from '@kit.PerformanceAnalysisKit';",
            'spikes/hilog/Probe.ets': direct,
        })

    def test_v1_in_each_source_set(self):
        for name, code in (
            ('apps/harmony/entry/src/main/ets/Page.ets', '@Component\nstruct Page {}'),
            ('apps/harmony/entry/src/ohosTest/ets/Test.ets', '@Watch("update") @State count: number'),
            ('apps/harmony/entry/src/main/ets/Item.ets', '@Track item: string'),
            ('tests/ui/hold.ets', 'AppStorage.get<boolean>("test")'),
            ('tests/ui/pages.py', """replace(index, anchor, "PersistentStorage.persistProp('key', 0)")"""),
        ):
            with self.subTest(name=name):
                self.assertRejected({name: code}, 'V1 state')

    def test_only_fixed_import_allowed(self):
        self.assertAccepted({check.PREFERENCES: check.LEGACY_IMPORT})
        for text in (check.LEGACY_IMPORT.replace('appLanguage', 'otherKey'),
                     check.LEGACY_IMPORT + "\nAppStorage.set('appLanguage', 'en');"):
            self.assertRejected({check.PREFERENCES: text}, 'V1 state')
        self.assertRejected({'tests/ui/copy.ets': check.LEGACY_IMPORT}, 'V1 state')

    def test_v2_and_historical_probes(self):
        self.assertAccepted({'apps/harmony/entry/src/main/ets/Page.ets':
                             '@ComponentV2 @ObservedV2 @ReusableV2 AppStorageV2 PersistenceV2',
                             'spikes/probe/Page.ets': '@Component @State'})

    def test_baseline_passes(self):
        self.assertAccepted({})

    def test_required_documents_must_exist(self):
        for name in ("docs/workflow.md", "docs/templates/experiment.md"):
            with tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                for required in check.REQUIRED:
                    if required != name:
                        self.write(root, required, "# stub\n")
                err = io.StringIO()
                with contextlib.redirect_stderr(err), contextlib.redirect_stdout(io.StringIO()):
                    code = check.check(root)
                self.assertEqual(code, 1, err.getvalue())
                self.assertIn(f"{name}: required document is missing", err.getvalue())

    def test_task_status_enum(self):
        self.assertRejected({"docs/tasks/M1-001-x.md": "# T\n- 状态：finished\n"}, "task status")
        self.assertRejected({"docs/tasks/M1-001-x.md": "# T\n"}, "task status")
        self.assertAccepted({"docs/tasks/M1-001-x.md": "# T\n- 状态：in_progress（说明）\n",
                             "docs/status.md": "| [M1-001 X](tasks/M1-001-x.md) | next |\n"})

    def test_done_task_needs_existing_evidence(self):
        task = "# T\n- 状态：done\n"
        self.assertRejected({"docs/tasks/M1-001-x.md": task}, "done task must link")
        self.assertRejected(
            {"docs/tasks/M1-001-x.md": task + "[e](../evidence/gone.md)\n"}, "missing local link")
        self.assertAccepted({
            "docs/tasks/M1-001-x.md": task + "[e](../evidence/e.md)\n",
            "docs/evidence/e.md": "# E\nPASS\n## 结果与限制\n",
        })

    def test_decision_status_enum(self):
        self.assertRejected({"docs/decisions/0009-x.md": "# D\n- 状态：maybe\n"}, "decision status")
        self.assertAccepted({"docs/decisions/0009-x.md": "# D\n- 状态：accepted（范围）\n"})

    def test_evidence_needs_result_word(self):
        self.assertRejected({"docs/evidence/e.md": "# E\nworked fine\n## 限制\n"}, "PASS, FAIL or NOT RUN")
        self.assertAccepted({"docs/evidence/e.md": "# E\n结果 NOT RUN：无设备\n## 限制\n"})

    def test_evidence_needs_limits_heading(self):
        self.assertRejected({"docs/evidence/e.md": "# E\nPASS\n正文提到限制但不是标题\n"},
                            "heading naming its limits")
        for heading in ("## 结果与限制", "## 本证据不证明", "### 尚未未覆盖项", "## 复现与审查边界"):
            self.assertAccepted({"docs/evidence/e.md": f"# E\nPASS\n{heading}\n"})

    def test_superseded_decision_needs_two_way_links(self):
        old, new = "docs/decisions/0001-old.md", "docs/decisions/0002-new.md"
        no_link = "# D\n- 状态：superseded\n"
        self.assertRejected({old: no_link}, "must link the decision that replaces it")
        linked = "# D\n- 状态：superseded，由 [ADR 2](0002-new.md) 替代\n"
        self.assertRejected({old: linked, new: "# D\n- 状态：accepted\n"}, "does not link back")
        self.assertAccepted({old: linked, new: "# D\n- 状态：accepted\n替代 [ADR 1](0001-old.md)\n"})
        self.assertAccepted({"docs/decisions/0003-plain.md": "# D\n- 状态：accepted\n"})

    def test_personal_paths_rejected_outside_code(self):
        for path in ("/Users/alice/work", "/home/bob/x", "C:\\Users\\carol\\x"):
            self.assertRejected({"docs/note.md": f"see {path}\n"}, "personal or absolute home path")
        self.assertAccepted({"docs/note.md": "see `/Users/alice/work` and\n```\n/home/bob\n```\n"})

    def test_open_task_list_tracks_top_level_tasks_only(self):
        path = "docs/tasks/M1-001-x.md"
        row = "| [M1-001 X](tasks/M1-001-x.md#scope) | next |\n"
        for state in ("in_progress", "blocked"):
            task = f"- 状态：{state}\n"
            self.assertRejected({path: task, "docs/status.md": "M1-001\n"}, "missing from open")
            self.assertAccepted({path: task, "docs/status.md": row,
                                 "docs/tasks/M1-001/sub.md": task})
        files = {path: "- 状态：done\n[e](../evidence/e.md)\n",
                 "docs/evidence/e.md": "PASS\n## 限制\n"}
        self.assertRejected({**files, "docs/status.md": row}, "done but still listed")
        self.assertAccepted({**files, "docs/status.md": "- [M1-001](tasks/M1-001-x.md)\n"})

    def test_open_task_link_must_match_id(self):
        files = {"docs/tasks/M1-001-x.md": "- 状态：in_progress\n",
                 "docs/tasks/M1-002-y.md": "- 状态：ready\n"}
        for suffix in ("", "(tasks/M1-001-x.md", "(tasks/M1-002-y.md)"):
            row = f"| [M1-001 X]{suffix} | [related](tasks/M1-001-x.md) |\n"
            self.assertRejected({**files, "docs/status.md": row}, "expected link to task M1-001")

    def test_status_task_ids_must_exist(self):
        self.assertRejected({"docs/status.md": "下一步 M1-009\n"}, "M1-009 has no file")
        self.assertAccepted({"docs/status.md": "下一步 M1-001\n",
                             "docs/tasks/M1-001-x.md": "# T\n- 状态：ready\n"})


if __name__ == "__main__":
    unittest.main()
