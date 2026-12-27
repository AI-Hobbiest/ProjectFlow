param(
  [string]$ManifestPath = (Join-Path $PSScriptRoot 'parts-manifest.json'),
  [string]$OutputPath = (Join-Path $PSScriptRoot 'ProjectFlow-Universal-Setup.zip')
)
$ErrorActionPreference = 'Stop'
$manifest = Get-Content -LiteralPath $ManifestPath -Raw | ConvertFrom-Json
if ($manifest.format -ne 'projectflow-universal-parts' -or -not $manifest.parts) { throw 'Invalid universal package parts manifest.' }
$stream = [System.IO.File]::Open($OutputPath, [System.IO.FileMode]::Create, [System.IO.FileAccess]::Write)
try {
  foreach ($part in $manifest.parts) {
    $path = Join-Path $PSScriptRoot $part.file
    if (-not (Test-Path -LiteralPath $path)) { throw "Missing package part: $($part.file)" }
    $actual = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actual -ne $part.sha256.ToLowerInvariant()) { throw "Part checksum mismatch: $($part.file)" }
    $bytes = [System.IO.File]::ReadAllBytes($path)
    if ($bytes.Length -ne $part.bytes) { throw "Part size mismatch: $($part.file)" }
    $stream.Write($bytes, 0, $bytes.Length)
  }
} finally { $stream.Dispose() }
$actualArchive = (Get-FileHash -LiteralPath $OutputPath -Algorithm SHA256).Hash.ToLowerInvariant()
if ($actualArchive -ne $manifest.archiveSha256.ToLowerInvariant()) {
  Remove-Item -LiteralPath $OutputPath -Force
  throw 'Reassembled archive checksum mismatch. The output was removed.'
}
Write-Host "Verified ProjectFlow universal setup archive: $OutputPath"
