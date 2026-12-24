# Starts the local usage proxy when you sign in to Windows. No administrator rights needed.
#   .\scripts\install-proxy-autostart.ps1 -Upstream "gpu=http://HOST:8085","local=http://127.0.0.1:11434"
#   .\scripts\install-proxy-autostart.ps1 -Remove
# Upstreams are added to those already in your start-ollama-proxy.cmd.
param(
  [string[]]$Upstream = @(),
  [switch]$Remove
)
$ErrorActionPreference = "Stop"
$shortcutPath = Join-Path ([Environment]::GetFolderPath("Startup")) "Token Usage Proxy.lnk"

if ($Remove) {
  if (Test-Path $shortcutPath) { Remove-Item $shortcutPath }
  "Autostart removed."
  return
}

$launcher = Join-Path $PSScriptRoot "start-ollama-proxy.cmd"
if (-not (Test-Path $launcher)) {
  throw "Create scripts\start-ollama-proxy.cmd from the .example file first."
}
foreach ($item in $Upstream) {
  if ($item -notmatch '^[\w.-]+=https?://[\w.:\[\]/-]+$') { throw "Expected NAME=URL, received: $item" }
}
$shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcutPath)
$shortcut.TargetPath = $launcher
$shortcut.Arguments = ($Upstream | ForEach-Object { "--upstream $_" }) -join " "
$shortcut.WorkingDirectory = Split-Path $PSScriptRoot
$shortcut.WindowStyle = 7
$shortcut.Description = "Token Usage local proxy"
$shortcut.Save()
"Autostart installed: $shortcutPath"
