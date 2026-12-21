"""Single-use helper run by the host in WSL with python3 -I -S, outside bwrap."""

import base64
import contextlib
import json
import os
import re
import shutil
import signal
import stat
import subprocess
import sys
from pathlib import Path

DIRECTORY = os.O_RDONLY | os.O_NOFOLLOW | os.O_DIRECTORY
READ = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
TAG = re.compile(r"task-[a-f0-9]{16}")
MISSING = 44


def open_directory(path, *, create=False):
    """Pin every component, including the configured workspace root."""
    parts = Path(path).parts
    if not parts or parts[0] != "/" or ".." in parts:
        raise ValueError("invalid directory")
    fd = os.open("/", DIRECTORY)
    for part in parts[1:]:
        try:
            if create:
                with contextlib.suppress(FileExistsError):
                    os.mkdir(part, 0o700, dir_fd=fd)
            child = os.open(part, DIRECTORY, dir_fd=fd)
        finally:
            os.close(fd)
        fd = child
    return fd


def read_output(request):
    folder = open_directory(request["workDir"])
    try:
        descriptor = os.open(request["fileName"], READ, dir_fd=folder)
    except FileNotFoundError:
        sys.exit(MISSING)
    with os.fdopen(descriptor, "rb") as stream:
        info = os.fstat(descriptor)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > request["limit"]:
            raise ValueError("unsafe draft")
        data = stream.read(request["limit"] + 1)
        after = os.fstat(descriptor)
        if len(data) != info.st_size or after.st_ctime_ns != info.st_ctime_ns:
            raise ValueError("draft changed")
        data.decode("utf-8", errors="strict")
        sys.stdout.buffer.write(data)


def owner(request, tag):
    return f"openagent-sandbox-v1 {request['profile']} {tag}\n".encode("ascii")


def owns(request, root, tag):
    if not TAG.fullmatch(tag):
        return False
    try:
        task = os.open(tag, DIRECTORY, dir_fd=root)
        try:
            info = os.fstat(task)
            if info.st_uid != 0 or info.st_mode & 0o077:
                return False
            descriptor = os.open(".owner", READ, dir_fd=task)
            with os.fdopen(descriptor, "rb") as marker:
                entry = os.fstat(descriptor)
                return (
                    stat.S_ISREG(entry.st_mode)
                    and entry.st_uid == 0
                    and entry.st_nlink == 1
                    and marker.read(256) == owner(request, tag)
                )
        finally:
            os.close(task)
    except OSError:
        return False


def cleanup(request, root):
    tag = request.get("tag")
    names = [tag] if tag else os.listdir(root)
    owned = {name for name in names if owns(request, root, name)}
    if not owned:
        return

    labels = {f"OPENAGENT_TASK_TAG={name}".encode("ascii") for name in owned}
    for proc in Path("/proc").glob("[0-9]*"):
        try:
            handle = os.pidfd_open(int(proc.name))
            try:
                if not labels.isdisjoint((proc / "environ").read_bytes().split(b"\0")):
                    signal.pidfd_send_signal(handle, signal.SIGKILL)
            finally:
                os.close(handle)
        except (ProcessLookupError, PermissionError, FileNotFoundError):
            continue

    for name in owned:
        if owns(request, root, name):
            shutil.rmtree(name, dir_fd=root)


def copy_inputs(source, target):
    src = open_directory(source)
    for name in os.listdir(src):
        if not name.lower().endswith(".md"):
            raise ValueError("unexpected staged input")
        descriptor = os.open(name, READ, dir_fd=src)
        with os.fdopen(descriptor, "rb") as stream:
            if not stat.S_ISREG(os.fstat(descriptor).st_mode):
                raise ValueError("invalid staged input")
            with (target / name).open("xb") as output:
                shutil.copyfileobj(stream, output)
            (target / name).chmod(0o400)


def prepare(request, root):
    tag = request["tag"]
    if not TAG.fullmatch(tag):
        raise ValueError("invalid task tag")
    os.mkdir(tag, 0o700, dir_fd=root)
    try:
        # Only the work subdirectory is writable by the guest.
        task = Path(f"/proc/self/fd/{root}") / tag
        (task / ".owner").write_bytes(owner(request, tag))
        for name in ("work", "work/.hermes", "work/.tmp", "work/inputs", "inputs"):
            (task / name).mkdir(mode=0o700)
        (task / "config.yaml").write_text(request["config"], encoding="utf-8")
        if request["op"] == "probe":
            (task / "inputs/a.md").write_text("probe-input\n")
            (task / "sentinel").write_text("private")
            (task / "work/link-out").symlink_to(request["sentinel"])
            result = subprocess.run(request["command"], input=request["probe"].encode("utf-8"))
            result.check_returncode()
            passed = (
                (task / "work/probe-ok.txt").is_file()
                and (task / "sentinel").read_text() == "private"
                and (task / "inputs/a.md").read_text() == "probe-input\n"
            )
            print("CHECK host_escape_absent", "ok" if passed else "fail")
        else:
            copy_inputs(request["inputs"], task / "inputs")
            print("PREPARED")
    except BaseException:
        shutil.rmtree(tag, dir_fd=root)
        raise
    if request["op"] == "probe":
        shutil.rmtree(tag, dir_fd=root)


def main(request):
    os.umask(0o077)
    op = request["op"]
    if op == "read":
        read_output(request)
        return
    try:
        root = open_directory(request["root"], create=op != "cleanup")
    except FileNotFoundError:
        if op != "cleanup":
            raise
        return
    if op == "cleanup":
        cleanup(request, root)
    elif op in ("prepare", "probe"):
        prepare(request, root)
    else:
        raise ValueError("invalid operation")

