<#
.SYNOPSIS
  Parse PowerShell scripts the way Windows PowerShell 5.1 reads them, and report parser errors.

.DESCRIPTION
  Windows PowerShell 5.1 decodes a script file by its BOM; a file without a BOM is decoded with the
  system ANSI code page (CP949 on Korean Windows). UTF-8 Korean text read as CP949 swallows quotes and
  brackets, so a file that parses in PowerShell 7 (UTF-8 default) fails in 5.1 (2026-12-16 install-managed.ps1).
  - Default: emulate 5.1 on any PowerShell (BOM -> that encoding, otherwise -CodePage), then parse.
  - -Native: use this host's own file reading ([Parser]::ParseFile). Run it under powershell.exe (5.1) for the real check.
  Exit code: 0 when every file parses, 1 otherwise. This file is ASCII only on purpose.

.EXAMPLE
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts\cloud\windows\ps51-parse-check.ps1 -Native scripts\cloud\windows\install-managed.ps1
  pwsh -NoProfile -File scripts/cloud/windows/ps51-parse-check.ps1 scripts/cloud/windows/install-managed.ps1
#>
[CmdletBinding(PositionalBinding = $false)]
param(
  [Parameter(Mandatory = $true, ValueFromRemainingArguments = $true)][string[]]$Path,
  [int]$CodePage = 949,
  [switch]$Native
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Read-As51([byte[]]$b) {
  if ($b.Length -ge 3 -and $b[0] -eq 0xEF -and $b[1] -eq 0xBB -and $b[2] -eq 0xBF) { return @('utf8-bom', [System.Text.UTF8Encoding]::new($false).GetString($b, 3, $b.Length - 3)) }
  if ($b.Length -ge 2 -and $b[0] -eq 0xFF -and $b[1] -eq 0xFE) { return @('utf16le-bom', [System.Text.Encoding]::Unicode.GetString($b, 2, $b.Length - 2)) }
  if ($b.Length -ge 2 -and $b[0] -eq 0xFE -and $b[1] -eq 0xFF) { return @('utf16be-bom', [System.Text.Encoding]::BigEndianUnicode.GetString($b, 2, $b.Length - 2)) }
  return @("cp$CodePage", [System.Text.Encoding]::GetEncoding($CodePage).GetString($b))
}

$failed = 0
foreach ($p in $Path) {
  $full = (Resolve-Path -LiteralPath $p).Path
  $tokens = $null; $errors = $null
  if ($Native) {
    $how = "native-$($PSVersionTable.PSVersion.Major).$($PSVersionTable.PSVersion.Minor)"
    $null = [System.Management.Automation.Language.Parser]::ParseFile($full, [ref]$tokens, [ref]$errors)
  } else {
    $r = Read-As51 ([System.IO.File]::ReadAllBytes($full))
    $how = $r[0]
    $null = [System.Management.Automation.Language.Parser]::ParseInput($r[1], [ref]$tokens, [ref]$errors)
  }
  $n = @($errors).Count
  Write-Output ("PS51-PARSE {0} read={1} errors={2}" -f $p, $how, $n)
  foreach ($e in @($errors) | Select-Object -First 10) { Write-Output ("  {0}:{1} {2}" -f $e.Extent.StartLineNumber, $e.Extent.StartColumnNumber, $e.ErrorId) }
  if ($n) { $failed++ }
}
exit $(if ($failed) { 1 } else { 0 })
