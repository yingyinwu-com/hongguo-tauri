#!/usr/bin/env python3
"""
Patch the generated Tauri v2 iOS project (`src-tauri/gen/apple`) after `tauri ios init`:
1. Enable background audio playback (`UIBackgroundModes: ["audio"]`) and permissive media
   transport (`NSAppTransportSecurity`) in Info.plist so local 127.0.0.1 stream proxy and
   direct HTTP video URLs work in WKWebView.
2. Disable mandatory Xcode code signing inside `project.pbxproj` so `tauri ios build` can
   produce an unsigned `.app` packaged as an unsigned `.ipa` (TrollStore / E-Sign / Sideloadly).
"""

from __future__ import annotations

import plistlib
import re
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
IOS_GEN = ROOT / "src-tauri" / "gen" / "apple"
IOS_ICONS_SRC = ROOT / "src-tauri" / "icons" / "ios"


def patch_plist(plist_path: Path) -> None:
    with plist_path.open("rb") as f:
        data = plistlib.load(f)

    bg_modes = list(data.get("UIBackgroundModes", []))
    if "audio" not in bg_modes:
        bg_modes.append("audio")
    data["UIBackgroundModes"] = bg_modes

    ats = dict(data.get("NSAppTransportSecurity", {}))
    ats["NSAllowsArbitraryLoads"] = True
    ats["NSAllowsArbitraryLoadsInMedia"] = True
    ats["NSAllowsLocalNetworking"] = True
    data["NSAppTransportSecurity"] = ats

    with plist_path.open("wb") as f:
        plistlib.dump(data, f)

    print(f"Patched iOS Info.plist: {plist_path}")


def patch_pbxproj(pbxproj_path: Path) -> None:
    content = pbxproj_path.read_text(encoding="utf-8")

    content = re.sub(
        r"CODE_SIGN_STYLE\s*=\s*Automatic\s*;",
        "CODE_SIGN_STYLE = Manual;",
        content,
    )
    content = re.sub(
        r"DEVELOPMENT_TEAM\s*=\s*[^;]*;",
        'DEVELOPMENT_TEAM = "";',
        content,
    )
    content = re.sub(
        r'"CODE_SIGN_IDENTITY(?:\[[^\]]+\])?"\s*=\s*[^;]*;',
        '"CODE_SIGN_IDENTITY" = "";',
        content,
    )
    content = re.sub(
        r"CODE_SIGN_IDENTITY\s*=\s*[^;]*;",
        'CODE_SIGN_IDENTITY = "";',
        content,
    )

    unsigned_flags = (
        "\t\t\t\tCODE_SIGNING_ALLOWED = NO;\n"
        "\t\t\t\tCODE_SIGNING_REQUIRED = NO;\n"
        "\t\t\t\tAD_HOC_CODE_SIGNING_ALLOWED = NO;\n"
        '\t\t\t\tCODE_SIGN_IDENTITY = "";\n'
    )

    if "CODE_SIGNING_ALLOWED = NO;" not in content:
        content = content.replace(
            "buildSettings = {\n",
            "buildSettings = {\n" + unsigned_flags,
        )

    pbxproj_path.write_text(content, encoding="utf-8")
    print(f"Patched unsigned build settings in: {pbxproj_path}")


def sync_ios_icons() -> None:
    if not IOS_ICONS_SRC.exists():
        print(f"Skipping iOS icon sync: {IOS_ICONS_SRC} not found")
        return
    iconsets = list(IOS_GEN.rglob("AppIcon.appiconset"))
    if not iconsets:
        print(f"Skipping iOS icon sync: AppIcon.appiconset not found in {IOS_GEN}")
        return
    src_files = {p.name: p for p in IOS_ICONS_SRC.glob("*.png")}
    copied = 0
    for iconset in iconsets:
        for name, src_path in src_files.items():
            dst = iconset / name
            if dst.exists():
                shutil.copy2(src_path, dst)
                copied += 1
        print(f"Synced iOS AppIcon images into: {iconset}")
    print(f"Total iOS icon files synced: {copied}")


def main() -> None:
    if not IOS_GEN.exists():
        raise FileNotFoundError(f"iOS project directory not found: {IOS_GEN}")

    plists = list(IOS_GEN.rglob("Info.plist"))
    if not plists:
        raise FileNotFoundError(f"No Info.plist found inside {IOS_GEN}")

    for p in plists:
        if "Tests" not in str(p) and "build" not in p.parts:
            patch_plist(p)

    pbxprojs = list(IOS_GEN.rglob("project.pbxproj"))
    for pbx in pbxprojs:
        patch_pbxproj(pbx)

    sync_ios_icons()


if __name__ == "__main__":
    main()
