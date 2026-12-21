"""Offline local migration rehearsal for the pinned Linux Hermes runtime."""
import base64
import csv
import hashlib
import io
import json
import os
import select
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile

REV = "89d051cef4283d8006fb52186e751282c05f9d42"
RECORDS = "0390393170fa73963d1a7f87bede18491ce607171c2580bee15772ae161a2cc2"
ROOT = Path("/opt/openagent")


def check(condition, message):
    if not condition:
        raise SystemExit(message)


def build(stage):
    src = ROOT / "hermes-src"
    site = ROOT / "hermes-site"
    records = [p.read_bytes() for p in site.glob("*.dist-info/RECORD")]
    lines = sorted(line for record in records for line in record.splitlines(keepends=True))
    check(hashlib.sha256(b"".join(lines)).hexdigest() == RECORDS, "Unexpected dependency inventory")
    # Export only Git objects, never the working tree, profile or repository metadata.
    with tempfile.TemporaryFile() as stream:
        subprocess.run(["/usr/bin/git", "--no-replace-objects", "-C", src, "archive", REV],
                       stdout=stream, check=True)
        stream.seek(0)
        unpack(stream, stage / "hermes-src")
    count = 0
    for record in records:
        for name, digest, size in csv.reader(io.StringIO(record.decode())):
            path = Path(name)
            check(not path.is_absolute() and ".." not in path.parts, "Invalid package entry")
            if path.suffix == ".pyc" or "__pycache__" in path.parts:
                continue
            source = site / path
            check(source.resolve(strict=True) == source and source.is_file(), "Unexpected package link")
            data = source.read_bytes()
            if path.name != "RECORD" or digest:
                actual = base64.urlsafe_b64encode(hashlib.sha256(data).digest()).decode().rstrip("=")
                check("sha256=" + actual == digest and str(len(data)) == size, "Package mismatch: " + name)
            target = stage / "hermes-site" / path
            target.parent.mkdir(parents=True, exist_ok=True)
            with target.open("xb") as out:
                out.write(data)
            count += 1
    print("Verified package files:", count, flush=True)


def unpack(stream, target):
    with tarfile.open(fileobj=stream, mode="r:*") as archive:
        for entry in archive:
            check(entry.isfile() or entry.isdir(), "Unexpected link or device")
            check(not {".git", ".hermes", ".env"}.intersection(Path(entry.name).parts), "Private directory")
            archive.extract(entry, target, filter="data")


def probe(stage):
    args = ["/usr/bin/bwrap", "--unshare-all", "--die-with-parent", "--new-session",
            "--cap-drop", "ALL", "--clearenv", "--dev", "/dev", "--proc", "/proc",
            "--tmpfs", "/tmp", "--tmpfs", "/work", "--chdir", "/work", "--setenv", "HOME", "/work",
            "--setenv", "PATH", "/usr/bin:/bin", "--setenv", "HERMES_HOME", "/work/.hermes",
            "--setenv", "PYTHONPATH", "/runtime/hermes-site:/runtime/hermes-src",
            "--ro-bind", str(stage), "/runtime"]
    for path in ["/usr/bin", "/usr/lib", "/usr/lib64", "/usr/share/zoneinfo"]:
        args.extend(["--ro-bind", path, path])
    for name in ["bin", "lib", "lib64"]:
        args.extend(["--symlink", "usr/" + name, "/" + name])
    code = """
import pathlib
import acp_adapter.entry, acp, mcp
from mcp.server.stdio import stdio_server
assert not pathlib.Path('/opt/openagent').exists()
for mod in [acp_adapter.entry, acp, mcp]:
    assert pathlib.Path(mod.__file__).resolve().is_relative_to('/runtime')
print('Offline ACP and MCP imports passed')
"""
    subprocess.run(args + ["/usr/bin/python3", "-B", "-S", "-c", code], check=True, timeout=60)
    request = {"jsonrpc": "2.0", "id": 1, "method": "initialize",
               "params": {"protocolVersion": 1, "clientCapabilities": {}}}
    # ACP stays connected after initialize. Keep stdin open while waiting for the reply.
    with tempfile.TemporaryFile() as errors, subprocess.Popen(
        args + ["/usr/bin/python3", "-B", "-S", "-m", "acp_adapter.entry"],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=errors, text=True
    ) as child:
        try:
            child.stdin.write(json.dumps(request) + "\n")
            child.stdin.flush()
            check(select.select([child.stdout], [], [], 60)[0], "ACP initialize timed out")
            line = child.stdout.readline()
            if not line:
                errors.seek(0)
                raise SystemExit("ACP exited without responding: " + errors.read().decode(errors="replace")[-900:])
            reply = json.loads(line)
            check(reply.get("id") == 1 and reply.get("result", {}).get("protocolVersion") == 1,
                  "Unexpected ACP response: " + line[:300])
        finally:
            child.stdin.close()
            try:
                child.wait(timeout=10)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
    print("Offline ACP initialize passed")


def restore(source, expected, install):
    # Use a private copy so the Windows file cannot change between verification and extraction.
    with tempfile.TemporaryFile() as stream:
        with source.open("rb") as bundle:
            shutil.copyfileobj(bundle, stream)
        stream.seek(0)
        check(hashlib.file_digest(stream, "sha256").hexdigest() == expected.lower(), "Archive SHA256 mismatch")
        stream.seek(0)
        if install:
            check(os.geteuid() == 0, "Installing under /opt requires root")
            check(not os.path.lexists(ROOT), "Existing installation left untouched")
        with tempfile.TemporaryDirectory(dir=ROOT.parent if install else None) as tmp:
            stage = Path(tmp) / "runtime"
            unpack(stream, stage)
            check({p.name for p in stage.iterdir()} == {"hermes-src", "hermes-site"}, "Invalid runtime layout")
            probe(stage)
            if install:
                # Atomic Linux rename with RENAME_NOREPLACE, including a competing empty directory.
                import ctypes
                libc = ctypes.CDLL(None, use_errno=True)
                if libc.renameat2(-100, bytes(stage), -100, bytes(ROOT), 1) != 0:
                    raise OSError(ctypes.get_errno(), "Could not install runtime without replacing an existing path")
                print("Installed verified runtime in", ROOT)


def main(destination):
    check(sys.version_info[:2] == (3, 14), "Python 3.14 required")
    check(not destination.exists(), "Output already exists")
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        stage = root / "runtime"
        build(stage)
        bundle = root / "runtime.tar.gz"
        with tarfile.open(bundle, "w:gz", compresslevel=1) as archive:
            for directory in sorted(stage.iterdir()):
                archive.add(directory, arcname=directory.name)
        restored = root / "restored"
        with bundle.open("rb") as stream:
            unpack(stream, restored)
        probe(restored)
        with bundle.open("rb") as stream:
            print("Archive SHA256:", hashlib.file_digest(stream, "sha256").hexdigest())
            stream.seek(0)
            with destination.open("xb") as output:
                shutil.copyfileobj(stream, output)


if __name__ == "__main__":
    if len(sys.argv) == 4 and sys.argv[3] in ("verify", "install"):
        check(sys.version_info[:2] == (3, 14), "Python 3.14 required")
        restore(Path(sys.argv[1]), sys.argv[2], sys.argv[3] == "install")
    else:
        check(len(sys.argv) == 2, "Invalid arguments")
        main(Path(sys.argv[1]))
