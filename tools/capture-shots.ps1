# WordBook demo screenshot generator (double-click capture-shots.bat, or right-click this file > Run with PowerShell)
# Opens each of the 5 demo pages (shots/*.html entry pages -> index.html#demo-<view>, inline data,
# no server needed) in an Edge window with a dedicated profile, captures the real rendered window
# via PrintWindow (PNG), saves to docs\screenshots\, and closes that window before opening the next
# one - so exactly one WordBook window exists at a time.
# Does not touch or disturb your everyday Edge session/tabs.
$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path   # tools\
$root = Split-Path -Parent $root                         # WordBook\
$outdir = Join-Path $root 'docs\screenshots'
$prof = Join-Path $env:TEMP 'wordbook-shots-profile'
New-Item -ItemType Directory -Path $outdir -Force | Out-Null

Add-Type -ReferencedAssemblies 'System.Drawing' -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class WinGrab {
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr l);
  public delegate bool EnumWindowsProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint f);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  public static IntPtr FindByTitle(string part) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      var sb = new StringBuilder(512);
      GetWindowText(h, sb, 512);
      if (sb.ToString().Contains(part)) { found = h; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static string Save(string part, string path) {
    var h = FindByTitle(part);
    if (h == IntPtr.Zero) return "notfound";
    RECT r; GetWindowRect(h, out r);
    int w = r.R - r.L, hh = r.B - r.T;
    if (w <= 0 || hh <= 0) return "zerorect";
    using (var bmp = new System.Drawing.Bitmap(w, hh)) {
      using (var g = System.Drawing.Graphics.FromImage(bmp)) {
        var dc = g.GetHdc();
        bool ok = PrintWindow(h, dc, 2);
        if (!ok) PrintWindow(h, dc, 0);
        g.ReleaseHdc(dc);
      }
      bmp.Save(path, System.Drawing.Imaging.ImageFormat.Png);
    }
    return "ok " + w + "x" + hh;
  }
  public static void CloseByTitle(string part) {
    var h = FindByTitle(part);
    if (h != IntPtr.Zero) PostMessage(h, 0x0010, IntPtr.Zero, IntPtr.Zero); // WM_CLOSE
  }
  // true when saturated/dark UI content (buttons, text) touches the bottom edge of the
  // captured frame - i.e. the card was taller than the viewport and got clipped.
  public static bool BottomTouches(string path) {
    using (var bmp = new System.Drawing.Bitmap(path)) {
      int W = bmp.Width, H = bmp.Height;
      for (int y = H - 8; y < H; y++) {
        for (int x = 0; x < W; x++) {
          var c = bmp.GetPixel(x, y);
          int mx = Math.Max(c.R, Math.Max(c.G, c.B));
          int mn = Math.Min(c.R, Math.Min(c.G, c.B));
          if (mx < 120 || mx - mn > 45) return true;   // dark text or saturated button/ink
        }
      }
    }
    return false;
  }
}
"@
if (-not ('WinGrab' -as [type])) { Write-Output 'ADD_TYPE_FAIL'; exit 2 }

# kill leftover WordBook windows from an earlier aborted run, so the title search below is unambiguous
[WinGrab]::CloseByTitle('WordBook')
Start-Sleep -Seconds 1

$edge = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
if (-not (Test-Path $edge)) { $edge = 'C:\Program Files\Microsoft\Edge\Application\msedge.exe' }
if (-not (Test-Path $edge)) { Write-Output 'Edge not found'; exit 3 }

# pure-path entry files, NO query string and NO hash: `?demo=1#view` gets mangled when passed
# through the command line under the file:// protocol, so each shots/<name>.html page bounces
# inside the browser to index.html#demo-<name> (hash survives; app.js handles it natively)
$shotsRoot = ($root -replace '\\','/') + '/shots'
$pages = [ordered]@{
  'import' = "file:///$shotsRoot/import.html"
  'list'   = "file:///$shotsRoot/list.html"
  'learn'  = "file:///$shotsRoot/learn.html"
  'review' = "file:///$shotsRoot/review.html"
  'test'   = "file:///$shotsRoot/test.html"
}

function Capture-One($name, $url) {
  # maximized window: a fixed --window-size lands on a 150%-scaled laptop as a tiny CSS viewport,
  # clipping the study/review card. Maximizing uses the whole work area, and the app's compact
  # media queries (narrow/short viewport) kick in so every control stays on screen.
  $edgeArgs = @("--user-data-dir=$prof", '--no-first-run', '--new-window', '--start-maximized', $url)
  Start-Process $edge -ArgumentList $edgeArgs | Out-Null

  # wait for the page title to appear (page loaded), up to 25 s
  $deadline = (Get-Date).AddSeconds(25)
  while ((Get-Date) -lt $deadline -and [WinGrab]::FindByTitle('WordBook') -eq [IntPtr]::Zero) {
    Start-Sleep -Milliseconds 500
  }
  if ([WinGrab]::FindByTitle('WordBook') -eq [IntPtr]::Zero) { return "$name : notfound (timeout)" }
  Start-Sleep -Seconds 3   # let JS render finish

  $tmp = Join-Path $outdir ($name + '_tmp.png')
  $out = Join-Path $outdir ($name + '.png')
  $r = [WinGrab]::Save('WordBook', $tmp)
  if ($r -like 'ok *') {
    # only promote a frame that really has content; an empty/blanc frame never overwrites a previous shot
    if ((Test-Path $tmp) -and ((Get-Item $tmp).Length -ge 1500)) {
      # learn/review cards must not touch the bottom edge: a clipped card means the judge
      # buttons are off-screen, so keep the previous good shot and report it instead.
      if (($name -eq 'learn' -or $name -eq 'review') -and [WinGrab]::BottomTouches($tmp)) {
        Remove-Item $tmp -Force -ErrorAction SilentlyContinue
        $r = 'content clipped at bottom (kept previous .png if any)'
      } else {
        Move-Item $tmp $out -Force
      }
    } else {
      Remove-Item $tmp -Force -ErrorAction SilentlyContinue
      $r = 'empty frame (kept previous .png if any)'
    }
  } elseif (Test-Path $tmp) {
    Remove-Item $tmp -Force -ErrorAction SilentlyContinue
  }
  [WinGrab]::CloseByTitle('WordBook')
  Start-Sleep -Seconds 1
  return "$name : $r"
}

foreach ($name in $pages.Keys) {
  Write-Output (Capture-One $name $pages[$name])
}
Write-Output 'DONE - screenshots saved to docs\screenshots\'
