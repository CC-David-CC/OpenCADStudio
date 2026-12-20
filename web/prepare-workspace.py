"""Prepare the existing Trunk app for WebOS's same-origin iframe."""

import base64
import gzip
import hashlib
import os
import re
import shutil
from html.parser import HTMLParser
from pathlib import Path


staging = Path(os.environ["TRUNK_STAGING_DIR"])
index = staging / "index.html"


def checked_logo(markup):
    # With filehash=false, Trunk's icon and copy-file jobs write the same
    # path. The icon job can hash the empty file during the other write.
    source = (Path(__file__).resolve().parents[1] / "assets/logo.svg").read_bytes()
    logo = staging / "logo.svg"
    if not source or logo.is_symlink() or not logo.is_file() or logo.read_bytes() != source:
        raise SystemExit("Staged logo.svg does not match assets/logo.svg.")

    def tag(data):
        digest = base64.b64encode(hashlib.sha384(data).digest()).decode("ascii")
        return f'<link rel="icon" href="./logo.svg" integrity="sha384-{digest}"/>'

    icons = []

    class IconLinks(HTMLParser):
        def handle_starttag(self, name, attrs):
            if name == "link" and any(
                (key == "rel" and "icon" in (value or "").lower().split())
                or (key == "href" and value == "./logo.svg")
                for key, value in attrs
            ):
                icons.append(self.get_starttag_text())

    parser = IconLinks()
    parser.feed(markup)
    parser.close()
    actual = tag(source)
    if len(icons) != 1 or icons[0] not in (actual, tag(b"")) or markup.count(icons[0]) != 1:
        raise SystemExit("Expected one verified local logo.svg icon link.")
    return markup.replace(icons[0], actual, 1)


markup = checked_logo(index.read_text(encoding="utf-8"))
scripts = re.compile(r"<script\b([^>]*)>(.*?)</script>", re.DOTALL)
module = ""
splash = ""


def prepare_script(match):
    global module, splash
    attributes, source = match.groups()
    if "TrunkApplicationStarted" in source:
        module = source
        return '<script type="module" src="./workspace-start.mjs"></script>'
    if "locale-labels.json" in source:
        splash = source
        return '<script type="module" src="./workspace-splash.mjs"></script>'
    if (
        "navigator.serviceWorker" in source
        or "openaec-analytics-loader" in attributes
        or 'src="ocs-control.js"' in attributes
    ):
        return ""
    return match[0]


markup = scripts.sub(prepare_script, markup)
if not module or not splash:
    raise SystemExit("Trunk did not generate the expected app and splash scripts.")


def compress(path):
    packed = path.with_suffix(".wasm.gz")
    with path.open("rb") as raw, packed.open("wb") as output:
        with gzip.GzipFile(filename="", mode="wb", fileobj=output, mtime=0) as stream:
            shutil.copyfileobj(raw, stream)
    with packed.open("rb") as output:
        digest = hashlib.file_digest(output, "sha384").digest()
    path.unlink()
    return "sha384-" + base64.b64encode(digest).decode("ascii")


wasm = re.search(r"""module_or_path:\s*['"](\./[^'"]+\.wasm)['"]""", module)
if wasm is None:
    raise SystemExit("Trunk did not generate the expected WASM path.")
main_integrity = compress(staging / wasm[1])
worker_wasm = "worker_pkg/ocs_web_worker_bg.wasm"
worker_integrity = compress(staging / worker_wasm)
main_argument = f'await workspaceWasm("{wasm[1]}.gz", "{main_integrity}")'
module = 'import { workspaceWasm } from "./workspace-wasm.mjs";\n' + module.replace(
    wasm[0], "module_or_path: " + main_argument, 1
)

worker_path = staging / "ocs-parse-worker.js"
worker_script = worker_path.read_text(encoding="utf-8")
worker_start = re.search(r"const ready = init\(.*?\);", worker_script, re.DOTALL)
if worker_start is None:
    raise SystemExit("The drawing worker did not contain its expected WASM initialization.")
worker_argument = f'workspaceWasm("./{worker_wasm}.gz", "{worker_integrity}")'
worker_path.write_text(
    'import { workspaceWasm } from "./workspace-wasm.mjs";\n'
    + worker_script.replace(
        worker_start[0],
        f"const ready = {worker_argument}.then(module_or_path => init({{module_or_path}}));",
        1,
    ),
    encoding="utf-8",
)
shutil.copyfile(Path(__file__).with_name("workspace-wasm.mjs"), staging / "workspace-wasm.mjs")

markup = re.sub(r'<link\s+rel="manifest"\s+href="app\.webmanifest"\s*/?>', "", markup)
markup = re.sub(r'<link\b[^>]*type="application/wasm"[^>]*>', "", markup)
index.write_text(markup, encoding="utf-8")
(staging / "workspace-start.mjs").write_text(module, encoding="utf-8")
(staging / "workspace-splash.mjs").write_text(splash, encoding="utf-8")
# The standalone site generates these feeds and video thumbnails in CI.
# Keep this package self-contained and retain the app's built-in credits.
for name in ("supporters.json", "videos.json"):
    (staging / name).write_text("[]\n", encoding="utf-8")
for name in ("sw.js", "app.webmanifest", "ocs-control.js"):
    (staging / name).unlink(missing_ok=True)
