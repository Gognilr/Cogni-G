param([string]$Button = '开发调试', [int]$TimeoutSec = 240)
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class M { [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
 [DllImport("user32.dll")] public static extern void mouse_event(uint f,uint x,uint y,uint d,UIntPtr e);
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); }
"@
$deadline = (Get-Date).AddSeconds($TimeoutSec)
$root = [System.Windows.Automation.AutomationElement]::RootElement
$tc = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, '工智策 · 首次启动')
$bc = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, $Button)
while ((Get-Date) -lt $deadline) {
  $w = $root.FindFirst([System.Windows.Automation.TreeScope]::Children, $tc)
  if ($w) {
    $b = $w.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $bc)
    if ($b) {
      [M]::SetForegroundWindow([IntPtr]$w.Current.NativeWindowHandle) | Out-Null
      Start-Sleep -Milliseconds 400
      $r = $b.Current.BoundingRectangle
      [M]::SetCursorPos([int]($r.X + $r.Width / 2), [int]($r.Y + $r.Height / 2)) | Out-Null
      [M]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero); [M]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
      Start-Sleep -Seconds 2
      if (-not $root.FindFirst([System.Windows.Automation.TreeScope]::Children, $tc)) { Write-Output ('CLICKED ' + $Button); exit 0 }
    }
  }
  Start-Sleep -Milliseconds 500
}
Write-Output 'TIMEOUT'; exit 2
