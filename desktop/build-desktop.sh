#!/usr/bin/env bash
# ============================================================================
# build-desktop.sh — 构建 Windows x86 (32-bit) 桌面版
#
#   输出： x86/BMFreeMusic.exe + x86/web/（前端资源）+ x86/*.dll
#
# 依赖（已缓存在 .buildenv/）：
#   .buildenv/roslyn/tasks/net472/csc.exe     —— Roslyn 4.8 编译器
#   .buildenv/wv2/lib/net462/*.dll            —— WebView2 SDK
# ============================================================================
set -euo pipefail
# csc.exe 的 /out: /r: 等参数不能被 MSYS 转成 POSIX 路径
export MSYS2_ARG_CONV_EXCL="*"
export MSYS_NO_PATHCONV=1

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WROOT="$(cygpath -w "$ROOT")"
BUILDENV="$ROOT/.buildenv"
CSC="$BUILDENV/roslyn/tasks/net472/csc.exe"
WV2="$BUILDENV/wv2/lib/net462"
FX="C:/Windows/Microsoft.NET/Framework/v4.0.30319"
OUT="$ROOT/x86"
SRC="$ROOT/desktop/src"

echo "==> 清理输出目录"
rm -rf "$OUT"
mkdir -p "$OUT"

echo "==> 编译 (x86)"
"$CSC" /nologo /platform:x86 /target:winexe /optimize+ /win32icon:"$(cygpath -w "$ROOT")/assets/favicon.ico" \
  /out:"$(cygpath -w "$OUT")/BMFreeMusic.exe" \
  /r:"$FX/System.dll" \
  /r:"$FX/System.Core.dll" \
  /r:"$FX/System.Drawing.dll" \
  /r:"$FX/System.Windows.Forms.dll" \
  /r:"$FX/System.Net.Http.dll" \
  /r:"$(cygpath -w "$WV2")/Microsoft.Web.WebView2.Core.dll" \
  /r:"$(cygpath -w "$WV2")/Microsoft.Web.WebView2.WinForms.dll" \
  "$(cygpath -w "$SRC")/Program.cs" "$(cygpath -w "$SRC")/LocalServer.cs" "$(cygpath -w "$SRC")/Proxy.cs" "$(cygpath -w "$SRC")/Json.cs" \
  "$(cygpath -w "$SRC")/Aggregator.cs" "$(cygpath -w "$SRC")/ConfigStore.cs" "$(cygpath -w "$SRC")/DesktopApi.cs" "$(cygpath -w "$SRC")/BridgeJs.cs" \
  "$(cygpath -w "$SRC")/AssemblyInfo.cs"

echo "==> 复制运行库"
cp "$WV2/Microsoft.Web.WebView2.Core.dll" "$OUT/"
cp "$WV2/Microsoft.Web.WebView2.WinForms.dll" "$OUT/"
if [ -f "$BUILDENV/wv2/runtimes/win-x86/native/WebView2Loader.dll" ]; then
  cp "$BUILDENV/wv2/runtimes/win-x86/native/WebView2Loader.dll" "$OUT/"
fi

echo "==> 复制前端资源"
mkdir -p "$OUT/web"
cp -r "$ROOT/index.html" "$OUT/web/"
cp -r "$ROOT/src" "$OUT/web/src"
cp -r "$ROOT/assets" "$OUT/web/assets"
cp -r "$ROOT/manifest.webmanifest" "$OUT/web/" 2>/dev/null || true
cp -r "$ROOT/favicon.ico" "$OUT/web/" 2>/dev/null || true

echo "==> 自检"
cd "$OUT"
./BMFreeMusic.exe --check || true

echo "==> 打包"
cd "$ROOT"
rm -f "$ROOT/BMFreeMusic-x86-1.2.2.zip"
python - <<'PY'
import os, zipfile
out = os.path.abspath("x86")
zip_path = os.path.abspath("BMFreeMusic-x86-1.2.2.zip")
with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as z:
    for root, dirs, files in os.walk(out):
        for f in files:
            p = os.path.join(root, f)
            z.write(p, os.path.relpath(p, out))
print("zip:", zip_path, os.path.getsize(zip_path))
PY
( cd "$OUT" && sha256sum BMFreeMusic.exe web/index.html > SHA256SUMS.txt )

echo "==> 完成：$OUT"
ls -la "$OUT"
