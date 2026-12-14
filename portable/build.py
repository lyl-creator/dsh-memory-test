"""Build the portable Windows x64 ZIP from clean, pinned inputs. Run with Python 3.11+."""
import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import urllib.request
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / "data/portable-cache"
OUTPUT = ROOT / "dist/DSH-Memory-Windows-x64.zip"
BUN = ("https://github.com/oven-sh/bun/releases/download/bun-v1.4.5/bun-windows-x64-baseline.zip",
       "3c081c73865e7a3453a9d514cc2ba3d699880621bcf67bb17241ff5194cb1d4b")
LICENSE = ("https://raw.githubusercontent.com/oven-sh/bun/bun-v1.4.5/LICENSE.md",
           "362fe32c954ec829240bd7429c53d705eef08c6bfa45ffc2d02005f857cba4dd")
SDK = ("https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.2903.40/microsoft.web.webview2.1.0.2903.40.nupkg",
       "ef128016dd1e51c59178c827ed5b8aa3322c57afa8675d930f8109505542ad74")
PYTHON = ("https://www.python.org/ftp/python/3.14.11/python-3.14.11-embed-amd64.zip",
          "52b9775fe08eb7344068fb2ea161482cd78fdccbbe921603271cd60aaaec5964")

SOURCES = {
    "evaluation": """cases.jsonl datasets.py dialogues.py harness.mjs judge.mjs external.mjs
        longmemeval.mjs metrics.mjs observe.mjs paper.mjs plans.mjs probes.mjs question-events.mjs
        questions.mjs replay-web.mjs replay-web.patch.json report.mjs rescore.mjs reviewed-adapters.mjs
        reviewed-chat.mjs reviewed.mjs reviewed/index.json reviewed/questions.json run.mjs scoring.mjs
        timlmembench.mjs web.mjs web_client.py web-compare.mjs fixtures/lifecycle.jsonl fixtures/long-replay.jsonl""",
    "gui": """app.js datasets.mjs harness.mjs installations.mjs index.html library.js memory.svg paper.js pdf.mjs
        report.mjs results.js server.mjs service.js style.css theme.js windows-job.cs""",
}
PRIVATE = re.compile(rb"sk-[a-zA-Z0-9_-]{28,}|gh[pousr]_[a-zA-Z0-9]{25,}|github_pat_[a-zA-Z0-9_]{30,}|"
                     rb"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|https?://127\.0\.0\.1:\d+/\?token=[\w.-]{15,}")


def verified(source):
    url, checksum = source
    dest = CACHE / url.rsplit("/", 1)[1]
    if not dest.exists():
        with urllib.request.urlopen(url, timeout=180) as response, dest.open("wb") as out:
            shutil.copyfileobj(response, out)
    with dest.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != checksum:
            raise RuntimeError("Checksum mismatch: " + dest.name)
    return dest


def install(work):
    with ZipFile(verified(SDK)) as sdk:
        for member in ("lib/net462/Microsoft.Web.WebView2.Core.dll", "lib/net462/Microsoft.Web.WebView2.WinForms.dll",
                       "runtimes/win-x64/native/WebView2Loader.dll", "LICENSE.txt", "NOTICE.txt"):
            (work / Path(member).name).write_bytes(sdk.read(member))
    subprocess.run(["powershell.exe", "-NoProfile", "-ExecutionPolicy", "RemoteSigned", "-File",
                    ROOT / "portable/icon.ps1", work], check=True)
    csc = Path(os.environ["WINDIR"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
    subprocess.run([csc, "/nologo", "/target:winexe", "/platform:x64", "/codepage:65001", "/optimize+",
                    r"/win32manifest:gui\desktop.manifest", "/win32icon:" + str(work / "app.ico"),
                    "/define:PORTABLE", "/r:" + str(work / "Microsoft.Web.WebView2.Core.dll"),
                    "/r:" + str(work / "Microsoft.Web.WebView2.WinForms.dll"),
                    "/out:" + str(work / "DSH-Memory.exe"), ROOT / "gui/desktop.cs", ROOT / "gui/windows-job.cs"],
                   cwd=ROOT, check=True)


def build(work, output):
    seen = set()
    profile = os.environ["USERPROFILE"]
    paths = [profile, profile.replace("\\", "/"), profile.replace("\\", "\\\\")]
    private_paths = [p.encode(enc) for p in paths for enc in ("utf-8", "utf-16-le")]

    def add(name, data, project=False):
        key = name.casefold()
        if (key.endswith("/cookies") or key in seen or ":" in key or "\\" in key or any(p in ("", ".", "..", ".git", ".dsh", "__pycache__")
                or p.startswith(".env") or p in (".npmrc", "codebuddy-auth.json") for p in key.split("/"))):
            raise ValueError("Unsafe or duplicate file: " + name)
        if any(p in data for p in private_paths) or (project and PRIVATE.search(data)):
            raise ValueError("Possible private material: " + name)
        seen.add(key)
        output.writestr("DSH-Memory/" + name, data)

    for directory, files in SOURCES.items():
        for file in files.split():
            name = directory + "/" + file
            add(name, (ROOT / name).read_bytes(), True)
    add("使用说明.txt", (ROOT / "portable/guide.txt").read_text("utf8").encode("utf-8-sig"), True)
    add("DSH-Memory.exe", (work / "DSH-Memory.exe").read_bytes())
    for file in ("Microsoft.Web.WebView2.Core.dll", "Microsoft.Web.WebView2.WinForms.dll",
                 "WebView2Loader.dll", "LICENSE.txt", "NOTICE.txt"):
        add(file, (work / file).read_bytes())
    with ZipFile(verified(BUN)) as bun:
        add("runtime/bun.exe", bun.read("bun-windows-x64-baseline/bun.exe"))
    add("runtime/Bun-LICENSE.md", verified(LICENSE).read_bytes())
    with ZipFile(verified(PYTHON)) as runtime:
        for entry in runtime.infolist():
            if entry.is_dir():
                continue
            data = runtime.read(entry)
            if entry.filename.endswith("._pth"):
                data += b"\r\n../../evaluation\r\n"
            add("runtime/python/" + entry.filename, data)
    if any(set(key.split("/")) & {"node.exe", "node_modules", "electron.exe", "npm", "npm.cmd", "npx.cmd"}
           for key in seen):
        raise ValueError("Unexpected runtime")
    print(len(seen), "files", flush=True)


def main():
    CACHE.mkdir(parents=True, exist_ok=True)
    OUTPUT.parent.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=CACHE) as temp:
        work = Path(temp)
        install(work)
        archive = work / "portable.zip"
        with ZipFile(archive, "w", ZIP_DEFLATED, compresslevel=5) as output:
            build(work, output)
        archive.replace(OUTPUT)
    with OUTPUT.open("rb") as stream:
        checksum = hashlib.file_digest(stream, "sha256").hexdigest()
    OUTPUT.with_suffix(".zip.sha256").write_text(checksum + "  " + OUTPUT.name + "\n", "ascii")
    print(OUTPUT, checksum)


if __name__ == "__main__":
    main()
