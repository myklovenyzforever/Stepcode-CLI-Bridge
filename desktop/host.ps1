# Only watch foreground window geometry. No window contents or other processes' command lines.
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class BridgeWindow {
    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int left, top, right, bottom; }
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr win, out int pid);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr win, out RECT rect);
    [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr mode);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr win);
}
'@
try { [void][BridgeWindow]::SetThreadDpiAwarenessContext([IntPtr](-4)) } catch {}
$owner = [int]0
$rect = New-Object BridgeWindow+RECT
$previous = ''
while ($true) {
    $hwnd = [BridgeWindow]::GetForegroundWindow()
    if ($hwnd -ne [IntPtr]::Zero -and [BridgeWindow]::GetWindowRect($hwnd, [ref]$rect)) {
        [void][BridgeWindow]::GetWindowThreadProcessId($hwnd, [ref]$owner)
        if ($owner -ne $lastOwner) {
            $processName = (Get-Process -Id $owner -ErrorAction SilentlyContinue).ProcessName
            $lastOwner = $owner
        }
        $line = @($owner, $processName, $rect.left, $rect.top, $rect.right, $rect.bottom, [int][BridgeWindow]::IsIconic($hwnd)) -join '|'
        if ($line -ne $previous) {
            [Console]::WriteLine($line)
            $previous = $line
        }
    }
    Start-Sleep -Milliseconds 240
}
