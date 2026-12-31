import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);

// CertificateRequest creates an in-memory identity and does not install it in a system store.
const generateScript = String.raw`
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

export async function generateRemoteIdentity(host: string): Promise<{ cert: string; pfx: string }> {
  const powershell = path.join(process.env.SystemRoot || 'C:\Windows',
    'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const encoded = Buffer.from(generateScript, 'utf16le').toString('base64');
  try {
    const { stdout } = await execute(powershell,
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
        env: { ...process.env, BMFM_REMOTE_CERT_ADDRESS: host },
        windowsHide: true, timeout: 12000, maxBuffer: 64 * 1024,
      });
    const result = JSON.parse(stdout.trim());
    if (typeof result.cert !== 'string' || typeof result.pfx !== 'string') throw new Error();
    return result;
  } catch {
    throw new Error('无法生成遥控证书，请导入 PEM 证书与私钥');
  }
}
