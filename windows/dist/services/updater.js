"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.GITHUB_RELEASES_PAGE = exports.GITHUB_RELEASE_API = exports.DEFAULT_MANIFEST_URLS = void 0;
exports.isAllowedExternalUrl = isAllowedExternalUrl;
exports.compareVersions = compareVersions;
exports.normalizeManifest = normalizeManifest;
exports.checkWindowsUpdate = checkWindowsUpdate;
/**
 * Windows 检查优先读 Gitee 上的统一 latest.json 的 windows 字段，不下载/不安装 APK。
 * GitHub 清单与官方发行附件作为后备；只返回本仓库的 Windows 安装包链接，由用户手动下载。
 */
const gateway_1 = require("./gateway");
exports.DEFAULT_MANIFEST_URLS = [
    'https://gitee.com/zixiaolu66/BMFreeMusic/raw/main/latest.json',
    'https://raw.githubusercontent.com/90dzdbm/BMFreeMusic/main/latest.json',
];
exports.GITHUB_RELEASE_API = 'https://api.github.com/repos/90dzdbm/BMFreeMusic/releases/latest';
exports.GITHUB_RELEASES_PAGE = 'https://github.com/90dzdbm/BMFreeMusic/releases';
/** 允许打开的外部链接：仅限 https 且属于本仓库 Release 页面或 GitHub 资产下载 */
function isAllowedExternalUrl(raw) {
    try {
        const u = new URL(String(raw || ''));
        if (u.protocol !== 'https:')
            return false;
        if (u.hostname !== 'github.com' && u.hostname !== 'objects.githubusercontent.com' && u.hostname !== 'release-assets.githubusercontent.com')
            return false;
        if (u.hostname === 'github.com') {
            return /^\/90dzdbm\/BMFreeMusic(\/releases(\/.*)?)?$/.test(u.pathname);
        }
        return true;
    }
    catch {
        return false;
    }
}
/** 支持 preview/prerelease 后缀的版本比较：a>b 返回正数，相等 0，a<b 负数 */
function compareVersions(a, b) {
    const pa = String(a || '0').replace(/^v/i, '').split('-');
    const pb = String(b || '0').replace(/^v/i, '').split('-');
    const na = (pa[0] || '0').split('.').map((x) => parseInt(x, 10) || 0);
    const nb = (pb[0] || '0').split('.').map((x) => parseInt(x, 10) || 0);
    for (let i = 0; i < Math.max(na.length, nb.length, 3); i++) {
        const x = na[i] || 0, y = nb[i] || 0;
        if (x !== y)
            return x > y ? 1 : -1;
    }
    const preA = pa.slice(1).join('-');
    const preB = pb.slice(1).join('-');
    if (!preA && !preB)
        return 0;
    if (!preA)
        return 1; // 正式版 > 预发布
    if (!preB)
        return -1;
    if (preA === preB)
        return 0;
    const ma = /(\d+)\s*$/.exec(preA), mb = /(\d+)\s*$/.exec(preB);
    const numA = ma ? parseInt(ma[1], 10) : 0, numB = mb ? parseInt(mb[1], 10) : 0;
    if (numA !== numB)
        return numA > numB ? 1 : -1;
    return preA > preB ? 1 : -1;
}
function normalizeManifest(data) {
    if (!data || typeof data !== 'object')
        return null;
    // 优先使用统一清单中独立的 windows 字段，不能把安卓版本号当作 Windows 版本。
    const info = data.windows || data.desktop || data;
    if (info.platform === 'android' || (typeof info.downloadUrl === 'string' && /\.apk($|\?)/i.test(info.downloadUrl)))
        return null;
    const rawV = String(info.versionName || info.version || '').replace(/^v/i, '').trim();
    if (!/^\d+\.\d+\.\d+(-preview\.\d+|-[a-zA-Z0-9.-]+)?$/.test(rawV))
        return null;
    const releaseUrl = String(info.releaseUrl || `https://github.com/90dzdbm/BMFreeMusic/releases/tag/${info.tag || `windows-v${rawV}`}`);
    const downloadUrl = String(info.downloadUrl || `https://github.com/90dzdbm/BMFreeMusic/releases/download/${info.tag || `windows-v${rawV}`}/BMFreeMusic-${rawV}-win-x64-setup.exe`);
    return {
        version: rawV,
        versionName: String(info.versionName || rawV),
        tag: String(info.tag || `windows-v${rawV}`),
        notes: String(info.notes || ''),
        releaseUrl: isAllowedExternalUrl(releaseUrl) ? releaseUrl : exports.GITHUB_RELEASES_PAGE,
        downloadUrl: isAllowedExternalUrl(downloadUrl) ? downloadUrl : (isAllowedExternalUrl(releaseUrl) ? releaseUrl : exports.GITHUB_RELEASES_PAGE),
        publishedAt: data.publishedAt ? String(data.publishedAt) : undefined,
    };
}
async function checkWindowsUpdate(currentVersion, opts) {
    const urls = opts?.manifestUrls || exports.DEFAULT_MANIFEST_URLS;
    let lastErr = '';
    for (const url of urls) {
        try {
            const { response, cleanup } = await (0, gateway_1.safeFetchRaw)(url, {
                headers: { Accept: 'application/json', 'User-Agent': `BMFreeMusic-Desktop/${currentVersion}` },
                headerTimeoutMs: opts?.timeoutMs || 12000,
                maxRedirects: 3,
            });
            let parsed = null;
            try {
                if (response.ok) {
                    const text = await response.text();
                    parsed = normalizeManifest(JSON.parse(text));
                    if (parsed) {
                        return {
                            ok: true,
                            current: currentVersion,
                            latest: parsed.version,
                            hasUpdate: compareVersions(parsed.version, currentVersion) > 0,
                            notes: parsed.notes || '',
                            releaseUrl: parsed.releaseUrl || exports.GITHUB_RELEASES_PAGE,
                            downloadUrl: parsed.downloadUrl || parsed.releaseUrl || exports.GITHUB_RELEASES_PAGE,
                            source: url,
                        };
                    }
                    lastErr = '更新清单缺少 Windows 版本信息';
                }
                else if (response.status === 404) {
                    lastErr = `更新清单不存在（HTTP 404）`;
                }
                else {
                    lastErr = `检查更新失败（HTTP ${response.status}）`;
                }
            }
            finally {
                cleanup();
            }
        }
        catch (e) {
            lastErr = `检查更新失败：${e?.message || e}`;
        }
    }
    return {
        ok: false,
        current: currentVersion,
        latest: currentVersion,
        hasUpdate: false,
        notes: '',
        releaseUrl: exports.GITHUB_RELEASES_PAGE,
        downloadUrl: exports.GITHUB_RELEASES_PAGE,
        source: '',
        error: lastErr || '网络不可用',
    };
}
