<#
.SYNOPSIS
  MJU Find 권한 가드(관리 설정 훅 + 가드 + mju-run)를 소유자 Windows PC에 설치·갱신·점검·복구한다(Bootstrap·Self-update).

.DESCRIPTION
  - 무엇을: 원격 기본 브랜치(vercel)에 병합된 커밋의 파일만 설치한다. 작업 트리 파일은 쓰지 않는다.
    커밋을 주지 않으면 원격 vercel 의 최신 커밋을 고정 주소(-RemoteUrl)에서 직접 받아 쓴다(사용자가 해시를 입력할 필요 없음).
    로컬 추적 참조(origin/vercel)나 remote 설정은 믿지 않는다(에이전트가 바꿀 수 있으므로).
  - 어디에: C:\Program Files\ClaudeCode (관리자만 쓰기 가능 → 에이전트가 정책을 완화할 수 없음)
      managed-settings.json          가드 훅 등록만(PC 전체 규칙·플래그 없음 → 다른 프로젝트 영향 없음)
      mju\permission-guard.mjs       가드. 아래 projects.json 의 폴더 세션에서만 판정한다
      mju\projects.json              가드를 적용할 MJU 저장소 폴더 목록
      mju\mju-run.mjs, mju-run.cmd, mju-run
      mju\installed.json             설치한 커밋·파일 해시(버전 확인용)
      mju-backup\<시각>\             덮어쓴 파일 백업
  - 안전장치: 사전 점검(관리자·git·node·병합 여부·남의 관리 설정 덮어쓰기 금지), 같은 버전이면 다시 쓰지 않음,
    설치 후 해시 확인과 자체 점검, 실패하면 백업으로 자동 복구.
  - 관리자 권한이 없으면 같은 스크립트를 관리자 권한으로 다시 실행한다(UAC 창 1회). 결과는 이 창에 다시 보여 준다.

.EXAMPLE
  .\scripts\cloud\windows\install-managed.ps1 -Status     # 설치 버전과 원격 최신 정책 비교(아무것도 쓰지 않음)
  .\scripts\cloud\windows\install-managed.ps1             # 설치 계획만(dry-run)
  .\scripts\cloud\windows\install-managed.ps1 -Apply      # 설치·갱신(+자체 점검, 실패 시 복구)
  .\scripts\cloud\windows\install-managed.ps1 -Restore    # 마지막 백업으로 되돌리기
#>
[CmdletBinding()]
param(
  [ValidatePattern('^([0-9a-f]{40})?$')][string]$Commit = '',
  [string]$RepoDir = (Get-Location).Path,
  [string]$TargetDir = 'C:\Program Files\ClaudeCode',
  [string]$RemoteUrl = 'https://github.com/oyueo-mm/mju-lost-found.git',
  [string]$Branch = 'vercel',
  [switch]$Apply,
  [switch]$Status,
  [switch]$Restore,
  [switch]$NoElevate,
  [string]$LogFile = ''
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

function Say([string]$m) { Write-Host $m; if ($LogFile) { Add-Content -LiteralPath $LogFile -Value $m -Encoding UTF8 } }
function Fail([string]$msg, [int]$code = 1) { Say "실패: $msg"; exit $code }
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
function Test-GitOk([string[]]$GitArgs) { & git -C $RepoDir @GitArgs 2>$null | Out-Null; return ($LASTEXITCODE -eq 0) }
function GitBlobs([string]$rev, [string[]]$paths) {
  # git 이 직접 zip 파일로 쓰게 해(표준 출력·PowerShell 인코딩을 거치지 않음) 바이트 그대로 꺼내고,
  # 꺼낸 바이트의 git blob 해시가 커밋의 blob 과 같은지 확인한다(줄바꿈 변환·변조 차단).
  $work = Join-Path ([System.IO.Path]::GetTempPath()) ("mju-install-" + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $work | Out-Null
  try {
    $zip = Join-Path $work 'policy.zip'
    $null = Invoke-RepoGit (@('-c', 'core.autocrlf=false', '-c', 'core.eol=lf', 'archive', '--format=zip', '-o', $zip, $rev, '--') + $paths)
    Expand-Archive -LiteralPath $zip -DestinationPath (Join-Path $work 'x')
    $out = @{}
    foreach ($p in $paths) {
      $f = Join-Path (Join-Path $work 'x') $p
      if (-not (Test-Path -LiteralPath $f)) { Fail "커밋 $rev 에 $p 가 없다" }
      $want = ([string](Invoke-RepoGit @('rev-parse', "${rev}:$p") | Select-Object -First 1)).Trim()
      $got = ([string](Invoke-RepoGit @('hash-object', '--no-filters', '--', $f) | Select-Object -First 1)).Trim()
      if ($want -ne $got) { Fail "꺼낸 $p 의 내용이 커밋과 다르다($got ≠ $want)" 7 }
      $out[$p] = [System.IO.File]::ReadAllBytes($f)
    }
    return $out
  } finally { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue }
}
function Quote([string]$a) { if ($a -match '[\s"]') { return '"' + ($a -replace '"', '\"') + '"' } return $a }

$onWindows = [System.Runtime.InteropServices.RuntimeInformation]::IsOSPlatform([System.Runtime.InteropServices.OSPlatform]::Windows)
$mjuDir = Join-Path $TargetDir 'mju'
$stampPath = Join-Path $mjuDir 'installed.json'
$settingsPath = Join-Path $TargetDir 'managed-settings.json'
$backupRoot = Join-Path $TargetDir 'mju-backup'
$POLICY = [ordered]@{
  'managed-settings.json'    = 'scripts/cloud/windows/managed-settings.windows.json'
  'mju\permission-guard.mjs' = 'scripts/cloud/managed/permission-guard.mjs'
  'mju\mju-run.mjs'          = 'scripts/cloud/managed/mju-run.mjs'
}

function Restore-Backup([string]$dir) {
  $manifest = Get-Content -LiteralPath (Join-Path $dir 'backup.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  foreach ($k in $manifest.files) {
    $dst = Join-Path $TargetDir $k
    $src = Join-Path $dir $k
    if (Test-Path -LiteralPath $src) { Copy-Item -LiteralPath $src -Destination $dst -Force }
    elseif (Test-Path -LiteralPath $dst) { Remove-Item -LiteralPath $dst -Force }
  }
}

# ── 0) 사전 조건 ─────────────────────────────────────────────────────────────────────────────────
if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Fail 'git 이 없다' 3 }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Fail 'node 가 없다(가드 실행에 필요)' 3 }
if (-not (Test-GitOk @('rev-parse', '--git-dir'))) { Fail "$RepoDir 가 git 저장소가 아니다" 3 }
$RepoDir = (Resolve-Path -LiteralPath $RepoDir).Path

# 되돌리기
if ($Restore) {
  if (-not (Test-Path -LiteralPath $backupRoot)) { Fail '백업이 없다' 3 }
  $last = Get-ChildItem -LiteralPath $backupRoot -Directory | Sort-Object Name | Select-Object -Last 1
  if (-not $last) { Fail '백업이 없다' 3 }
  if ($onWindows -and -not $NoElevate -and -not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { Fail '되돌리기는 관리자 권한이 필요하다' 3 }
  Restore-Backup $last.FullName
  Say "되돌림: $($last.Name) 백업으로 복구했다. Claude Code 를 다시 시작하면 적용된다."
  exit 0
}

# ── 1) 원격 vercel 의 실제 끝(고정 주소) ───────────────────────────────────────────────────────────
$lsr = & git ls-remote $RemoteUrl "refs/heads/$Branch" 2>$null
if ($LASTEXITCODE -ne 0 -or -not $lsr) { Fail "원격 $RemoteUrl 의 $Branch 를 확인할 수 없다(네트워크 확인)" 3 }
$remoteTip = (([string]($lsr | Select-Object -First 1)) -split '\s+')[0]
if ($remoteTip -notmatch '^[0-9a-f]{40}$') { Fail "원격 $Branch 의 커밋을 읽지 못했다" 3 }
if (-not (Test-GitOk @('cat-file', '-e', "$remoteTip^{commit}"))) {
  $null = Invoke-RepoGit @('fetch', '-q', $RemoteUrl, "refs/heads/$Branch")
  if (-not (Test-GitOk @('cat-file', '-e', "$remoteTip^{commit}"))) { Fail "원격 $Branch 의 최신 커밋을 받지 못했다" 3 }
}
if (-not $Commit) { $Commit = $remoteTip }
if (-not (Test-GitOk @('cat-file', '-e', "$Commit^{commit}"))) { Fail "커밋 $Commit 이 없다" 3 }
if (-not (Test-GitOk @('merge-base', '--is-ancestor', $Commit, $remoteTip))) { Fail "커밋 $Commit 이 원격 $Branch 에 병합되어 있지 않다" 3 }

# 점검: 설치된 버전과 원격 최신 정책 비교
if ($Status) {
  if (-not (Test-Path -LiteralPath $stampPath)) { Say "설치 안 됨. 원격 최신 정책 커밋 $($remoteTip.Substring(0,12))"; exit 10 }
  $stamp = Get-Content -LiteralPath $stampPath -Raw -Encoding UTF8 | ConvertFrom-Json
  $drift = @()
  foreach ($k in $POLICY.Keys) {
    $p = Join-Path $TargetDir $k
    $want = $stamp.files.$k
    if (-not (Test-Path -LiteralPath $p)) { $drift += "$k 없음" } elseif ((Sha ([System.IO.File]::ReadAllBytes($p))) -ne $want) { $drift += "$k 변경됨" }
  }
  if ($drift.Count) { Say "설치 파일이 기록과 다르다: $($drift -join ', ')"; exit 11 }
  $same = $true
  if ($stamp.commit -ne $remoteTip) {
    if (-not (Test-GitOk @('cat-file', '-e', "$($stamp.commit)^{commit}"))) { $same = $false }
    else { & git -C $RepoDir diff --quiet $stamp.commit $remoteTip -- @($POLICY.Values) 2>$null; $same = ($LASTEXITCODE -eq 0) }
  }
  if ($same) { Say "최신: 설치 커밋 $($stamp.commit.Substring(0,12)), 원격 정책과 같다"; exit 0 }
  Say "갱신 필요: 설치 커밋 $($stamp.commit.Substring(0,12)), 원격 최신 $($remoteTip.Substring(0,12))"; exit 10
}

# ── 2) 설치할 파일(커밋에서 꺼냄) ──────────────────────────────────────────────────────────────────
$got = GitBlobs $Commit @($POLICY.Values)
$blobs = [ordered]@{}
foreach ($k in $POLICY.Keys) { $blobs[$k] = $got[$POLICY[$k]] }
try { $null = ([System.Text.Encoding]::UTF8.GetString($blobs['managed-settings.json']) | ConvertFrom-Json) } catch { Fail 'managed-settings.windows.json 이 JSON 이 아니다' }
$blobs['mju\mju-run.cmd'] = [System.Text.Encoding]::ASCII.GetBytes("@echo off`r`nnode `"%~dp0mju-run.mjs`" %*`r`n")
$blobs['mju\mju-run'] = [System.Text.Encoding]::ASCII.GetBytes("#!/usr/bin/env bash`nexec node `"`$(dirname `"`$0`")/mju-run.mjs`" `"`$@`"`n")
# 가드를 적용할 프로젝트: 이미 등록된 폴더 + 이 저장소
$projects = New-Object System.Collections.Generic.List[string]
$projPath = Join-Path $mjuDir 'projects.json'
if (Test-Path -LiteralPath $projPath) { try { foreach ($p in (Get-Content -LiteralPath $projPath -Raw -Encoding UTF8 | ConvertFrom-Json).projects) { if ($p -and -not $projects.Contains([string]$p)) { $projects.Add([string]$p) } } } catch { } }
$me = $RepoDir -replace '\\', '/'
if (-not $projects.Contains($me)) { $projects.Add($me) }
$blobs['mju\projects.json'] = [System.Text.UTF8Encoding]::new($false).GetBytes((@{ projects = @($projects) } | ConvertTo-Json -Compress) + "`n")

Say "MJU Find 권한 정책 설치 계획 (커밋 $($Commit.Substring(0,12)), 원격 최신 $($remoteTip.Substring(0,12)))"
foreach ($k in $blobs.Keys) { Say ("  {0,-30} sha256(12)={1}" -f (Join-Path $TargetDir $k), (Sha $blobs[$k]).Substring(0, 12)) }
Say "  가드 적용 프로젝트: $($projects -join ', ')"

# 사전 점검: 남이 둔 관리 설정은 덮어쓰지 않는다(다른 정책을 지우지 않게)
if ((Test-Path -LiteralPath $settingsPath) -and -not (Test-Path -LiteralPath $stampPath)) {
  if ((Sha ([System.IO.File]::ReadAllBytes($settingsPath))) -ne (Sha $blobs['managed-settings.json'])) { Fail "기존 관리 설정($settingsPath)이 있어 덮어쓰지 않는다. 내용을 확인한 뒤 합쳐야 한다" 3 }
}
$unchanged = @($blobs.Keys | Where-Object { (Test-Path -LiteralPath (Join-Path $TargetDir $_)) -and ((Sha ([System.IO.File]::ReadAllBytes((Join-Path $TargetDir $_)))) -eq (Sha $blobs[$_])) }).Count -eq $blobs.Count
if (-not $Apply) { Say ($(if ($unchanged) { 'dry-run: 이미 같은 버전이 설치돼 있다.' } else { 'dry-run: 아무것도 쓰지 않았다. 설치하려면 -Apply 를 붙인다.' })); exit 0 }

# ── 3) 관리자 권한(Windows): 없으면 같은 인자로 관리자 실행(UAC 1회) ────────────────────────────────
if ($onWindows -and -not $NoElevate) {
  $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  if (-not $isAdmin) {
    $log = Join-Path ([System.IO.Path]::GetTempPath()) ("mju-install-" + [guid]::NewGuid().ToString('N') + '.log')
    $argList = @('-NoProfile', '-File', $PSCommandPath, '-Commit', $Commit, '-RepoDir', $RepoDir, '-TargetDir', $TargetDir, '-RemoteUrl', $RemoteUrl, '-Branch', $Branch, '-Apply', '-LogFile', $log) | ForEach-Object { Quote $_ }
    Say '관리자 권한이 필요하다. UAC 창에서 "예"를 누르면 설치를 이어 간다.'
    try { $p = Start-Process -FilePath (Get-Process -Id $PID).Path -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList ($argList -join ' ') }
    catch { Fail 'UAC 승인이 거절되었거나 관리자 실행에 실패했다. 아무것도 바뀌지 않았다' 3 }
    if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log -Encoding UTF8 | ForEach-Object { Write-Host $_ }; Remove-Item -LiteralPath $log -Force -ErrorAction SilentlyContinue }
    exit $p.ExitCode
  }
}

# ── 4) 설치(같은 버전이면 쓰지 않음, 덮어쓰는 파일은 백업) ──────────────────────────────────────────
$backupDir = $null
if (-not $unchanged) {
  New-Item -ItemType Directory -Force -Path $mjuDir | Out-Null
  $backupDir = Join-Path $backupRoot (Get-Date -Format 'yyyyMMddHHmmss')
  New-Item -ItemType Directory -Force -Path (Join-Path $backupDir 'mju') | Out-Null
  $keys = @($blobs.Keys) + @('mju\installed.json')
  foreach ($k in $keys) { $p = Join-Path $TargetDir $k; if (Test-Path -LiteralPath $p) { Copy-Item -LiteralPath $p -Destination (Join-Path $backupDir $k) -Force } }
  [System.IO.File]::WriteAllText((Join-Path $backupDir 'backup.json'), (@{ files = $keys } | ConvertTo-Json -Compress), [System.Text.UTF8Encoding]::new($false))
  try {
    foreach ($k in $blobs.Keys) { [System.IO.File]::WriteAllBytes((Join-Path $TargetDir $k), $blobs[$k]) }
    $fileHashes = [ordered]@{}; foreach ($k in $POLICY.Keys) { $fileHashes[$k] = Sha $blobs[$k] }
    [System.IO.File]::WriteAllText($stampPath, (@{ commit = $Commit; installedAt = (Get-Date).ToUniversalTime().ToString('o'); files = $fileHashes } | ConvertTo-Json -Compress), [System.Text.UTF8Encoding]::new($false))
    foreach ($k in $blobs.Keys) { if ((Sha ([System.IO.File]::ReadAllBytes((Join-Path $TargetDir $k)))) -ne (Sha $blobs[$k])) { throw "설치 후 해시 불일치: $k" } }
  } catch { Restore-Backup $backupDir; Fail "설치 중 오류로 이전 상태로 되돌렸다: $($_.Exception.Message)" 7 }
  Say "설치했다(백업: $backupDir)."
} else { Say '이미 같은 버전이 설치돼 있어 파일을 다시 쓰지 않았다.' }

# ── 5) 자체 점검: 설치된 가드가 MJU 세션에서는 판정하고, 다른 프로젝트에서는 판정하지 않는가 ───────────
$guard = Join-Path $mjuDir 'permission-guard.mjs'
$outside = Join-Path ([System.IO.Path]::GetTempPath()) ("mju-other-project-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $outside | Out-Null
$checks = @(
  @{ dir = $RepoDir; tool = 'Bash'; input = @{ command = 'git status' }; want = 'allow' },
  @{ dir = $RepoDir; tool = 'PowerShell'; input = @{ command = 'Get-Content README.md' }; want = 'allow' },
  @{ dir = $RepoDir; tool = 'PowerShell'; input = @{ command = 'Get-Content .env.local' }; want = 'deny' },
  @{ dir = $RepoDir; tool = 'Bash'; input = @{ command = 'cat .env' }; want = 'deny' },
  @{ dir = $RepoDir; tool = 'Bash'; input = @{ command = 'git push --force origin claude/x' }; want = 'ask' },
  @{ dir = $RepoDir; tool = 'PowerShell'; input = @{ command = 'gh secret list' }; want = 'deny' },
  @{ dir = $RepoDir; tool = 'Write'; input = @{ file_path = (Join-Path $RepoDir '.claude\settings.local.json') }; want = 'deny' },
  @{ dir = $RepoDir; tool = 'Read'; input = @{ file_path = (Join-Path $RepoDir '.ENV') }; want = 'deny' },
  @{ dir = $outside; tool = 'Bash'; input = @{ command = 'cat .env' }; want = 'none' },
  @{ dir = $outside; tool = 'Bash'; input = @{ command = 'git add -A' }; want = 'none' }
)
$bad = 0
foreach ($c in $checks) {
  $req = @{ hook_event_name = 'PreToolUse'; tool_name = $c.tool; tool_input = $c.input; cwd = $c.dir } | ConvertTo-Json -Compress
  $env:CLAUDE_PROJECT_DIR = $c.dir
  $res = $req | & node $guard
  $got = 'none'
  if ($res) { try { $got = ($res | ConvertFrom-Json).hookSpecificOutput.permissionDecision } catch { $got = 'invalid' } }
  if ($got -ne $c.want) { $bad++; Say ("  점검 실패: [{0}] {1} → {2} (기대 {3})" -f $c.tool, ($c.input.Values -join ' '), $got, $c.want) }
}
Remove-Item -LiteralPath $outside -Recurse -Force -ErrorAction SilentlyContinue
if ($bad -gt 0) {
  if ($backupDir) { Restore-Backup $backupDir; Fail "자체 점검 $bad 건 실패로 이전 상태로 되돌렸다" 7 }
  Fail "자체 점검 $bad 건 실패(같은 버전이라 되돌릴 대상이 없다)" 7
}
Say "자체 점검 통과($($checks.Count)건: MJU 세션 판정, 다른 프로젝트 무판정)."
Say '완료. 열려 있는 Claude Code(Desktop·Remote Control)를 다시 시작하면 적용된다.'
exit 0
