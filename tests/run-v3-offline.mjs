import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const windows = process.platform === 'win32';
const checks = [
  ['提交', 'git', ['rev-parse', 'HEAD']],
  ['工作树', 'git', ['status', '--short']],
  ['Node', process.execPath, ['--version']],
  ['2.3.0 回归', process.execPath, ['tests/verify-2.3.0.mjs']],
  ['3.0.0 离线行为', process.execPath, ['--test',
    'tests/verify-3.0.0.mjs', 'tests/verify-update-ui.mjs',
    'tests/verify-v3-sync.mjs', 'tests/verify-v3-private-library.mjs']],
  ['Android 更新运行期', process.execPath, ['tests/verify-update-runtime.mjs']],
  ['Windows 构建及单元测试', windows ? 'npm.cmd' : 'npm',
    ['--prefix', 'windows', 'run', 'test:unit']],
];

let failed = false;
for (const [label, executable, args] of checks) {
  console.log(`\n[verify] ${label}`);
  const result = spawnSync(executable, args, {
    cwd: root,
    shell: windows && executable === 'npm.cmd',
    stdio: 'inherit',
    windowsHide: true,
  });
  if (result.status !== 0) {
    failed = true;
    console.error(`[verify] FAIL ${label}: ${result.error?.message || result.signal || result.status}`);
  } else console.log(`[verify] PASS ${label}`);
}
process.exitCode = failed ? 1 : 0;
