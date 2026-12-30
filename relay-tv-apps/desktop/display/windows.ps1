# Windows display modes, started by display-rate.cjs with the centre of Relay's window in screen pixels.
#   list <x> <y>          prints { current, modes }
#   hold <x> <y> <rate>   switches (temporarily: nothing is stored), then waits for its input to close and
#                         puts the stored mode back.
param([string]$Action, [int]$X, [int]$Y, [int]$Rate = 0)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class RelayDisplay {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct DEVMODE {
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmDeviceName;
    public ushort dmSpecVersion, dmDriverVersion, dmSize, dmDriverExtra; public uint dmFields;
    public int dmPositionX, dmPositionY; public uint dmDisplayOrientation, dmDisplayFixedOutput;
    public short dmColor, dmDuplex, dmYResolution, dmTTOption, dmCollate;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string dmFormName;
    public ushort dmLogPixels; public uint dmBitsPerPel, dmPelsWidth, dmPelsHeight, dmDisplayFlags, dmDisplayFrequency;
    public uint dmICMMethod, dmICMIntent, dmMediaType, dmDitherType, dmReserved1, dmReserved2, dmPanningWidth, dmPanningHeight;
  }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct MONITORINFOEX { public int cbSize; public RECT rcMonitor, rcWork; public uint dwFlags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string szDevice; }
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern IntPtr MonitorFromPoint(POINT p, uint flags);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFOEX i);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern bool EnumDisplaySettings(string device, int mode, ref DEVMODE d);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int ChangeDisplaySettingsEx(string device, ref DEVMODE d, IntPtr hwnd, uint flags, IntPtr p);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "ChangeDisplaySettingsEx")] public static extern int Restore(string device, IntPtr d, IntPtr hwnd, uint flags, IntPtr p);
  public static string Device(int x, int y) { SetProcessDPIAware(); var p = new POINT { X = x, Y = y }; var i = new MONITORINFOEX(); i.cbSize = Marshal.SizeOf(i); GetMonitorInfo(MonitorFromPoint(p, 2), ref i); return i.szDevice; }
  public static DEVMODE Empty() { var d = new DEVMODE(); d.dmSize = (ushort)Marshal.SizeOf(typeof(DEVMODE)); return d; }
}
'@
$device = [RelayDisplay]::Device($X, $Y)
$current = [RelayDisplay]::Empty()
[void][RelayDisplay]::EnumDisplaySettings($device, -1, [ref]$current)
if ($Action -eq 'hold') {
  $current.dmDisplayFrequency = $Rate
  $current.dmFields = 0x400000 # only the frequency
  $code = [RelayDisplay]::ChangeDisplaySettingsEx($device, [ref]$current, [IntPtr]::Zero, 4, [IntPtr]::Zero) # CDS_FULLSCREEN
  [Console]::Out.WriteLine("{`"code`":$code}")
  [Console]::Out.Flush()
  if ($code -eq 0) { try { [void][Console]::In.ReadToEnd() } finally { [void][RelayDisplay]::Restore($device, [IntPtr]::Zero, [IntPtr]::Zero, 0, [IntPtr]::Zero) } }
  return
}
function Describe($mode) { @{ id = [int]$mode.dmDisplayFrequency; width = [int]$mode.dmPelsWidth; height = [int]$mode.dmPelsHeight; rate = [int]$mode.dmDisplayFrequency } }
$modes = @(); $seen = @{}
for ($i = 0; ; $i++) {
  $mode = [RelayDisplay]::Empty()
  if (-not [RelayDisplay]::EnumDisplaySettings($device, $i, [ref]$mode)) { break }
  $same = $mode.dmPelsWidth -eq $current.dmPelsWidth -and $mode.dmPelsHeight -eq $current.dmPelsHeight -and $mode.dmBitsPerPel -eq $current.dmBitsPerPel -and ($mode.dmDisplayFlags -band 2) -eq 0
  if ($same -and -not $seen[$mode.dmDisplayFrequency]) { $seen[$mode.dmDisplayFrequency] = 1; $modes += Describe $mode }
}
@{ current = (Describe $current); modes = $modes } | ConvertTo-Json -Compress -Depth 4
