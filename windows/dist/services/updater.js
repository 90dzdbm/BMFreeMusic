"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.GITHUB_RELEASES_PAGE = exports.GITHUB_RELEASE_API = exports.DEFAULT_MANIFEST_URLS = void 0;
exports.isWindowsInstallerUrl = isWindowsInstallerUrl;
exports.isWindowsReleasePage = isWindowsReleasePage;
exports.isAllowedExternalUrl = isAllowedExternalUrl;
exports.compareVersions = compareVersions;
exports.normalizeManifest = normalizeManifest;
exports.checkWindowsUpdate = checkWindowsUpdate;
/**
 * Windows 检查优先读 Gitee 上的统一 latest.json 的 windows 字段，不下载/不安装 APK。
 * GitHub 清单作为后备。安装包链接必须属于本仓库的 Windows Release 资产。
 */
const gateway_1 = require("./gateway");
exports.DEFAULT_MANIFEST_URLS = [
    'https://gitee.com/zixiaolu66/BMFreeMusic/raw/main/latest.json',
    'https://raw.githubusercontent.com/90dzdbm/BMFreeMusic/main/latest.json',
];
exports.GITHUB_RELEASE_API = 'https://api.github.com/repos/90dzdbm/BMFreeMusic/releases/latest';
exports.GITHUB_RELEASES_PAGE = 'https://github.com/90dzdbm/BMFreeMusic/releases';
const releasePath = '/90dzdbm/BMFreeMusic/releases';
const tagPattern = '[a-zA-Z0-9][a-zA-Z0-9._-]*';
const installerPath = new RegExp(`^${releasePath}/download/(${tagPattern})/BMFreeMusic-(\\d+\\.\\d+\\.\\d+(?:-[a-zA-Z0-9.-]+)?)-win-x64-setup\\.exe$`);
const releasePagePath = new RegExp(`^${releasePath}(?:/tag/(${tagPattern}))?/?$`);
function githubUrl(raw) {
    if (typeof raw !== 'string')
        return null;
    try {
        const url = new URL(raw);
        return url.origin === 'https://github.com' && !url.username && !url.password && !url.search ? url : null;
    }
    catch {
        return null;
    }
}
function isWindowsInstallerUrl(raw, version, tag) {
    const url = githubUrl(raw);
    const match = url && installerPath.exec(url.pathname);
    return !!match && (!version || match[2] === version) && (!tag || match[1] === tag);
}
function isWindowsReleasePage(raw) {
    const url = githubUrl(raw);
    return !!url && releasePagePath.test(url.pathname);
}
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
    if (!data || typeof data !== 'object' || Array.isArray(data))
        return null;
    const info = data.windows ?? data.desktop ?? data;
    if (!info || typeof info !== 'object' || Array.isArray(info) ||
        (info.platform && info.platform !== 'windows') ||
        (info === data && !isWindowsInstallerUrl(info.downloadUrl) && info.platform !== 'windows'))
        return null;
    const rawV = String(info.versionName || info.version || '').replace(/^v/i, '').trim();
    if (!/^\d+\.\d+\.\d+(-preview\.\d+|-[a-zA-Z0-9.-]+)?$/.test(rawV))
        return null;
    const tag = typeof info.tag === 'string' ? info.tag : undefined;
    if (tag && !new RegExp(`^${tagPattern}$`).test(tag))
        return null;
    if (info.downloadUrl && !isWindowsInstallerUrl(info.downloadUrl, rawV, tag))
        return null;
    const releaseUrl = isWindowsReleasePage(info.releaseUrl) ? info.releaseUrl
        : (tag ? `${exports.GITHUB_RELEASES_PAGE}/tag/${tag}` : exports.GITHUB_RELEASES_PAGE);
    return {
        version: rawV,
        versionName: rawV,
        tag,
        notes: String(info.notes || ''),
        releaseUrl,
        downloadUrl: info.downloadUrl || undefined,
        publishedAt: data.publishedAt ? String(data.publishedAt) : undefined,
    };
}
async function checkWindowsUpdate(currentVersion, opts) {
    const urls = opts?.manifestUrls || exports.DEFAULT_MANIFEST_URLS;
    let lastErr = '';
    let currentResult;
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
                        const result = {
                            ok: true,
                            current: currentVersion,
                            latest: parsed.version,
                            hasUpdate: compareVersions(parsed.version, currentVersion) > 0,
                            notes: parsed.notes || '',
                            releaseUrl: parsed.releaseUrl || exports.GITHUB_RELEASES_PAGE,
                            downloadUrl: parsed.downloadUrl || '',
                            source: url,
                        };
                        if (result.hasUpdate)
                            return result;
                        if (!currentResult || compareVersions(result.latest, currentResult.latest) > 0)
                            currentResult = result;
                    }
                    else {
                        lastErr = '更新清单缺少有效的 Windows 版本信息';
                    }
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
    if (currentResult)
        return currentResult;
    return {
        ok: false,
        current: currentVersion,
        latest: currentVersion,
        hasUpdate: false,
        notes: '',
        releaseUrl: exports.GITHUB_RELEASES_PAGE,
        downloadUrl: '',
        source: '',
        error: lastErr || '网络不可用',
    };
}
