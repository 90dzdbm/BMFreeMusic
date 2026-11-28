#!/usr/bin/env bash
# ============================================================================
# build-desktop.sh — 构建原生 Windows x86 桌面版
#
#   bash desktop/native/build-desktop.sh
#
# 产物：x86/BMFreeMusic.exe（PE machine 0x14c，32 位 x86，零外部依赖安装）
# ============================================================================
set -e

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
NATIVE="$ROOT/desktop/native"
OUT="$ROOT/x86"
BUILD="$ROOT/.buildenv/native-build"

CSC="$ROOT/.buildenv/roslyn/tasks/net472/csc.exe"
NAUDIO="$ROOT/.buildenv/libs/NAudio.dll"
NEWTONSOFT="$ROOT/.buildenv/libs/Newtonsoft.Json.dll"

# MSYS 会把 /out: /r: 这类参数转成 POSIX 路径，必须关掉
export MSYS2_ARG_CONV_EXCL="*"
export MSYS_NO_PATHCONV=1

for f in "$CSC" "$NAUDIO" "$NEWTONSOFT"; do
  if [ ! -f "$f" ]; then
    echo "缺少依赖：$f" >&2
    exit 1
  fi
done

mkdir -p "$BUILD" "$OUT"

SOURCES=(
  "$NATIVE/Program.cs"
  "$NATIVE/MainForm.cs"
  "$NATIVE/Theme.cs"
  "$NATIVE/Models.cs"
  "$NATIVE/Store.cs"
  "$NATIVE/Gateway.cs"
  "$NATIVE/Sources.cs"
  "$NATIVE/Player.cs"
  "$NATIVE/PlayerBar.cs"
  "$NATIVE/Ui.cs"
  "$NATIVE/Sidebar.cs"
  "$NATIVE/TopBar.cs"
  "$NATIVE/ViewBase.cs"
  "$NATIVE/DiscoverView.cs"
  "$NATIVE/SearchView.cs"
  "$NATIVE/LibraryView.cs"
  "$NATIVE/PlaylistView.cs"
  "$NATIVE/TransferView.cs"
  "$NATIVE/AccountsView.cs"
  "$NATIVE/SettingsView.cs"
  "$NATIVE/UrlParse.cs"
  "$NATIVE/Aggregator.cs"
  "$NATIVE/Json.cs"
  "$NATIVE/Proxy.cs"
)

echo "==> 编译（Roslyn csc, net472, x86）"
"$CSC" \
  -nologo \
  -target:winexe \
  -platform:x86 \
  -optimize+ \
  -debug- \
  -utf8output \
  -out:"$(cygpath -w "$BUILD/BMFreeMusic.exe")" \
  -r:"$(cygpath -w "$NAUDIO")" \
  -r:"$(cygpath -w "$NEWTONSOFT")" \
  -r:System.dll \
  -r:System.Core.dll \
  -r:System.Drawing.dll \
  -r:System.Windows.Forms.dll \
  -r:System.Web.Extensions.dll \
  $(for s in "${SOURCES[@]}"; do printf ' %s' "$(cygpath -w "$s")"; done)

if [ ! -f "$BUILD/BMFreeMusic.exe" ]; then
  echo "编译失败：没有生成 exe" >&2
  exit 1
fi

echo "==> 输出到 $OUT"
rm -f "$OUT/BMFreeMusic.exe"
cp "$BUILD/BMFreeMusic.exe" "$OUT/BMFreeMusic.exe"
cp "$NAUDIO" "$OUT/NAudio.dll"
cp "$NEWTONSOFT" "$OUT/Newtonsoft.Json.dll"

echo "==> 检查 PE 位数"
python - "$OUT/BMFreeMusic.exe" <<'PY'
import struct, sys
with open(sys.argv[1], 'rb') as f:
    data = f.read(0x400)
pe = struct.unpack_from('<I', data, 0x3c)[0]
machine = struct.unpack_from('<H', data, pe + 4)[0]
names = {0x14c: 'x86 (32-bit)', 0x8664: 'x64'}
print('  machine = 0x%04x  %s' % (machine, names.get(machine, 'unknown')))
if machine != 0x14c:
    print('  !! 不是 32 位 x86', file=sys.stderr)
    sys.exit(1)
PY

ls -la "$OUT"
echo "==> 完成"
