"""Calibrated offline visual controls. No device or image tool required."""
from pathlib import Path
import struct
import tempfile
import unittest

from visual import REGIONS, regions, verdict


class VisualTest(unittest.TestCase):
    def setUp(self):
        self.report = dict(gapsMs=[100] * 11, delta={key: [0] * 12 for key in REGIONS})

    def test_stable(self):
        self.assertEqual(verdict(self.report), 'passed')

    def test_partial_crops_are_rejected_before_resizing(self):
        with tempfile.TemporaryDirectory() as directory:
            frame = Path(directory) / 'screen.png'
            frame.write_bytes(b'\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR' + struct.pack('>II', 100, 80))
            for right, bottom in ((101, 80), (100, 81)):
                with self.subTest(right=right, bottom=bottom):
                    area = dict(left=20, top=10, right=right, bottom=bottom)
                    with self.assertRaisesRegex(ValueError, 'Invalid control bounds'):
                        regions(frame, [area])

    def test_historical_opacity_regression_in_any_region(self):
        for name, magnitude in zip(REGIONS, (6.999, 8.679, 4.059)):
            with self.subTest(name=name):
                self.report['delta'][name][4:9] = [magnitude] * 5
                self.assertEqual(verdict(self.report), 'pending control changed: ' + name)
                self.report['delta'][name] = [0] * 12

    def test_tablet_profile_change_outweighs_an_isolated_power_outlier(self):
        self.report['delta']['power'][3] = 3
        self.report['delta']['profile'][4:9] = [1.946] * 5
        self.assertEqual(verdict(self.report), 'pending control changed: profile')

    def test_isolated_outlier_needs_review(self):
        self.report['delta']['power'][5] = 4
        self.assertEqual(verdict(self.report), 'ambiguous transition')

    def test_missing_samples_and_unstable_baseline_never_pass(self):
        for gap in (0, -1, 300):
            self.report['gapsMs'][3] = gap
            self.assertEqual(verdict(self.report), 'insufficient sampling')
        self.report['gapsMs'][3] = 100
        self.report['delta']['profile'][1] = 0.75
        self.assertEqual(verdict(self.report), 'unstable baseline')
