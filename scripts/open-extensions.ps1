$extensionPath = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\extension'))

Set-Clipboard -Value $extensionPath

$chrome = Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'
if (-not (Test-Path $chrome)) {
  $chrome = Join-Path ${env:ProgramFiles(x86)} 'Google\Chrome\Application\chrome.exe'
}

if (Test-Path $chrome) {
  Start-Process -FilePath $chrome -ArgumentList 'chrome://extensions'
} else {
  Start-Process 'chrome://extensions'
}

Write-Host "Extension folder copied to clipboard: $extensionPath"
Write-Host 'In chrome://extensions: enable Developer mode, click Load unpacked, then paste the path.'
