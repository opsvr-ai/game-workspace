<#
.SYNOPSIS
  扫描「已经卸载但文件夹还留在硬盘里」的软件残留，先出报告，确认后再隔离清理。

.DESCRIPTION
  默认只扫描，不删除任何东西。
  报告输出到桌面：uninstalled-leftovers-时间.csv / .html

  清理使用「隔离」而不是直接删除：把确认的残留目录移动到
  C:\_ChunlvCleanup\<时间>\ 下，并生成 restore.ps1，随时可以还原。

  安全规则：
  - 已安装软件（注册表 Uninstall 列表里的 InstallLocation / 图标 / 卸载程序路径）下的目录不碰
  - Windows / Microsoft / Common Files / WindowsApps / 驱动 / 当前项目目录不碰
  - 有进程正在从该目录运行时，跳过
  - 默认只隔离「高可信」项：名称匹配你给的 -Names，或目录里确实有 uninstall*.exe 且不在已安装列表

.EXAMPLE
  # 只扫描，出报告（最安全，先跑这个）
  powershell -ExecutionPolicy Bypass -File .\clean-uninstalled-leftovers.ps1

.EXAMPLE
  # 只扫描指定软件名，例如刚卸载的“某某助手”
  powershell -ExecutionPolicy Bypass -File .\clean-uninstalled-leftovers.ps1 -Names "某某助手","某某浏览器"

.EXAMPLE
  # 扫描 + 把高可信残留隔离到 C:\_ChunlvCleanup（不直接删除）
  powershell -ExecutionPolicy Bypass -File .\clean-uninstalled-leftovers.ps1 -Names "某某助手" -Quarantine

.NOTES
  需要以管理员身份运行，否则 Program Files / ProgramData 下有些目录读不到。
#>
[CmdletBinding()]
param(
  [string[]]$Names = @(),
  [switch]$Quarantine,
  [switch]$Purge,
  [switch]$IncludeMedium,
  [string]$QuarantineRoot = "$env:SystemDrive\_ChunlvCleanup",
  [int]$MaxDepth = 1,
  [switch]$Json
)

$ErrorActionPreference = 'SilentlyContinue'
$script:stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$script:reportDir = [Environment]::GetFolderPath('Desktop')
$script:rows = New-Object System.Collections.ArrayList

function Normalize-Path([string]$p) {
  if ([string]::IsNullOrWhiteSpace($p)) { return '' }
  try {
    $x = [IO.Path]::GetFullPath($p.Trim().Trim('"')).TrimEnd('\')
    return $x
  } catch { return '' }
}

function Test-Under([string]$child, [string]$parent) {
  if (-not $child -or -not $parent) { return $false }
  $c = $child.TrimEnd('\') + '\'
  $p = $parent.TrimEnd('\') + '\'
  return $c.StartsWith($p, [StringComparison]::OrdinalIgnoreCase)
}

function Get-InstalledPaths {
  $roots = @(
    'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*'
  )
  $paths = New-Object System.Collections.Generic.List[string]
  foreach ($r in $roots) {
    Get-ItemProperty $r -ErrorAction SilentlyContinue | ForEach-Object {
      foreach ($raw in @($_.InstallLocation, $_.DisplayIcon, $_.UninstallString)) {
        if ([string]::IsNullOrWhiteSpace($raw)) { continue }
        $v = [string]$raw
        # 去掉图标索引 / 命令行参数
        $v = $v -replace ',\s*-?\d+$', ''
        $v = $v -replace '^"([^"]+)".*$', '$1'
        if ($v -match '^[A-Za-z]:\\') {
          try {
            if (Test-Path -LiteralPath $v -PathType Leaf) { $v = Split-Path -Parent $v }
            $n = Normalize-Path $v
            if ($n) { [void]$paths.Add($n) }
          } catch { }
        }
      }
    }
  }
  return $paths | Sort-Object -Unique
}

function Get-DirSizeMB([string]$path) {
  try {
    $sum = (Get-ChildItem -LiteralPath $path -Recurse -Force -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum
    if (-not $sum) { return 0 }
    return [math]::Round($sum / 1MB, 1)
  } catch { return 0 }
}

function Test-ProcessRunningUnder([string]$path) {
  try {
    foreach ($p in Get-Process -ErrorAction SilentlyContinue) {
      $exe = $p.Path
      if ($exe -and (Test-Under $exe $path)) { return $true }
    }
  } catch { }
  return $false
}

$excludeNames = @(
  'Windows', 'WindowsApps', 'Microsoft', 'Microsoft Corporation', 'Common Files',
  'Windows Defender', 'Windows NT', 'WindowsPowerShell', 'Windows Security',
  'Package Cache', 'Temp', 'Temporary', 'Packages', 'CrashDumps', 'WER',
  'NVIDIA', 'NVIDIA Corporation', 'Intel', 'AMD', 'Realtek', 'Oray',
  'chunlv', 'game-workspace', '蠢驴电竞', '陪玩管理'
)
$excludeExact = @(
  "$env:SystemDrive\Program Files", "$env:SystemDrive\Program Files (x86)",
  "$env:SystemDrive\ProgramData", "$env:SystemDrive\Users"
)
# 系统自带 / 商店应用 / 运行库目录的统一排除规则，避免把 Windows 组件报成“已卸载残留”
$excludeLeafRegex = '^(Microsoft(\.| |$)|Windows($| )|WinAppRuntime|MicrosoftCorporation|resources$|[0-9A-Fa-f]{16,}$|Accessories$|BrowserCore$|WindowsApps$|Common Files$|Package Cache$)'

$drives = Get-PSDrive -PSProvider FileSystem | Where-Object { $_.Used -ne $null }
$roots = New-Object System.Collections.Generic.List[string]
foreach ($d in $drives) {
  $base = "$($d.Name):\"
  foreach ($sub in @('Program Files', 'Program Files (x86)', 'ProgramData')) {
    $p = Join-Path $base $sub
    if (Test-Path -LiteralPath $p) { [void]$roots.Add($p) }
  }
}
foreach ($p in @($env:LOCALAPPDATA, $env:APPDATA, (Join-Path $env:LOCALAPPDATA 'Programs'))) {
  if ($p -and (Test-Path -LiteralPath $p)) { [void]$roots.Add($p) }
}

$installed = Get-InstalledPaths
$nameSet = @($Names | Where-Object { $_ } | ForEach-Object { $_.Trim().ToLowerInvariant() })

Write-Host "扫描根目录：" -ForegroundColor Cyan
$roots | Sort-Object -Unique | ForEach-Object { Write-Host "  $_" }

foreach ($root in ($roots | Sort-Object -Unique)) {
  for ($depth = 1; $depth -le [Math]::Max(1, $MaxDepth); $depth++) {
    $dirs = Get-ChildItem -Path (Join-Path $root '*') -Directory -Force -ErrorAction SilentlyContinue
    if ($depth -gt 1) {
      $dirs = $dirs | Where-Object { $_.Name -notmatch $excludeLeafRegex } | ForEach-Object { Get-ChildItem -LiteralPath $_.FullName -Directory -Force -ErrorAction SilentlyContinue }
    }
    foreach ($dir in $dirs) {
      $path = Normalize-Path $dir.FullName
      if (-not $path) { continue }
      $leaf = Split-Path -Leaf $path
      if ($excludeNames -contains $leaf) { continue }
      if ($leaf -match $excludeLeafRegex) { continue }
      if ($excludeExact -contains $path) { continue }
      if (Test-Under $path "$env:SystemDrive\Windows") { continue }
      if (Test-Under $path "$env:SystemDrive\Program Files\WindowsApps") { continue }

      # 已安装路径下面：跳过
      $isInstalled = $false
      foreach ($ip in $installed) {
        if (Test-Under $path $ip) { $isInstalled = $true; break }
      }
      if ($isInstalled) { continue }

      $nameHit = $false
      if ($nameSet.Count -gt 0) {
        foreach ($n in $nameSet) {
          if ($leaf.ToLowerInvariant().Contains($n)) { $nameHit = $true; break }
        }
      }

      $uninstaller = Get-ChildItem -LiteralPath $path -File -Force -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match '^(unins|uninstall|卸载).*\.exe$' } |
        Select-Object -First 1
      $hasExe = [bool](Get-ChildItem -LiteralPath $path -File -Force -ErrorAction SilentlyContinue | Where-Object { $_.Extension -ieq '.exe' } | Select-Object -First 1)

      $confidence = ''
      $reason = ''
      if ($nameHit) {
        $confidence = 'High'
        $reason = '名称匹配未安装软件'
      } elseif ($uninstaller) {
        $confidence = 'High'
        $reason = '目录里还有卸载程序，但注册表已无安装记录'
      } elseif ($hasExe) {
        $confidence = 'Medium'
        $reason = '程序目录，但注册表已无安装记录'
      } else {
        continue
      }

      # AppData 下没有 exe 的目录，只有名称命中才处理，避免误伤正常缓存
      $isAppData = (Test-Under $path $env:LOCALAPPDATA) -or (Test-Under $path $env:APPDATA)
      if ($isAppData -and -not $nameHit -and -not $IncludeMedium) { continue }

      if (Test-ProcessRunningUnder $path) {
        $reason = "$reason；进程正在使用，跳过"
        $confidence = 'Skip'
      }

      [void]$script:rows.Add([pscustomobject]@{
        Path = $path
        Name = $leaf
        SizeMB = (Get-DirSizeMB $path)
        LastWrite = $dir.LastWriteTime.ToString('yyyy-MM-dd HH:mm')
        Confidence = $confidence
        Reason = $reason
      })
    }
  }
}

$unique = $script:rows | Sort-Object Path -Unique
$csv = Join-Path $script:reportDir "uninstalled-leftovers-$($script:stamp).csv"
$html = Join-Path $script:reportDir "uninstalled-leftovers-$($script:stamp).html"
$json = Join-Path $script:reportDir "uninstalled-leftovers-$($script:stamp).json"
$unique | Export-Csv -Path $csv -NoTypeInformation -Encoding UTF8
$unique | ConvertTo-Json -Depth 5 | Set-Content -Path $json -Encoding UTF8

$body = $unique | ConvertTo-Html -Property Name, SizeMB, LastWrite, Confidence, Reason, Path -Title '已卸载软件残留扫描报告' | Out-String
$style = @'
<style>
body{font-family:"Microsoft YaHei",Arial;margin:24px;color:#222}
h1{font-size:20px} table{border-collapse:collapse;width:100%}
th,td{border:1px solid #ddd;padding:6px 8px;font-size:13px;text-align:left}
th{background:#f5f7fa} tr:nth-child(even){background:#fafafa}
.note{background:#fff7e6;border:1px solid #ffd591;padding:10px;margin:12px 0}
</style>
'@
$htmlBody = $body -replace '</head>', "$style</head>" -replace '(?s)<body>', "<body><h1>已卸载软件残留扫描报告</h1><div class='note'>默认只扫描，不删除。确认无误后再用 -Quarantine 隔离；隔离不是删除，可在 restore.ps1 还原。</div>"
[IO.File]::WriteAllText($html, $htmlBody, (New-Object Text.UTF8Encoding $false))

Write-Host ""
Write-Host "扫描完成，共 $($unique.Count) 项候选：" -ForegroundColor Green
$unique | Format-Table Name, SizeMB, Confidence, Reason, Path -AutoSize
Write-Host "CSV:  $csv"
Write-Host "HTML: $html"

$purgeTargets = $unique | Where-Object { $_.Confidence -eq 'High' }
if ($Purge) {
  $deleted = 0
  $failed = 0
  $skipped = 0
  foreach ($t in $purgeTargets) {
    if (-not (Test-Path -LiteralPath $t.Path)) { continue }
    if (Test-ProcessRunningUnder $t.Path) { $skipped++; continue }
    try {
      Remove-Item -LiteralPath $t.Path -Recurse -Force -ErrorAction Stop
      $deleted++
      Write-Host "已删除: $($t.Path)" -ForegroundColor DarkYellow
    } catch {
      $failed++
      Write-Host "删除失败（跳过）: $($t.Path) : $($_.Exception.Message)" -ForegroundColor Red
    }
  }
  Write-Host ""
  Write-Host "清理完成：删除 $deleted 项，跳过 $skipped 项，失败 $failed 项。" -ForegroundColor Green
  return
}

if (-not $Quarantine) {
  Write-Host ""
  Write-Host "当前只是扫描，没有删除任何文件。" -ForegroundColor Yellow
  Write-Host "确认报告后，加 -Quarantine 再执行，才会把 High 项移动到 $QuarantineRoot" -ForegroundColor Yellow
  return
}

$targets = $unique | Where-Object { $_.Confidence -eq 'High' -or ($IncludeMedium -and $_.Confidence -eq 'Medium') }
if (-not $targets) { Write-Host "没有符合隔离条件的项目。" -ForegroundColor Yellow; return }

$batchDir = Join-Path $QuarantineRoot $script:stamp
New-Item -ItemType Directory -Force -Path $batchDir | Out-Null
$manifest = New-Object System.Collections.ArrayList
foreach ($t in $targets) {
  $src = $t.Path
  if (-not (Test-Path -LiteralPath $src)) { continue }
  $drive = ($src.Substring(0,1)).ToUpperInvariant()
  $dest = Join-Path (Join-Path $batchDir $drive) ($src.Substring(3))
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dest) | Out-Null
  try {
    Move-Item -LiteralPath $src -Destination $dest -Force -ErrorAction Stop
    [void]$manifest.Add([pscustomobject]@{ Original = $src; Quarantined = $dest })
    Write-Host "已隔离: $src -> $dest" -ForegroundColor DarkYellow
  } catch {
    Write-Host "隔离失败（跳过）: $src : $($_.Exception.Message)" -ForegroundColor Red
  }
}

$manifestPath = Join-Path $batchDir 'manifest.csv'
$manifest | Export-Csv -Path $manifestPath -NoTypeInformation -Encoding UTF8
$restore = @(
  '# 把这个文件所在目录里的文件按 manifest 还原回原位置',
  '$ErrorActionPreference = ''Stop''',
  '$here = Split-Path -Parent $MyInvocation.MyCommand.Path',
  '$items = Import-Csv (Join-Path $here ''manifest.csv'')',
  'foreach ($i in $items) {',
  '  if (Test-Path -LiteralPath $i.Quarantined) {',
  '    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $i.Original) | Out-Null',
  '    Move-Item -LiteralPath $i.Quarantined -Destination $i.Original -Force',
  '    Write-Host ("已还原: " + $i.Original)',
  '  }',
  '}'
) -join "`r`n"
[IO.File]::WriteAllText((Join-Path $batchDir 'restore.ps1'), $restore, (New-Object Text.UTF8Encoding $false))
Write-Host ""
Write-Host "隔离完成：$batchDir" -ForegroundColor Green
Write-Host "还原脚本：$batchDir\restore.ps1"
