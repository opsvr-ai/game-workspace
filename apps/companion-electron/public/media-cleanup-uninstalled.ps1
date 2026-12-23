# 清理用户目录里的图片 / 视频：默认只扫描；-Apply 移动到隔离目录，不直接删除
[CmdletBinding()]
param(
  [switch]$Apply,
  [string]$QuarantineRoot = '',
  [int]$MaxFiles = 200000,
  [switch]$Json
)

$ErrorActionPreference = 'SilentlyContinue'
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$desktop = [Environment]::GetFolderPath('Desktop')
if (-not $QuarantineRoot) {
  $QuarantineRoot = Join-Path $desktop '蠢驴电竞-媒体清理'
}
$exts = @(
  '.jpg','.jpeg','.png','.gif','.bmp','.webp','.heic','.heif','.tif','.tiff','.raw','.cr2','.nef','.arw',
  '.mp4','.mov','.avi','.mkv','.wmv','.flv','.webm','.m4v','.mpg','.mpeg','.3gp','.ts','.mts','.m2ts'
)

# 只扫用户目录，不碰 Windows / Program Files / ProgramData
$roots = New-Object System.Collections.Generic.List[string]
$userRoot = Join-Path $env:SystemDrive 'Users'
if (Test-Path -LiteralPath $userRoot) {
  Get-ChildItem -LiteralPath $userRoot -Directory -ErrorAction SilentlyContinue | ForEach-Object {
    $profile = $_.FullName
    foreach ($name in @('Desktop','Documents','Downloads','Pictures','Videos')) {
      $p = Join-Path $profile $name
      if (Test-Path -LiteralPath $p) { [void]$roots.Add($p) }
    }
    $oneDrive = Join-Path $profile 'OneDrive'
    if (Test-Path -LiteralPath $oneDrive) {
      foreach ($name in @('Desktop','Documents','Pictures','Videos')) {
        $p = Join-Path $oneDrive $name
        if (Test-Path -LiteralPath $p) { [void]$roots.Add($p) }
      }
    }
  }
}
$public = Join-Path $userRoot 'Public'
if (Test-Path -LiteralPath $public) {
  foreach ($name in @('Desktop','Documents','Downloads','Pictures','Videos')) {
    $p = Join-Path $public $name
    if (Test-Path -LiteralPath $p) { [void]$roots.Add($p) }
  }
}

$items = New-Object System.Collections.ArrayList
$count = 0
foreach ($root in ($roots | Sort-Object -Unique)) {
  if (-not (Test-Path -LiteralPath $root)) { continue }
  Get-ChildItem -LiteralPath $root -Recurse -File -Force -ErrorAction SilentlyContinue | ForEach-Object {
    if ($count -ge $MaxFiles) { return }
    if ($_.FullName -like "$QuarantineRoot\*") { return }
    $ext = $_.Extension.ToLowerInvariant()
    if ($exts -notcontains $ext) { return }
    $count++
    [void]$items.Add([pscustomobject]@{
      Name = $_.Name
      Path = $_.FullName
      Type = if ($ext -match '^\.(mp4|mov|avi|mkv|wmv|flv|webm|m4v|mpg|mpeg|3gp|ts|mts|m2ts)$') { '视频' } else { '图片' }
      SizeMB = [math]::Round($_.Length / 1MB, 2)
      Modified = $_.LastWriteTime.ToString('yyyy-MM-dd HH:mm')
    })
  }
}

$unique = $items | Sort-Object Path -Unique
$jsonPath = Join-Path $desktop "media-cleanup-$stamp.json"
$csvPath = Join-Path $desktop "media-cleanup-$stamp.csv"
$unique | ConvertTo-Json -Depth 4 | Set-Content -Path $jsonPath -Encoding UTF8
$unique | Export-Csv -Path $csvPath -NoTypeInformation -Encoding UTF8
$totalMB = 0
if ($unique.Count -gt 0) { $totalMB = [math]::Round((($unique | Measure-Object -Property SizeMB -Sum).Sum), 1) }

if ($Json) {
  $unique | ConvertTo-Json -Depth 4
  return
}

Write-Host "扫描完成：图片/视频 $($unique.Count) 个，共 $totalMB MB" -ForegroundColor Green
Write-Host "JSON: $jsonPath"
Write-Host "CSV:  $csvPath"

if (-not $Apply) {
  Write-Host "只扫描，没有移动/删除任何文件。" -ForegroundColor Yellow
  return
}

$batch = Join-Path $QuarantineRoot $stamp
New-Item -ItemType Directory -Force -Path $batch | Out-Null
$manifest = New-Object System.Collections.ArrayList
foreach ($it in $unique) {
  if (-not (Test-Path -LiteralPath $it.Path)) { continue }
  $drive = ($it.Path.Substring(0, 1)).ToUpperInvariant()
  $dest = Join-Path (Join-Path $batch $drive) ($it.Path.Substring(3))
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dest) | Out-Null
  try {
    Move-Item -LiteralPath $it.Path -Destination $dest -Force -ErrorAction Stop
    [void]$manifest.Add([pscustomobject]@{ Original = $it.Path; Quarantined = $dest; Type = $it.Type })
  } catch {
    Write-Host "移动失败: $($it.Path) : $($_.Exception.Message)" -ForegroundColor Red
  }
}
$manifest | Export-Csv -Path (Join-Path $batch 'manifest.csv') -NoTypeInformation -Encoding UTF8
$restore = @(
  '# 还原图片/视频到原位置',
  '$ErrorActionPreference = ''Stop''',
  '$here = Split-Path -Parent $MyInvocation.MyCommand.Path',
  '$items = Import-Csv (Join-Path $here ''manifest.csv'')',
  'foreach ($i in $items) {',
  '  if (Test-Path -LiteralPath $i.Quarantined) {',
  '    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $i.Original) | Out-Null',
  '    Move-Item -LiteralPath $i.Quarantined -Destination $i.Original -Force',
  '  }',
  '}'
) -join "`r`n"
[IO.File]::WriteAllText((Join-Path $batch 'restore.ps1'), $restore, (New-Object Text.UTF8Encoding $false))
Write-Host "已移动 $($manifest.Count) 个文件到：$batch" -ForegroundColor Green
Write-Host "还原脚本：$batch\restore.ps1"
