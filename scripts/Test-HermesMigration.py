"""Exercise the real restore and handshake in an ephemeral directory; emit JSON on success."""
import csv
import hashlib
import json
import os
from email.parser import BytesHeaderParser
from pathlib import Path
import platform
import runpy
import shutil
import subprocess
import sys
import tempfile


def require(condition, reason):
    if not condition:
        raise RuntimeError(reason)


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def snapshot(root):
    entries = {}
    for path in sorted(root.rglob("*")):
        require(not path.is_symlink(), "Unexpected link")
        entries[str(path.relative_to(root))] = "directory" if path.is_dir() else digest(path)
    return entries


def inventory(site):
    packages = []
    for info in sorted(site.glob("*.dist-info")):
        metadata = BytesHeaderParser().parsebytes((info / "METADATA").read_bytes())
        expression = metadata.get("License-Expression")
        classifiers = [item.rsplit(" :: ", 1)[-1] for item in metadata.get_all("Classifier", [])
                       if item.startswith("License :: ") and item != "License :: OSI Approved"]
        license_field = (metadata.get("License") or "").strip()
        declared = expression or " / ".join(classifiers) or (license_field.splitlines() or [""])[0]
        with (info / "RECORD").open(newline="", encoding="utf8") as stream:
            files = [Path(row[0]) for row in csv.reader(stream)]
        require(all(not p.is_absolute() and ".." not in p.parts for p in files), "Unexpected RECORD path")
        notices = [p for p in files if p.name.lower().startswith(("licen", "copying", "notice"))
                   and (p.is_relative_to(info.name) or len(p.parts) == 1)]
        missing = []
        if not declared or declared.upper() == "UNKNOWN" or len(declared) > 100:
            missing.append("license-label")
        if not notices:
            missing.append("license-file")
        for name in metadata.get_all("License-File", []):
            if not any((p == Path(info.name, "licenses", name) or p == Path(info.name, name)) for p in files):
                missing.append("unmatched:" + name)
        packages.append({"name": metadata["Name"], "version": metadata["Version"],
                         "license": declared[:100], "metadata": str(info.name) + "/METADATA",
                         "notices": {str(p): digest(site / p) for p in notices}, "review": missing})
    require(packages, "No Python metadata found")
    return packages


def run(archive, expected):
    require(sys.version_info[:2] == (3, 14), "Python 3.14 required")
    restore = runpy.run_path(str(Path(__file__).with_name("Bundle-Hermes.py")))["restore"]
    runtime = restore.__globals__
    with tempfile.TemporaryDirectory(dir="/tmp", prefix="oad-migration-") as folder:
        parent = Path(folder)
        (parent / "untouched").write_bytes(os.urandom(32))
        original = snapshot(parent)
        target = parent / "openagent"
        runtime["ROOT"] = target
        require(target.parent == parent and not target.exists(), "Unsafe temporary root")
        restore(archive, expected, True)
        # Run the same bwrap ACP probe against the final location after the atomic rename.
        runtime["probe"](target)
        before = snapshot(target)
        try:
            restore(archive, expected, True)
        except SystemExit as exc:
            require(str(exc) == "Existing installation left untouched", "Unexpected restore refusal")
        else:
            raise RuntimeError("Existing installation was replaced")
        require(snapshot(target) == before, "Installed content changed during repeat install")
        packages = inventory(target / "hermes-site")
        source_license = digest(target / "hermes-src" / "LICENSE")
        require(target.is_dir() and not target.is_symlink() and target.resolve() == parent / "openagent",
                "Temporary root changed")
        shutil.rmtree(target)
        require(snapshot(parent) == original, "Temporary uninstall altered neighboring files")
    require(not parent.exists(), "Temporary workspace leaked")
    return {"archiveSha256": expected.lower(), "python": platform.python_version(),
            "arch": platform.machine(), "bubblewrap": subprocess.check_output(
                ["/usr/bin/bwrap", "--version"], text=True).strip(),
            "checks": ["install", "offline-acp-initialize", "mcp-stdio-import", "refuse-overwrite",
                       "content-unchanged", "cleanup-and-preserve-sibling"],
            "sourceLicenseSha256": source_license, "packageCount": len(packages),
            "reviewCount": sum(bool(p["review"]) for p in packages), "packages": packages}


if __name__ == "__main__":
    # Child processes inherit stdout, so redirect the descriptor as well as Python's output.
    with os.fdopen(os.dup(1), "w") as output:
        os.dup2(2, 1)
        report = run(Path(sys.argv[1]), sys.argv[2])
        print(json.dumps(report, ensure_ascii=True), file=output)
