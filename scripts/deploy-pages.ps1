$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$deployDir = Join-Path $repoRoot '.deploy-gh-pages'
$distDir = Join-Path $repoRoot 'dist'
$branchName = 'gh-pages'
$basePath = '/majong/'

function Assert-InsideRepo([string] $path) {
  $resolvedRepo = [System.IO.Path]::GetFullPath($repoRoot)
  $resolvedPath = [System.IO.Path]::GetFullPath($path)

  if (-not $resolvedPath.StartsWith($resolvedRepo, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "Refusing to operate outside repo root: $resolvedPath"
  }
}

Assert-InsideRepo $deployDir
Assert-InsideRepo $distDir

Write-Host 'Building GitHub Pages bundle...'
$env:VITE_PUBLIC_BASE = $basePath
& npm.cmd run build:pages
Remove-Item Env:VITE_PUBLIC_BASE

if (-not (Test-Path $distDir)) {
  throw 'dist directory was not created by the build.'
}

if (Test-Path $deployDir) {
  Remove-Item -Recurse -Force $deployDir
}

Write-Host 'Preparing gh-pages worktree...'
& git worktree add --force -B $branchName $deployDir

Get-ChildItem -Force $deployDir |
  Where-Object { $_.Name -ne '.git' } |
  Remove-Item -Recurse -Force

Copy-Item -Path (Join-Path $distDir '*') -Destination $deployDir -Recurse -Force
New-Item -ItemType File -Path (Join-Path $deployDir '.nojekyll') -Force | Out-Null

Push-Location $deployDir
try {
  & git add .
  & git commit -m "Deploy GitHub Pages" 2>$null
  if ($LASTEXITCODE -ne 0) {
    Write-Host 'No content changes to commit.'
  }
  else {
    Write-Host 'Created deploy commit.'
  }

  Write-Host 'Pushing gh-pages branch...'
  & git push origin $branchName --force
}
finally {
  Pop-Location
  & git worktree remove $deployDir --force
}
