# 深度清理：失效快捷方式 / 失效服务 / 失效计划任务 / 失效卸载项
# 默认只扫描；-Apply 才会处理 Safe=true 的项。
[CmdletBinding()]
param(
  [switch]$Apply,
  [string]$QuarantineRoot = "$env:SystemDrive\_ChunlvCleanup\Deep",
  [switch]$Json
)

$ErrorActionPreference = 'SilentlyContinue'
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$desktop = [Environment]::GetFolderPath('Desktop')
$items = New-Object System.Collections.ArrayList

function Add-Item([string]$type, [string]$name, [string]$path, [string]$detail, [string]$deleteKind, [string]$id) {
  [void]$items.Add([pscustomobject]@{
    Type = $type; Name = $name; Path = $path; Detail = $detail;
    DeleteKind = $deleteKind; Id = $id; Safe = $true
  })
}

function Expand-CmdPath([string]$raw) {
  if ([string]::IsNullOrWhiteSpace($raw)) { return '' }
  $v = [Environment]::ExpandEnvironmentVariables($raw.Trim())
  $v = $v -replace '^"([^"]+)".*$', '$1'
  if ($v -match '^[A-Za-z]:\\') { return $v }
  return ''
}

function Test-FileMissing([string]$path) {
  return $path -and -not (Test-Path -LiteralPath $path -PathType Leaf)
}

# 1) 失效快捷方式
$shortcutDirs = @(
  [Environment]::GetFolderPath('Desktop'),
  [Environment]::GetFolderPath('CommonDesktopDirectory'),
  [Environment]::GetFolderPath('Programs'),
  [Environment]::GetFolderPath('CommonPrograms'),
  [Environment]::GetFolderPath('Startup'),
  [Environment]::GetFolderPath('CommonStartup')
) | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Sort-Object -Unique

$ws = New-Object -ComObject WScript.Shell
foreach ($dir in $shortcutDirs) {
  Get-ChildItem -LiteralPath $dir -Filter '*.lnk' -File -Recurse -ErrorAction SilentlyContinue | ForEach-Object {
    $lnk = $ws.CreateShortcut($_.FullName)
    $target = Expand-CmdPath $lnk.TargetPath
    if (-not $target) { return } # 网址 / 特殊快捷方式不动
    if ($_.Name -match '蠢驴|陪玩|chunlv' -or $target -match 'chunlv|game-workspace|蠢驴|陪玩') { return }
    if (Test-FileMissing $target) {
      Add-Item '快捷方式' $_.BaseName $_.FullName "目标不存在：$target" 'lnk' $_.FullName
    }
  }
}

# 2) 失效服务（跳过 Windows/Microsoft 自身）
Get-CimInstance Win32_Service -ErrorAction SilentlyContinue | ForEach-Object {
  $name = [string]$_.Name
  if (-not $name) { return }
  if ($name -match '^(Microsoft|Windows|Winmgmt|WSearch|WdNis|SecurityHealth|NvContainer|NVIDIA|Chunlv|SystemHelper)') { return }
  $exe = Expand-CmdPath ([string]$_.PathName)
  if (-not $exe) { return }
  if ($exe -like "$env:SystemRoot\*") { return }
  if (Test-FileMissing $exe) {
    Add-Item '服务' $name $exe "服务文件不存在：$exe" 'service' $name
  }
}

# 3) 失效计划任务（跳过 Microsoft 自带任务）
Get-ScheduledTask -ErrorAction SilentlyContinue | ForEach-Object {
  $task = $_
  if ([string]$task.TaskPath -like '\Microsoft\*') { return }
  if ([string]$task.TaskName -match 'Chunlv|陪玩|蠢驴') { return }
  foreach ($act in @($task.Actions)) {
    $exe = Expand-CmdPath ([string]$act.Execute)
    if (-not $exe) { continue }
    if ($exe -like "$env:SystemRoot\*") { continue }
    if (Test-FileMissing $exe) {
      $full = ([string]$task.TaskPath).TrimEnd('\') + '\' + [string]$task.TaskName
      Add-Item '计划任务' $task.TaskName $full "任务程序不存在：$exe" 'task' $full
      break
    }
  }
}

# 4) 失效卸载项（只处理 InstallLocation 明确不存在、且卸载命令不是 MSI 的）
$uninstallRoots = @(
  'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
  'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall',
  'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall'
)
foreach ($root in $uninstallRoots) {
  Get-ChildItem $root -ErrorAction SilentlyContinue | ForEach-Object {
    $key = $_
    $p = Get-ItemProperty $key.PSPath -ErrorAction SilentlyContinue
    if (-not $p -or -not $p.DisplayName) { return }
    if ($p.SystemComponent -eq 1 -or $p.ParentKeyName) { return }
    $loc = Expand-CmdPath ([string]$p.InstallLocation)
    if (-not $loc) { return }
    if (Test-Path -LiteralPath $loc) { return }
    $un = [string]$p.UninstallString
    if (-not $un) { return }
    if ($un -match 'msiexec') { return }
    Add-Item '卸载项' ([string]$p.DisplayName) ($key.PSPath -replace '^Microsoft\.PowerShell\.Core\\Registry::','') "安装目录不存在：$loc" 'reg' $key.PSPath
  }
}

$unique = $items | Sort-Object Type, Path -Unique
$jsonPath = Join-Path $desktop "deep-cleanup-$stamp.json"
$csvPath = Join-Path $desktop "deep-cleanup-$stamp.csv"
$unique | ConvertTo-Json -Depth 5 | Set-Content -Path $jsonPath -Encoding UTF8
$unique | Export-Csv -Path $csvPath -NoTypeInformation -Encoding UTF8

if ($Json) {
  $unique | ConvertTo-Json -Depth 5
  return
}

Write-Host "深度扫描完成：$($unique.Count) 项" -ForegroundColor Green
$unique | Format-Table Type, Name, Detail, Path -AutoSize
Write-Host "JSON: $jsonPath"
Write-Host "CSV:  $csvPath"

if (-not $Apply) {
  Write-Host "只扫描，没有删除任何东西。确认后加 -Apply 再执行。" -ForegroundColor Yellow
  return
}

$batch = Join-Path $QuarantineRoot $stamp
New-Item -ItemType Directory -Force -Path $batch | Out-Null
$manifest = New-Object System.Collections.ArrayList
foreach ($it in $unique) {
  if (-not $it.Safe) { continue }
  try {
    switch ($it.DeleteKind) {
      'lnk' {
        $dest = Join-Path $batch ('shortcuts\' + (Split-Path -Leaf $it.Path))
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dest) | Out-Null
        Move-Item -LiteralPath $it.Path -Destination $dest -Force -ErrorAction Stop
      }
      'service' {
        & sc.exe delete $it.Id | Out-Null
      }
      'task' {
        $leaf = Split-Path -Leaf $it.Id
        Unregister-ScheduledTask -TaskName $leaf -Confirm:$false -ErrorAction Stop
      }
      'reg' {
        $safe = ($it.Name -replace '[\\/:*?"<>|]', '_')
        $backup = Join-Path $batch ("registry\$safe.reg")
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $backup) | Out-Null
        $regPath = $it.Path -replace '^HKEY_LOCAL_MACHINE','HKLM' -replace '^HKEY_CURRENT_USER','HKCU'
        & reg.exe export $regPath $backup /y | Out-Null
        Remove-Item -LiteralPath $it.Path -Recurse -Force -ErrorAction Stop
      }
      default { }
    }
    [void]$manifest.Add([pscustomobject]@{ Type = $it.Type; Name = $it.Name; Path = $it.Path; Detail = $it.Detail; Action = $it.DeleteKind })
    Write-Host "已处理: $($it.Type) $($it.Name)" -ForegroundColor DarkYellow
  } catch {
    Write-Host "处理失败: $($it.Type) $($it.Name) : $($_.Exception.Message)" -ForegroundColor Red
  }
}
$manifest | Export-Csv -Path (Join-Path $batch 'manifest.csv') -NoTypeInformation -Encoding UTF8
Write-Host "完成。清理记录：$batch\manifest.csv" -ForegroundColor Green
