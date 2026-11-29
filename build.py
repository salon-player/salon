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
    "macos-arm64": ("helium_0.22.5.1_arm64-macos.dmg", "7d780f39cf532edd05567d0984d73e0b2bf2d50fcbc9dfc9b0b6b46e194484b3"),
    "macos-x64": ("helium_0.22.5.1_x86_64-macos.dmg", "66974b4b0ac44076b2b641e6b09a8c6bf094ef66b7aaae834453a06ec8628fe1"),
}

INFO_PLIST = """<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>CFBundleDisplayName</key><string>Salon</string>
  <key>CFBundleExecutable</key><string>Salon</string>
  <key>CFBundleIconFile</key><string>Salon</string>
  <key>CFBundleIdentifier</key><string>io.github.salon-player.salon</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>Salon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>{version}</string>
  <key>CFBundleVersion</key><string>{version}</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.music</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>LSUIElement</key><true/>
  <key>NSHumanReadableCopyright</key><string>Salon contributors, GNU AGPL v3.0</string>
  <key>NSLocalNetworkUsageDescription</key><string>Salon finds your receiver on the local network and sends it the music.</string>
</dict>
</plist>
"""

def macos_engine(archive, engine):
    """Copy Helium.app out of the disk image, keeping its signature intact."""
    from tempfile import TemporaryDirectory
    with TemporaryDirectory() as mount:
        subprocess.run(["hdiutil", "attach", "-nobrowse", "-readonly", "-noverify", "-mountpoint", mount, str(archive)], check=True, stdout=subprocess.DEVNULL)
        try:
            [app] = Path(mount).glob("*.app")
            engine.parent.mkdir(parents=True, exist_ok=True)
            subprocess.run(["ditto", "--norsrc", "--noextattr", "--noqtn", str(app), str(engine)], check=True)
        finally:
            subprocess.run(["hdiutil", "detach", mount], check=True, stdout=subprocess.DEVNULL)
    if not (engine / "Contents" / "MacOS" / "Helium").exists():
        raise ValueError(f"Helium.app has no Contents/MacOS/Helium: {list((engine / 'Contents' / 'MacOS').iterdir())}")
    subprocess.run(["xattr", "-cr", str(engine)], check=True)
    subprocess.run(["codesign", "--verify", "--deep", "--strict", str(engine)], check=True)

def build_macos(target, archive):
    app = ROOT / "dist" / target / "Salon.app"
    contents = app / "Contents"
    resources = contents / "Resources"
    engine = contents / "Frameworks" / "Helium.app"
    if not engine.exists():
        macos_engine(archive, engine)
    for folder in ["bridge", "licenses"]:
        shutil.copytree(ROOT / folder, resources / folder, dirs_exist_ok=True)
    for name in ["README.md", "README.pl.md", "LICENSE"]:
        shutil.copy2(ROOT / name, resources)
    shutil.copy2(ROOT / "branding" / "Salon.icns", resources)
    version = (ROOT / "VERSION").read_text().strip()
    (contents / "Info.plist").write_text(INFO_PLIST.format(version=version))
    (contents / "MacOS").mkdir(exist_ok=True)
    arch = {"macos-arm64": "arm64", "macos-x64": "amd64"}[target]
    output = contents / "MacOS" / "Salon"
    subprocess.run(["go","build","-trimpath","-ldflags","-s -w","-o",str(output),"."],
                   cwd=ROOT, env={**os.environ,"GOOS":"darwin","GOARCH":arch,"CGO_ENABLED":"0"},check=True)
    # Signatures reject extended attributes such as Finder information.
    subprocess.run(["xattr", "-cr", str(app)], check=True)
    # An ad-hoc signature seals the bundle; Helium inside keeps its own.
    subprocess.run(["codesign", "--force", "--sign", "-", "--identifier", "io.github.salon-player.salon", str(app)], check=True)
    subprocess.run(["codesign", "--verify", "--strict", "--verbose=2", str(app)], check=True)
    print(app)

def build(target):
    name, digest = RUNTIMES[target]
    cache = ROOT / ".cache"
    cache.mkdir(exist_ok=True)
    archive = cache / name
    if not archive.exists():
        repo = "macos" if target.startswith("macos") else target
        url = f"https://github.com/imputnet/helium-{repo}/releases/download/{VERSION}/{name}"
        temp = archive.with_suffix(".part")
        urllib.request.urlretrieve(url, temp)
        temp.replace(archive)
    with archive.open("rb") as source:
        if hashlib.file_digest(source, "sha256").hexdigest() != digest:
            raise ValueError(f"Niepoprawna suma SHA-256 pliku {archive}")
    if target.startswith("macos"):
        return build_macos(target, archive)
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
