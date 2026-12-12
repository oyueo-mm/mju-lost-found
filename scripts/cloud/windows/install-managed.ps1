<#
.SYNOPSIS
  MJU Find 권한 정책(관리 설정 + 권한 가드 + mju-run)을 소유자 Windows PC에 설치한다.

.DESCRIPTION
  저장소 작업 트리가 아니라, 소유자가 지정한 병합된 커밋(-Commit, 40자리)에서 파일을 꺼내 설치한다.
  그래서 에이전트가 작업 트리의 가드를 고쳐도 PC에서 실제로 도는 가드는 바뀌지 않는다.
  설치 위치(기본 C:\Program Files\ClaudeCode)는 관리자만 쓸 수 있으므로 에이전트가 정책을 완화할 수 없다.

  설치되는 것:
    <TargetDir>\managed-settings.json          ← scripts/cloud/windows/managed-settings.windows.json
    <TargetDir>\mju\permission-guard.mjs       ← scripts/cloud/managed/permission-guard.mjs
    <TargetDir>\mju\mju-run.mjs                ← scripts/cloud/managed/mju-run.mjs
    <TargetDir>\mju\mju-run.cmd, mju-run       ← PowerShell·Git Bash 실행 파일
  기존 managed-settings.json 이 있으면 같은 폴더에 .bak-<시각> 으로 남긴다.

  -Apply 없이 실행하면 아무것도 쓰지 않고 설치 계획과 해시만 보여 준다(dry-run).

.EXAMPLE
  # 관리자 PowerShell, 저장소 폴더에서
  git fetch origin vercel   # 원격 끝(ls-remote로 직접 확인)이 로컬에 있어야 한다
  .\scripts\cloud\windows\install-managed.ps1 -Commit <병합 커밋 40자리>          # 계획 확인
  .\scripts\cloud\windows\install-managed.ps1 -Commit <병합 커밋 40자리> -Apply   # 설치 + 자체 점검
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][ValidatePattern('^[0-9a-f]{40}$')][string]$Commit,
  [string]$RepoDir = (Get-Location).Path,
  [string]$TargetDir = 'C:\Program Files\ClaudeCode',
  [string]$Remote = 'origin',
  [string]$Branch = 'vercel',
  [switch]$Apply,
  [switch]$AddToPath
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

function Fail([string]$msg, [int]$code = 1) { Write-Host "실패: $msg" -ForegroundColor Red; exit $code }
function Sha([byte[]]$bytes) {
  $h = [System.Security.Cryptography.SHA256]::Create()
  try { return ([System.BitConverter]::ToString($h.ComputeHash($bytes)) -replace '-', '').ToLowerInvariant() } finally { $h.Dispose() }
}
function Invoke-RepoGit([string[]]$GitArgs) {
  # 이름을 git 과 다르게 둔다(PowerShell 은 대소문자를 가리지 않아 'Git' 함수가 git.exe 를 가린다).
  $out = & git -C $RepoDir @GitArgs 2>&1
  if ($LASTEXITCODE -ne 0) { Fail "git $($GitArgs -join ' '): $out" }
  return $out
}
function GitBlobs([string[]]$paths) {
  # git 이 직접 zip 파일로 쓰게 해(표준 출력·PowerShell 인코딩을 거치지 않음) 바이트 그대로 꺼내고,
  # 꺼낸 바이트의 git blob 해시가 커밋의 blob 과 같은지 확인한다(줄바꿈 변환·변조 차단).
  $work = Join-Path ([System.IO.Path]::GetTempPath()) ("mju-install-" + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $work | Out-Null
  try {
    $zip = Join-Path $work 'policy.zip'
    $null = Invoke-RepoGit (@('-c', 'core.autocrlf=false', '-c', 'core.eol=lf', 'archive', '--format=zip', '-o', $zip, $Commit, '--') + $paths)
    Expand-Archive -LiteralPath $zip -DestinationPath (Join-Path $work 'x')
    $out = @{}
    foreach ($p in $paths) {
      $f = Join-Path (Join-Path $work 'x') $p
      if (-not (Test-Path -LiteralPath $f)) { Fail "커밋 $Commit 에 $p 가 없다" }
      $want = (Invoke-RepoGit @('rev-parse', "${Commit}:$p") | Select-Object -First 1).Trim()
      $got = (Invoke-RepoGit @('hash-object', '--no-filters', '--', $f) | Select-Object -First 1).Trim()
      if ($want -ne $got) { Fail "꺼낸 $p 의 내용이 커밋과 다르다($got ≠ $want)" 7 }
      $out[$p] = [System.IO.File]::ReadAllBytes($f)
    }
    return $out
  } finally { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue }
}

# 1) 사전 조건: 관리자(Windows), git, node, 커밋이 기본 브랜치에 병합되어 있음
$onWindows = [System.Runtime.InteropServices.RuntimeInformation]::IsOSPlatform([System.Runtime.InteropServices.OSPlatform]::Windows)
if ($Apply -and $onWindows) {
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  if (-not ([Security.Principal.WindowsPrincipal]$id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Fail '관리자 PowerShell에서 실행해야 한다(설치 폴더는 관리자만 쓸 수 있어야 정책이 보호된다)' 3
  }
}
if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Fail 'git 이 없다' 3 }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Fail 'node 가 없다(가드 실행에 필요)' 3 }
$null = Invoke-RepoGit @('cat-file', '-e', "$Commit^{commit}")
# 로컬 추적 참조(origin/vercel)는 에이전트가 옮길 수 있으므로 원격의 실제 브랜치 끝을 ls-remote로 직접 확인한다.
$lsr = & git -C $RepoDir ls-remote $Remote "refs/heads/$Branch" 2>$null
if ($LASTEXITCODE -ne 0 -or -not $lsr) { Fail "원격 $Remote 의 $Branch 를 확인할 수 없다(네트워크·로그인 확인)" 3 }
$remoteTip = (([string]($lsr | Select-Object -First 1)) -split '\s+')[0]
if ($remoteTip -notmatch '^[0-9a-f]{40}$') { Fail "원격 $Branch 의 커밋을 읽지 못했다" 3 }
& git -C $RepoDir cat-file -e "$remoteTip^{commit}" 2>$null
if ($LASTEXITCODE -ne 0) { Fail "원격 $Branch 의 최신 커밋이 로컬에 없다. 먼저 git fetch $Remote $Branch" 3 }
& git -C $RepoDir merge-base --is-ancestor $Commit $remoteTip 2>$null
if ($LASTEXITCODE -ne 0) { Fail "커밋 $Commit 이 원격 $Remote/$Branch 에 병합되어 있지 않다" 3 }

# 2) 설치할 파일(커밋에서 꺼냄)
$files = [ordered]@{
  'managed-settings.json'     = 'scripts/cloud/windows/managed-settings.windows.json'
  'mju\permission-guard.mjs'  = 'scripts/cloud/managed/permission-guard.mjs'
  'mju\mju-run.mjs'           = 'scripts/cloud/managed/mju-run.mjs'
}
$got = GitBlobs @($files.Values)
$blobs = [ordered]@{}
foreach ($k in $files.Keys) { $blobs[$k] = $got[$files[$k]] }
try { $null = ([System.Text.Encoding]::UTF8.GetString($blobs['managed-settings.json']) | ConvertFrom-Json) } catch { Fail 'managed-settings.windows.json 이 JSON 이 아니다' }
$wrapperCmd = [System.Text.Encoding]::ASCII.GetBytes("@echo off`r`nnode `"%~dp0mju-run.mjs`" %*`r`n")
$wrapperSh = [System.Text.Encoding]::ASCII.GetBytes("#!/usr/bin/env bash`nexec node `"`$(dirname `"`$0`")/mju-run.mjs`" `"`$@`"`n")
$blobs['mju\mju-run.cmd'] = $wrapperCmd
$blobs['mju\mju-run'] = $wrapperSh

Write-Host "MJU Find 권한 정책 설치 계획 (커밋 $Commit)"
foreach ($k in $blobs.Keys) { Write-Host ("  {0,-28} sha256(12)={1}" -f (Join-Path $TargetDir $k), (Sha $blobs[$k]).Substring(0, 12)) }
if (-not $Apply) { Write-Host 'dry-run: 아무것도 쓰지 않았다. 설치하려면 -Apply 를 붙인다.'; exit 0 }

# 3) 설치(기존 관리 설정은 백업)
New-Item -ItemType Directory -Force -Path (Join-Path $TargetDir 'mju') | Out-Null
$settingsPath = Join-Path $TargetDir 'managed-settings.json'
if (Test-Path -LiteralPath $settingsPath) {
  $old = [System.IO.File]::ReadAllBytes($settingsPath)
  if ((Sha $old) -ne (Sha $blobs['managed-settings.json'])) {
    $bak = "$settingsPath.bak-$(Get-Date -Format 'yyyyMMddHHmmss')"
    Copy-Item -LiteralPath $settingsPath -Destination $bak
    Write-Host "기존 관리 설정 백업: $bak"
  }
}
foreach ($k in $blobs.Keys) { [System.IO.File]::WriteAllBytes((Join-Path $TargetDir $k), $blobs[$k]) }
foreach ($k in $blobs.Keys) {
  if ((Sha ([System.IO.File]::ReadAllBytes((Join-Path $TargetDir $k)))) -ne (Sha $blobs[$k])) { Fail "설치 후 해시 불일치: $k" 7 }
}

# 4) 자체 점검: 설치된 가드가 대표 명령을 기대대로 판정하는가
$guard = Join-Path $TargetDir 'mju\permission-guard.mjs'
$checks = @(
  @{ tool = 'Bash'; command = 'git status'; want = 'allow' },
  @{ tool = 'PowerShell'; command = 'Get-Content README.md'; want = 'allow' },
  @{ tool = 'PowerShell'; command = 'Get-Content .env.local'; want = 'deny' },
  @{ tool = 'Bash'; command = 'cat .env'; want = 'deny' },
  @{ tool = 'Bash'; command = 'git push --force origin claude/x'; want = 'ask' },
  @{ tool = 'PowerShell'; command = 'gh secret list'; want = 'deny' }
)
$bad = 0
foreach ($c in $checks) {
  $req = @{ hook_event_name = 'PreToolUse'; tool_name = $c.tool; tool_input = @{ command = $c.command }; cwd = $RepoDir } | ConvertTo-Json -Compress
  $env:CLAUDE_PROJECT_DIR = $RepoDir
  $res = $req | & node $guard
  $got = 'none'
  if ($res) { try { $got = ($res | ConvertFrom-Json).hookSpecificOutput.permissionDecision } catch { $got = 'invalid' } }
  if ($got -ne $c.want) { $bad++; Write-Host ("  점검 실패: [{0}] {1} → {2} (기대 {3})" -f $c.tool, $c.command, $got, $c.want) -ForegroundColor Red }
}
if ($bad -gt 0) { Fail "자체 점검 $bad 건 실패. 설치 파일은 남아 있다. 이전 설정이 필요하면 .bak 파일로 되돌린다" 7 }
Write-Host "자체 점검 통과 ($($checks.Count)건)."

# 5) 선택: mju-run 을 PATH 에 추가(시스템 PATH, 관리자)
if ($AddToPath -and $onWindows) {
  $mjuDir = Join-Path $TargetDir 'mju'
  $cur = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  if (($cur -split ';') -notcontains $mjuDir) {
    [Environment]::SetEnvironmentVariable('Path', "$cur;$mjuDir", 'Machine')
    Write-Host "시스템 PATH 에 추가: $mjuDir (새 터미널부터 적용)"
  }
}
Write-Host '완료. Claude Code 를 다시 시작하면 적용된다. 확인: Claude Code 에서 /status 의 설정 출처에 관리 설정이 보여야 한다.'
exit 0
