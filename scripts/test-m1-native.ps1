# Provide Windows-only operations for the M1 release smoke test.
param(
    [Parameter(Mandatory)][ValidateSet('fixture','close','sample','frame')][string]$Mode,
    [int]$AppId,
    [string]$Screenshot,
    [string]$ClientPoints,
    [ValidateRange(0, 24)][int]$ResizeSteps = 0
)
$ErrorActionPreference = 'Stop'
# The Node runner parses stdout as UTF-8 even when the system code page is GBK.
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

if ($Mode -eq 'fixture') {
    $fixtures = & (Join-Path $PSScriptRoot 'new-m0-fixtures.ps1') | Select-Object -Last 1
    $fixtures | ConvertTo-Json -Compress
    exit
}

if ($Mode -eq 'sample') {
    $processes = @(Get-CimInstance Win32_Process)
    $counters = @(Get-CimInstance Win32_PerfRawData_PerfProc_Process)
    $ids = [Collections.Generic.HashSet[int]]::new()
    $null = $ids.Add($AppId)
    # Stop traversing as soon as a pass finds no new descendants.
    do {
        $before = $ids.Count
        foreach ($record in $processes) {
            if ($ids.Contains([int]$record.ParentProcessId)) { $null = $ids.Add([int]$record.ProcessId) }
        }
    } while ($ids.Count -gt $before)
    @($counters | Where-Object { $ids.Contains([int]$_.IDProcess) } |
        Select-Object IDProcess,Name,WorkingSetPrivate) | ConvertTo-Json -Compress
    exit
}

if ($Mode -eq 'frame') {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

// Read actual native frame geometry and hit-test without moving the user's pointer.
public static class BambooLeafFrameProbe {
    [StructLayout(LayoutKind.Sequential)]
    public struct Rect { public int left, top, right, bottom; }
    [StructLayout(LayoutKind.Sequential)]
    public struct Point { public int x, y; }
    [DllImport("user32.dll")]
    public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")]
    public static extern uint GetDpiForWindow(IntPtr hwnd);
    [DllImport("user32.dll")]
    public static extern int GetWindowLongW(IntPtr hwnd, int index);
    [DllImport("user32.dll")]
    public static extern bool PrintWindow(IntPtr hwnd, IntPtr dc, uint flags);
    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll")]
    public static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int width, int height, uint flags);
    [DllImport("user32.dll")]
    public static extern bool ClientToScreen(IntPtr hwnd, ref Point point);
    [DllImport("dwmapi.dll")]
    public static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out Rect rect, int size);
    [DllImport("user32.dll")]
    private static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint message, IntPtr wp, IntPtr lp,
        uint options, uint timeout, out IntPtr result);

    // Return the Win32 hit-test result at one physical screen point, with a bounded wait.
    public static int Hit(IntPtr hwnd, int x, int y) {
        IntPtr result;
        int position = (x & 0xffff) | (y << 16);
        if (SendMessageTimeout(hwnd, 0x84, IntPtr.Zero, new IntPtr(position), 2, 2000, out result) == IntPtr.Zero)
            return -1;
        return result.ToInt32();
    }
}
'@
    $app = Get-Process -Id $AppId
    $hwnd = $app.MainWindowHandle
    if ($hwnd -eq [IntPtr]::Zero) { throw 'Test window has no native handle.' }
    $prior = [BambooLeafFrameProbe]::SetThreadDpiAwarenessContext([IntPtr](-4))
    try {
        $bounds = [BambooLeafFrameProbe+Rect]::new()
        $buttons = [BambooLeafFrameProbe+Rect]::new()
        $client = [BambooLeafFrameProbe+Point]::new()
        if (![BambooLeafFrameProbe]::GetWindowRect($hwnd, [ref]$bounds)) { throw 'Unable to read the fixture window bounds.' }
        $initialWidth = $bounds.right - $bounds.left
        $resizeWidths = @()
        if ($ResizeSteps -gt 0) {
            # Send the actual HWND through a rapid shrink and expansion without moving or activating it.
            $height = $bounds.bottom - $bounds.top
            $stride = [Math]::Max(1, [int][Math]::Floor(($initialWidth - 660) / $ResizeSteps))
            $stride = [Math]::Min(16, $stride)
            $resizeSequence = @(1..$ResizeSteps) + @(($ResizeSteps - 1)..0)
            foreach ($step in $resizeSequence) {
                $windowWidth = $initialWidth - $step * $stride
                if (![BambooLeafFrameProbe]::SetWindowPos($hwnd, [IntPtr]::Zero, 0, 0, $windowWidth, $height, 0x16) -or
                    ![BambooLeafFrameProbe]::GetWindowRect($hwnd, [ref]$bounds)) { throw 'Native resize failed.' }
                $resizeWidths += $bounds.right - $bounds.left
                Start-Sleep -Milliseconds 12
            }
        }
        if (![BambooLeafFrameProbe]::ClientToScreen($hwnd, [ref]$client)) {
            throw 'Unable to locate the fixture client area.'
        }
        # GWL_STYLE and WS_CAPTION identify whether the HWND still owns a system title bar.
        $hasCaption = ([BambooLeafFrameProbe]::GetWindowLongW($hwnd, -16) -band 0x00c00000) -eq 0x00c00000
        if ($hasCaption -and [BambooLeafFrameProbe]::DwmGetWindowAttribute($hwnd, 5, [ref]$buttons, 16) -ne 0) {
            throw 'Unable to read DWM test window geometry.'
        }
        $clientHits = if ($ClientPoints) {
            # The runner supplies physical client coordinates as comma-separated pairs.
            foreach ($point in $ClientPoints.Split(';')) {
                $coordinates = $point.Split(',')
                [BambooLeafFrameProbe]::Hit($hwnd, $client.x + [int]$coordinates[0], $client.y + [int]$coordinates[1])
            }
        }
        $buttonY = $bounds.top + [int](($buttons.top + $buttons.bottom) / 2)
        $buttonWidth = ($buttons.right - $buttons.left) / 3
        if ($Screenshot) {
            # Render only the fixture HWND. The user's other windows can overlap its screen bounds.
            Add-Type -AssemblyName System.Drawing
            $width = $bounds.right - $bounds.left
            $height = $bounds.bottom - $bounds.top
            $bitmap = [Drawing.Bitmap]::new($width, $height)
            $graphics = [Drawing.Graphics]::FromImage($bitmap)
            try {
                $dc = $graphics.GetHdc()
                try { $rendered = [BambooLeafFrameProbe]::PrintWindow($hwnd, $dc, 2) }
                finally { $graphics.ReleaseHdc($dc) }
                if ($rendered) { $bitmap.Save($Screenshot, [Drawing.Imaging.ImageFormat]::Png) }
            } finally {
                $graphics.Dispose()
                $bitmap.Dispose()
            }
        }
        [pscustomobject]@{
            Bounds = @($bounds.left, $bounds.top, $bounds.right, $bounds.bottom)
            ButtonBounds = @($buttons.left, $buttons.top, $buttons.right, $buttons.bottom)
            Dpi = [BambooLeafFrameProbe]::GetDpiForWindow($hwnd)
            ClientTop = $client.y - $bounds.top
            HasCaption = $hasCaption
            ClientHits = @($clientHits)
            InitialWidth = $initialWidth
            ResizeWidths = $resizeWidths
            Minimize = $(if ($hasCaption) { [BambooLeafFrameProbe]::Hit($hwnd, $bounds.left + $buttons.left + [int](0.5 * $buttonWidth), $buttonY) })
            Maximize = $(if ($hasCaption) { [BambooLeafFrameProbe]::Hit($hwnd, $bounds.left + $buttons.left + [int](1.5 * $buttonWidth), $buttonY) })
            Close = $(if ($hasCaption) { [BambooLeafFrameProbe]::Hit($hwnd, $bounds.left + $buttons.left + [int](2.5 * $buttonWidth), $buttonY) })
            TopBorder = [BambooLeafFrameProbe]::Hit($hwnd, [int](($bounds.left + $bounds.right) / 2), $bounds.top + 2)
        } | ConvertTo-Json -Compress
    } finally {
        if ($prior -ne [IntPtr]::Zero) { [void][BambooLeafFrameProbe]::SetThreadDpiAwarenessContext($prior) }
    }
    exit
}

if ($Mode -eq 'close') {
    $app = Get-Process -Id $AppId
    if (!$app.CloseMainWindow()) { throw 'The test window did not accept a close request.' }
    exit
}
