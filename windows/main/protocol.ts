/**
 * bmfm:// 自定义协议：特权声明 + 静态资源服务 + /api 转发。
 * 必须在 app.whenReady() 之前调用 registerBmfmSchemePrivileges()。
 */
import { protocol, session, net } from 'electron';
import type { Session } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const SCHEME = 'bmfm';

export function registerBmfmSchemePrivileges(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        stream: true,
        corsEnabled: true,
        allowServiceWorkers: false,
        codeCache: true,
      },
    },
  ]);
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};

/**
 * 安全地把 URL 映射到静态目录内文件（防路径穿越、防目录外访问、不含敏感目录）。
 * 导出便于单元测试直接覆盖。
 */
export function resolveStaticFile(rootDir: string, rawPathname: string): string | null {
  let decoded = rawPathname || '/';
  try { decoded = decodeURIComponent(decoded); } catch { return null; }
  if (decoded.includes('\0')) return null;
  decoded = decoded.replace(/\\/g, '/');
  if (decoded === '/' || decoded === '') decoded = '/index.html';
  // 禁止访问任何 api 之外的隐藏文件、源码目录或危险后缀
  if (/\/\.[^/]/.test(decoded) || /^\/(node_modules|windows|android|tests|\.build)\//.test(decoded)) return null;
  const rel = decoded.replace(/^\/+/, '');
  const rootAbs = path.resolve(rootDir);
  const full = path.resolve(rootAbs, rel);
  if (full !== rootAbs && !full.startsWith(rootAbs + path.sep)) return null;
  try {
    const st = fs.statSync(full);
    if (!st.isFile()) return null;
  } catch { return null; }
  return full;
}

export async function serveStaticRequest(rootDir: string, url: URL, method = 'GET'): Promise<Response> {
  if (method !== 'GET' && method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
  }
  // 根路径与显式 index.html 均指向桌面入口
  const pathname = url.pathname === '/index.html' || url.pathname === '/' ? '/index.html' : url.pathname;
  const file = resolveStaticFile(rootDir, pathname);
  if (!file) {
    return new Response(JSON.stringify({ ok: false, error: 'Not Found' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }
  const ext = path.extname(file).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  const bytes = await fs.promises.readFile(file);
  return new Response(method === 'HEAD' ? null : bytes, {
    status: 200,
    headers: {
      'Content-Type': type,
      'Content-Length': String(bytes.length),
      'Cache-Control': 'no-cache',
      'Access-Control-Allow-Origin': 'bmfm://app',
    },
  });
}

/**
 * 只给主窗口所在 session 安装协议处理器。
 */
export function installProtocolHandler(opts: {
  ses?: Session;
  rendererDir: string;
  apiHandler: (req: Request) => Promise<Response>;
}): void {
  const ses = opts.ses || session.defaultSession;
  const rootDir = path.resolve(opts.rendererDir);
  ses.protocol.handle(SCHEME, async (request: Request): Promise<Response> => {
    try {
      const url = new URL(request.url);
      if (url.host !== 'app') {
        return new Response('Forbidden host', { status: 403 });
      }
      if (url.pathname.startsWith('/api/')) {
        return await opts.apiHandler(request);
      }
      return await serveStaticRequest(rootDir, url, request.method);
    } catch (e: any) {
      return new Response(JSON.stringify({ ok: false, error: String(e?.message || e) }), {
        status: 500,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      });
    }
  });
}

/** 兜底：net 转换在必要时可用于 local 的额外验证 */
export { net, pathToFileURL };
