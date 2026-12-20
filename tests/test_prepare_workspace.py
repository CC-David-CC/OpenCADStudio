"""Exercise the WebOS-only post-build hook with a small Trunk staging tree."""

import base64
import hashlib
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
LOGO = (ROOT / "assets/logo.svg").read_bytes()
EMPTY = "sha384-OLBgp1GsljhM2TJ+sbHjaiH9txEUvgdDTAzHv2P24donTt6/529l+9Ua0vFImLlb"
ACTUAL = "sha384-" + base64.b64encode(hashlib.sha384(LOGO).digest()).decode("ascii")
ICON = '<link rel="icon" href="./logo.svg" integrity="{}"/>'
UNRELATED = f'<link rel="modulepreload" href="./module.js" integrity="{EMPTY}"/>'


class WorkspaceIconTests(unittest.TestCase):
    def run_hook(self, icon, logo=LOGO, *, reject=False):
        with tempfile.TemporaryDirectory() as tmp:
            stage = Path(tmp)
            if logo is not None:
                (stage / "logo.svg").write_bytes(logo)
            index = stage / "index.html"
            index.write_text(
                f"<head>{icon}{UNRELATED}</head>"
                '<script>init({module_or_path:"./main.wasm"}); /* TrunkApplicationStarted */</script>'
                '<script>fetch("locale-labels.json");</script>',
                encoding="utf-8",
            )
            (stage / "main.wasm").write_bytes(b"main")
            (stage / "worker_pkg").mkdir()
            (stage / "worker_pkg/ocs_web_worker_bg.wasm").write_bytes(b"worker")
            (stage / "ocs-parse-worker.js").write_bytes(b"const ready = init();")

            def snapshot():
                return {p: p.read_bytes() for p in stage.rglob("*") if p.is_file()}

            before = snapshot()
            run = subprocess.run(
                [sys.executable, "-I", ROOT / "web/prepare-workspace.py"],
                cwd=stage,
                env={"TRUNK_STAGING_DIR": tmp},
                capture_output=True,
                timeout=10,
            )
            if reject:
                self.assertNotEqual(run.returncode, 0)
                self.assertIn(b"logo", run.stderr.lower())
                self.assertEqual(snapshot(), before)
                return
            self.assertEqual(run.returncode, 0, run.stderr)
            self.assertEqual((stage / "logo.svg").read_bytes(), LOGO)
            self.assertEqual(
                index.read_text(encoding="utf-8"),
                f"<head>{ICON.format(ACTUAL)}{UNRELATED}</head>"
                '<script type="module" src="./workspace-start.mjs"></script>'
                '<script type="module" src="./workspace-splash.mjs"></script>',
            )

    def test_verified_integrity_is_preserved(self):
        self.run_hook(ICON.format(ACTUAL))

    def test_only_empty_icon_digest_is_repaired(self):
        self.run_hook(ICON.format(EMPTY))

    def test_missing_empty_or_altered_logo_stops_before_packaging(self):
        for logo in (None, b"", LOGO + b" "):
            for digest in (ACTUAL, EMPTY):
                with self.subTest(logo=bool(logo), digest=digest):
                    self.run_hook(ICON.format(digest), logo, reject=True)

    def test_unknown_missing_or_ambiguous_tag_stops_before_packaging(self):
        good, race = ICON.format(ACTUAL), ICON.format(EMPTY)
        for tag in (
            "",
            ICON.format("sha384-" + "A" * 64),
            '<link rel="icon" href="./logo.svg"/>',
            race.replace("./logo.svg", "./other.svg"),
            good + good,
            race + good,
            race + race,
            race + "<LINK HREF='other.svg' REL='shortcut icon'>",
            f"<!--{race}-->",
        ):
            with self.subTest(tag=tag):
                self.run_hook(tag, reject=True)


if __name__ == "__main__":
    unittest.main()
