"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.GITHUB_RELEASES_PAGE = exports.DEFAULT_MANIFEST_URLS = void 0;
exports.isAllowedExternalUrl = isAllowedExternalUrl;
exports.compareVersions = compareVersions;
exports.normalizeManifest = normalizeManifest;
exports.checkWindowsUpdate = checkWindowsUpdate;
/**
 * Windows 独立手动更新检查：独立于安卓 latest.json，不下载/不安装 APK。
 * 只返回 GitHub 上的 Windows Release 页面和 x64 安装包链接，由用户在浏览器中手动下载安装。
 */
const gateway_1 = require("./gateway");
exports.DEFAULT_MANIFEST_URLS = [
    'https://raw.githubusercontent.com/90dzdbm/BMFreeMusic/main/windows-latest.json',
    'https://github.com/90dzdbm/BMFreeMusic/releases.atom',
];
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
    // 拒绝误喂安卓 latest.json（带 apk 链接或 platform=android）
    if (data.platform === 'android' || (typeof data.downloadUrl === 'string' && /\.apk($|\?)/i.test(data.downloadUrl)))
        return null;
    const rawV = String(data.versionName || data.version || '').replace(/^v/i, '').trim();
    if (!/^\d+\.\d+\.\d+(-preview\.\d+|-[a-zA-Z0-9.-]+)?$/.test(rawV))
        return null;
    const releaseUrl = String(data.releaseUrl || `https://github.com/90dzdbm/BMFreeMusic/releases/tag/${data.tag || `windows-v${rawV}`}`);
    const downloadUrl = String(data.downloadUrl || `https://github.com/90dzdbm/BMFreeMusic/releases/download/${data.tag || `windows-v${rawV}`}/BMFreeMusic-${rawV}-win-x64-setup.exe`);
    return {
        version: rawV,
        versionName: String(data.versionName || rawV),
        tag: String(data.tag || `windows-v${rawV}`),
        notes: String(data.notes || ''),
        releaseUrl: isAllowedExternalUrl(releaseUrl) ? releaseUrl : exports.GITHUB_RELEASES_PAGE,
        downloadUrl: isAllowedExternalUrl(downloadUrl) ? downloadUrl : releaseUrl,
        publishedAt: data.publishedAt ? String(data.publishedAt) : undefined,
    };
}
async function checkWindowsUpdate(currentVersion, opts) {
    const urls = opts?.manifestUrls || exports.DEFAULT_MANIFEST_URLS.slice(0, 1);
    let lastErr = '';
    for (const url of urls) {
        const { response, cleanup } = await (0, gateway_1.safeFetchRaw)(url, {
            headers: { Accept: 'application/json', 'User-Agent': `BMFreeMusic-Desktop/${currentVersion}` },
            headerTimeoutMs: opts?.timeoutMs || 12000,
            maxRedirects: 3,
        });
        try {
            if (response.ok) {
                const text = await response.text();
                const parsed = normalizeManifest(JSON.parse(text));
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
                lastErr = '更新清单格式无效';
            }
            else if (response.status === 404) {
                // 仓库尚未发布 windows-latest.json：视为「暂未发布预览更新」，如实返回不谎报
                return {
                    ok: true,
                    current: currentVersion,
                    latest: currentVersion,
                    hasUpdate: false,
                    notes: '远端尚未发布 Windows 桌面版更新清单；可前往 GitHub Releases 查看是否有手动安装包。',
                    releaseUrl: exports.GITHUB_RELEASES_PAGE,
                    downloadUrl: exports.GITHUB_RELEASES_PAGE,
                    source: url,
                };
            }
            else {
                lastErr = `检查更新失败（HTTP ${response.status}）`;
            }
        }
        catch (e) {
            lastErr = `检查更新失败：${e?.message || e}`;
        }
        finally {
            cleanup();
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
