param(
  [string]$ManifestPath = (Join-Path $PSScriptRoot 'parts-manifest.json'),
  [string]$OutputPath = (Join-Path $PSScriptRoot 'ProjectFlow-Setup.exe')
)
$ErrorActionPreference = 'Stop'
$manifest = Get-Content -LiteralPath $ManifestPath -Raw | ConvertFrom-Json
if (-not $manifest.parts -or -not $manifest.installerSha256) { throw 'The parts manifest is invalid.' }
$output = [System.IO.File]::Open($OutputPath, [System.IO.FileMode]::Create, [System.IO.FileAccess]::Write)
try {
  foreach ($part in $manifest.parts) {
    $partPath = Join-Path (Split-Path -Parent $ManifestPath) $part.file
    if (-not (Test-Path -LiteralPath $partPath)) { throw "Missing distribution part: $($part.file)" }
    $actual = (Get-FileHash -LiteralPath $partPath -Algorithm SHA256).Hash
    if ($actual -ne $part.sha256) { throw "Checksum mismatch: $($part.file)" }
    $bytes = [System.IO.File]::ReadAllBytes($partPath)
    if ($bytes.Length -ne [int64]$part.bytes) { throw "Unexpected file size: $($part.file)" }
    $output.Write($bytes, 0, $bytes.Length)
  }
} finally { $output.Dispose() }
$finalHash = (Get-FileHash -LiteralPath $OutputPath -Algorithm SHA256).Hash
if ($finalHash -ne $manifest.installerSha256) {
  Remove-Item -LiteralPath $OutputPath -Force
  throw 'Reassembled installer checksum does not match the manifest.'
}
Write-Host "Verified ProjectFlow installer: $OutputPath"
