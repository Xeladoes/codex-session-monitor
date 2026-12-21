"""功能：临时目录验收安装、备份、恢复和拒绝条件。使用：python3 -m unittest discover -s tests。"""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import asar
import monitor


class InstallTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.target = self.root / 'resources/app.asar'
        self.target.parent.mkdir()
        self.target.write_bytes(b'original')
        self.old = self.root / 'original.asar'
        self.old.write_bytes(b'original')
        self.new = self.root / 'patched.asar'
        self.new.write_bytes(b'candidate')
        self.a, self.b = map(asar.sha256_file, (self.old, self.new))

    def install(self):
        monitor.replace(self.target, self.new, self.a, self.b)

    def test_roundtrip(self):
        self.install()
        self.assertEqual(self.target.read_bytes(), self.new.read_bytes())
        monitor.replace(self.target, self.old, self.b, self.a)
        self.assertEqual(self.target.read_bytes(), self.old.read_bytes())

    def test_running_or_changed(self):
        with patch.object(monitor, 'ensure_closed', side_effect=asar.PatchError('running')):
            self.assertRaises(asar.PatchError, self.install)
        self.new.write_bytes(b'wrong')
        self.assertRaises(asar.PatchError, self.install)
        self.assertEqual(self.target.read_bytes(), b'original')
        self.target.write_bytes(b'updated')
        self.assertRaises(asar.PatchError, self.install)
        self.assertEqual(self.target.read_bytes(), b'updated')

    def test_symlink(self):
        link = self.root / 'link'
        link.symlink_to(self.old)
        self.assertRaises(asar.PatchError, monitor.require_hash, link, self.a)

    def test_anchors_and_double_patch(self):
        self.assertRaises(asar.PatchError, asar.patch_bridge, b'not this build')
        self.assertRaises(asar.PatchError, asar.patch_html, b'</body></body>')
        once = asar.patch_html(b'<body></body>')
        self.assertRaises(asar.PatchError, asar.patch_html, once)

    def test_bundle(self):
        monitor.require_hash(monitor.BUNDLE, asar.BUNDLE_SHA256)
