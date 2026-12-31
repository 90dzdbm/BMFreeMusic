"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.generateRemoteIdentity = generateRemoteIdentity;
const node_child_process_1 = require("node:child_process");
const node_path_1 = __importDefault(require("node:path"));
const node_util_1 = require("node:util");
const execute = (0, node_util_1.promisify)(node_child_process_1.execFile);
// CertificateRequest creates an in-memory identity and does not install it in a system store.
const generateScript = String.raw `
$ErrorActionPreference = 'Stop'
$ip = [System.Net.IPAddress]::Parse($env:BMFM_REMOTE_CERT_ADDRESS)
$rsa = [System.Security.Cryptography.RSACng]::new(2048)
try {
    $request = [System.Security.Cryptography.X509Certificates.CertificateRequest]::new(
        'CN=BM Free Music Remote', $rsa,
        [System.Security.Cryptography.HashAlgorithmName]::SHA256,
        [System.Security.Cryptography.RSASignaturePadding]::Pkcs1)
    $names = [System.Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
    $names.AddIpAddress($ip)
    $request.CertificateExtensions.Add($names.Build())
    $usage = [System.Security.Cryptography.X509Certificates.X509KeyUsageExtension]::new(
        [System.Security.Cryptography.X509Certificates.X509KeyUsageFlags]::DigitalSignature, $true)
    $request.CertificateExtensions.Add($usage)
    $now = [DateTimeOffset]::UtcNow
    $certificate = $request.CreateSelfSigned($now.AddMinutes(-5), $now.AddDays(365))
    try {
        $cert = [System.Convert]::ToBase64String($certificate.RawData)
        $bundle = $certificate.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Pfx)
        $pfx = [System.Convert]::ToBase64String($bundle)
        @{ cert = $cert; pfx = $pfx } | ConvertTo-Json -Compress
    } finally { $certificate.Dispose() }
} finally { $rsa.Dispose() }
`;
async function generateRemoteIdentity(host) {
    const powershell = node_path_1.default.join(process.env.SystemRoot || 'C:\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const encoded = Buffer.from(generateScript, 'utf16le').toString('base64');
    try {
        const { stdout } = await execute(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
            env: { ...process.env, BMFM_REMOTE_CERT_ADDRESS: host },
            windowsHide: true, timeout: 12000, maxBuffer: 64 * 1024,
        });
        const result = JSON.parse(stdout.trim());
        if (typeof result.cert !== 'string' || typeof result.pfx !== 'string')
            throw new Error();
        return result;
    }
    catch {
        throw new Error('无法生成遥控证书，请导入 PEM 证书与私钥');
    }
}
