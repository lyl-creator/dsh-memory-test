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
PYTHON = ("https://www.python.org/ftp/python/3.14.11/python-3.14.11-embed-amd64.zip",
          "52b9775fe08eb7344068fb2ea161482cd78fdccbbe921603271cd60aaaec5964")

SOURCES = {
    "evaluation": """cases.jsonl catalog.json datasets.py dialogues.py timl.py web_client.py
        replay-web.mjs replay-web.patch.json rubric.txt reviewed/index.json reviewed/questions.json
        reviewed/chat.json reviewed/rewrites.json fixtures/lifecycle.jsonl fixtures/long-replay.jsonl""",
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
    subprocess.run(["powershell.exe", "-NoProfile", "-ExecutionPolicy", "RemoteSigned", "-File",
                    ROOT / "portable/icon.ps1", work], check=True)
    publish = work / "publish"
    shutil.rmtree(ROOT / "desktop/obj", ignore_errors=True)
    subprocess.run(["dotnet", "publish", ROOT / "desktop/DSH-Memory.csproj", "-c", "Release",
                    "-r", "win-x64", "--self-contained", "true", "-o", publish,
                    "-p:UseSharedCompilation=false", "-p:DshSingleFile=true", "-p:DshIcon=" + str(work / "app.ico")], cwd=ROOT, check=True)
    if not (publish / "DSH-Memory.exe").is_file():
        raise ValueError("Missing WinUI 3 executable")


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
    publish = work / "publish"
    for file in sorted(publish.rglob("*")):
        if not file.is_file() or file.suffix == ".pdb":
            continue
        rel = file.relative_to(publish).as_posix()
        if "webview" in rel.lower() or "data" in rel.split("/") or file.is_symlink():
            raise ValueError("Unexpected desktop asset: " + rel)
        add(rel, file.read_bytes(), rel.startswith("DSH-Memory"))
    cache = Path(os.environ.get("NUGET_PACKAGES", Path.home() / ".nuget/packages"))
    skia_ver = re.search(r'Include="SkiaSharp" Version="([^"]+)"', (ROOT / "desktop/DSH-Memory.csproj").read_text("utf8"))[1]
    for package in ["skiasharp", "skiasharp.nativeassets.win32"]:
        license_file = cache / package / skia_ver / "LICENSE.txt"
        add("licenses/" + package + ".txt", license_file.read_bytes())
        notice = license_file.with_name("THIRD-PARTY-NOTICES.txt")
        if notice.is_file():
            add("licenses/" + package + "-notices.txt", notice.read_bytes())
    winui_ver = re.search(r'Include="Microsoft.WindowsAppSDK.WinUI" Version="([^"]+)"', (ROOT / "desktop/DSH-Memory.csproj").read_text("utf8"))[1]
    winui_dir = cache / "microsoft.windowsappsdk.winui" / winui_ver
    for candidate in ("LICENSE.txt", "license.txt", "License.txt"):
        lf = winui_dir / candidate
        if lf.is_file():
            add("licenses/microsoft.windowsappsdk.winui.txt", lf.read_bytes())
            break
    import json
    deps_path = publish / "DSH-Memory.deps.json"
    if not deps_path.is_file():
        deps_path = ROOT / "desktop/bin/Release/net10.0-windows10.0.19041.0/win-x64/DSH-Memory.deps.json"
    libraries = json.loads(deps_path.read_text("utf8"))["libraries"]
    for key in libraries:
        package, version = key.lower().split("/")
        if not package.startswith("runtimepack.microsoft."):
            continue
        folder = cache / package.removeprefix("runtimepack.") / version
        for file in folder.glob("*"):
            if file.name.lower() in ("license", "license.txt", "third-party-notices.txt"):
                add("licenses/" + package + "-" + file.name, file.read_bytes())
    with ZipFile(verified(PYTHON)) as runtime:
        for entry in runtime.infolist():
            if entry.is_dir():
                continue
            data = runtime.read(entry)
            if entry.filename.endswith("._pth"):
                data += b"\r\n../../evaluation\r\n"
            add("runtime/python/" + entry.filename, data)
    if any(set(key.split("/")) & {"bun.exe", "node.exe", "node_modules", "electron.exe", "npm", "npm.cmd", "npx.cmd"}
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
