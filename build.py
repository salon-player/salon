"""Build the portable desktop player from the pinned upstream runtime."""
import argparse
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parent
VERSION = "0.22.5.1"
RUNTIMES = {
    "linux": ("helium-0.22.5.1-x86_64_linux.tar.xz", "2d5ba1e03c4da061de9adf2b714b967ab55b7b017b37cd93080fdb97c0038886"),
    "windows": ("helium_0.22.5.1_x64-windows.zip", "95e006962f35b6e6eca0eec1f4d36cf9c7fa295b8601ab3a4de33d200bfaee02"),
}

def build(target):
    name, digest = RUNTIMES[target]
    cache = ROOT / ".cache"
    cache.mkdir(exist_ok=True)
    archive = cache / name
    if not archive.exists():
        url = f"https://github.com/imputnet/helium-{target}/releases/download/{VERSION}/{name}"
        temp = archive.with_suffix(".part")
        urllib.request.urlretrieve(url, temp)
        temp.replace(archive)
    with archive.open("rb") as source:
        if hashlib.file_digest(source, "sha256").hexdigest() != digest:
            raise ValueError(f"Niepoprawna suma SHA-256 pliku {archive}")
    dest = ROOT / "dist" / target
    dest.mkdir(parents=True, exist_ok=True)
    engine = dest / "engine"
    if not engine.exists():
        from tempfile import TemporaryDirectory
        with TemporaryDirectory(dir=dest) as tmp:
            if target == "windows":
                with zipfile.ZipFile(archive) as z:
                    z.extractall(tmp)
            else:
                with tarfile.open(archive) as tar:
                    tar.extractall(tmp, filter="data")
            [folder] = Path(tmp).iterdir()
            folder.rename(engine)
    for folder in ["bridge", "licenses"]:
        shutil.copytree(ROOT / folder, dest / folder, dirs_exist_ok=True)
    for name in ["README.md", "README.pl.md", "LICENSE"]:
        shutil.copy2(ROOT / name, dest)
    flags = "-s -w"
    output = "Salon"
    if target == "windows":
        flags += " -H=windowsgui"
        output += ".exe"
    subprocess.run(["go","build","-trimpath","-ldflags",flags,"-o",str(dest/output),"."],
                   cwd=ROOT, env={**os.environ,"GOOS":target,"GOARCH":"amd64","CGO_ENABLED":"0"},check=True)
    print(dest / output)

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("platform", choices=RUNTIMES)
    build(parser.parse_args().platform)
