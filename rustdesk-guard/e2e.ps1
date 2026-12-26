# End-to-end test on a disposable Windows machine, with the real RustDesk.
# Needs administrator rights and a signed-in desktop. Installs and removes
# software: do not run it on a PC you use.
param([string]$RustDeskVersion = '1.5.5')
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
New-Item -ItemType Directory -Force shots | Out-Null
$guard = "$PSScriptRoot\dist\RustDeskGuard-Employee.exe"
$rustdesk = "$env:ProgramFiles\RustDesk\rustdesk.exe"
$password = 'Manager-pass-1'
$log = "$PSScriptRoot\status.jsonl"

Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @'
using System; using System.Text; using System.Runtime.InteropServices;
public static class U {
  public struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, int x, int y, uint d, UIntPtr e);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string t);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int c);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr a, int x, int y, int w, int t, uint f);
  delegate bool Each(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each e, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr p, Each e, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, string l);
  static string Text(IntPtr h) { var s = new StringBuilder(256); GetWindowText(h, s, 256); return s.ToString(); }
  static string Class(IntPtr h) { var s = new StringBuilder(256); GetClassName(h, s, 256); return s.ToString(); }
  public static IntPtr Top(string title) {
    var found = IntPtr.Zero;
    EnumWindows((h, l) => { if (IsWindowVisible(h) && Text(h) == title) { found = h; return false; } return true; }, IntPtr.Zero);
    return found;
  }
  // A null text matches any control of the class.
  public static IntPtr Child(IntPtr parent, string cls, string text) {
    var found = IntPtr.Zero;
    EnumChildWindows(parent, (h, l) => { if (Class(h).Equals(cls, StringComparison.OrdinalIgnoreCase) && (string.IsNullOrEmpty(text) || Text(h) == text)) { found = h; return false; } return true; }, IntPtr.Zero);
    return found;
  }
}
'@

function Move-Mouse { [U]::mouse_event(1, 1, 0, 0, [UIntPtr]::Zero); [U]::mouse_event(1, -1, 0, 0, [UIntPtr]::Zero) }
function Save-Shot($name) {
  $b = [System.Windows.Forms.SystemInformation]::VirtualScreen
  $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  [System.Drawing.Graphics]::FromImage($bmp).CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size)
  $bmp.Save("$PSScriptRoot\shots\$name.png")
}
function Get-Status {
  if (-not (Test-Path $log)) { return }
  $fs = [IO.File]::Open($log, 'Open', 'Read', 'ReadWrite'); $r = New-Object IO.StreamReader $fs
  $lines = $r.ReadToEnd() -split "`n" | Where-Object { $_.EndsWith('}') }; $r.Close()
  if ($lines) { @($lines)[-1] | ConvertFrom-Json }
}
function Wait-For($what, [scriptblock]$ok, $seconds = 20, [switch]$Active) {
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while ($sw.Elapsed.TotalSeconds -lt $seconds) {
    if ($Active) { Move-Mouse }
    $s = Get-Status
    if (& $ok) { Write-Host ('PASS {0} ({1:n1} s)' -f $what, $sw.Elapsed.TotalSeconds); return }
    Start-Sleep -Milliseconds 300
  }
  Save-Shot 'failure'
  throw "FAIL $what; last status: $($s | ConvertTo-Json -Compress)"
}
function Assert($what, $ok) { if (-not $ok) { Save-Shot 'failure'; throw "FAIL $what" }; Write-Host "PASS $what" }
function Timer { Get-CimInstance Win32_Process -Filter "name='RustDeskGuard.exe'" | Where-Object CommandLine -match ' timer$' }
function Window { [U]::FindWindow('RustDeskGuardTimer', 'RustDesk Guard timer') }
function Guard-Exit([string[]]$argv, $pw) {
  $env:RDG_PASSWORD = $pw
  (Start-Process $guard -ArgumentList $argv -Wait -PassThru).ExitCode
  Remove-Item env:RDG_PASSWORD
}

Write-Host '--- set up RustDesk'
if (-not (Test-Path $rustdesk)) {
  Invoke-WebRequest "https://github.com/rustdesk/rustdesk/releases/download/$RustDeskVersion/rustdesk-$RustDeskVersion-x86_64.exe" -OutFile "$env:TEMP\rustdesk-setup.exe"
  Start-Process "$env:TEMP\rustdesk-setup.exe" '--silent-install'
  for ($i = 0; $i -lt 60 -and -not (Get-Service rustdesk -ErrorAction SilentlyContinue); $i++) { Start-Sleep 2 }
  Start-Sleep 10
}
foreach ($a in '--password Session-pass-1', '--option direct-server Y', '--option verification-method use-permanent-password', '--option approve-mode password') {
  Start-Process $rustdesk $a -Wait
}
Restart-Service rustdesk -Force
Start-Sleep 10

Write-Host '--- install'
go build -o "$env:TEMP\watch.exe" ./tools/watch
$watch = "$env:TEMP\watch.exe"
$code = & $watch -new
$setup = "$PSScriptRoot\dist\setup-ali.exe"
function Make-Setup($pw) {
  $env:RDG_PASSWORD = $pw
  (Start-Process $watch "-code $code -setup `"$setup`" -program `"$guard`"" -Wait -PassThru -WindowStyle Hidden).ExitCode
  Remove-Item env:RDG_PASSWORD
}
function Has-Code($file) { [Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes($file)).Contains('RDGI1-ey') }
Assert 'short password is refused' ((Make-Setup 'abc') -ne 0)
Assert 'damaged code is refused' ((Guard-Exit @('install', 'RDGI1-eyJj') $null) -ne 0)
Assert 'program without a code does not install' ((Guard-Exit @('install') $null) -ne 0)
Assert 'setup file is made' ((Make-Setup $password) -eq 0 -and (Has-Code $setup))
$watcher = Start-Process $watch "-code $code" -RedirectStandardOutput $log -PassThru -WindowStyle Hidden
$installer = Start-Process $setup -PassThru
Wait-For 'setup window opens' { [U]::Top('Install RustDesk Guard') -ne 0 } 15
$h = [U]::Top('Install RustDesk Guard')
Assert 'setup window asks for nothing' ([U]::Child($h, 'Edit', $null) -eq 0)
Save-Shot '0-setup'
[U]::PostMessage([U]::Child($h, 'Button', 'Install'), 0xF5, 0, 0) | Out-Null
Wait-For 'installs with one click' { [U]::Top('RustDesk Guard') -ne 0 } 60
Save-Shot '0-installed'
[U]::PostMessage([U]::Top('RustDesk Guard'), 0x10, 0, 0) | Out-Null
Wait-For 'setup window closes' { $installer.HasExited } 15
Assert 'service is running' ((Get-Service RustDeskGuard).Status -eq 'Running')
Assert 'installed program does not contain the code' (-not (Has-Code "$env:ProgramFiles\RustDesk Guard\RustDeskGuard.exe"))

Write-Host '--- alarms'
Wait-For 'alarm: RustDesk on, but nobody connected' { $s.reason -eq 'disconnected' -and $s.rustdesk -and -not $s.session } 30 -Active
Start-Sleep 1; Save-Shot '1-disconnected'
function Connect { Start-Process $rustdesk '--connect 127.0.0.1:21118 --password Session-pass-1' }
Connect
Wait-For 'no alarm once the session is open' { $s.session -and -not $s.reason } 40 -Active
Start-Sleep 1; Move-Mouse; Start-Sleep 1; Save-Shot '2-working'
Move-Mouse
$sw = [Diagnostics.Stopwatch]::StartNew()
Wait-For 'alarm: idle' { $s.reason -eq 'idle' } 25
Assert "idle alarm came after 15 s ($($sw.Elapsed.TotalSeconds.ToString('n1')) s)" ($sw.Elapsed.TotalSeconds -ge 14 -and $sw.Elapsed.TotalSeconds -lt 19)
Start-Sleep 1; Save-Shot '3-idle'
Wait-For 'activity stops the idle alarm' { -not $s.reason } 10 -Active

Write-Host '--- tampering'
$h = Window
Assert 'timer window found' ($h -ne 0)
[U]::PostMessage($h, 0x10, 0, 0) | Out-Null
[U]::PostMessage($h, 0x112, 0xF060, 0) | Out-Null
[U]::PostMessage($h, 0x112, 0xF020, 0) | Out-Null
Start-Sleep 1
Assert 'close and minimize requests are ignored' ((Window) -eq $h -and [U]::IsWindowVisible($h) -and -not [U]::IsIconic($h))
[U]::ShowWindowAsync($h, 6) | Out-Null; Start-Sleep 1
Assert 'forced minimize is undone' (-not [U]::IsIconic($h) -and [U]::IsWindowVisible($h))
[U]::ShowWindowAsync($h, 0) | Out-Null; Start-Sleep 1
Assert 'forced hide is undone' ([U]::IsWindowVisible($h))
(New-Object -ComObject Shell.Application).ToggleDesktop(); Start-Sleep 1
Assert 'show desktop does not hide it' ([U]::IsWindowVisible($h) -and -not [U]::IsIconic($h))
[U]::SetWindowPos($h, 0, 5000, 5000, 0, 0, 1) | Out-Null; Start-Sleep 1
$r = New-Object U+RECT; [U]::GetWindowRect($h, [ref]$r) | Out-Null
$screen = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
Assert 'cannot be moved off the screen' ($r.R -le $screen.Right -and $r.B -le $screen.Bottom)

$old = (Timer).ProcessId
Stop-Process -Id $old -Force
Wait-For 'killed timer comes back and is reported' { (Timer) -and (Timer).ProcessId -ne $old -and $s.timer_kills -ge 1 } 15 -Active

sc.exe stop RustDeskGuard | Out-Null
Assert 'service refuses to stop, even for an administrator' ($LASTEXITCODE -ne 0 -and (Get-Service RustDeskGuard).Status -eq 'Running')
$old = (Get-CimInstance Win32_Service -Filter "name='RustDeskGuard'").ProcessId
Stop-Process -Id $old -Force
Wait-For 'killed service comes back' { $p = (Get-CimInstance Win32_Service -Filter "name='RustDeskGuard'").ProcessId; $p -ne 0 -and $p -ne $old -and @(Timer).Count -eq 1 } 30 -Active

Write-Host '--- as a standard user'
$plain = ConvertTo-SecureString 'Emp-loyee-9x!' -AsPlainText -Force
New-LocalUser employee -Password $plain -AccountNeverExpires | Out-Null
Add-LocalGroupMember -SID 'S-1-5-32-545' -Member employee -ErrorAction SilentlyContinue
$cred = New-Object PSCredential "$env:COMPUTERNAME\employee", $plain
$servicePid = (Get-CimInstance Win32_Service -Filter "name='RustDeskGuard'").ProcessId
foreach ($try in @("sc.exe stop RustDeskGuard", "sc.exe control RustDeskGuard 200", "sc.exe delete RustDeskGuard", "taskkill.exe /F /PID $servicePid",
    'type C:\ProgramData\RustDeskGuard\config.json', 'del "C:\Program Files\RustDesk Guard\RustDeskGuard.exe" && if exist "C:\Program Files\RustDesk Guard\RustDeskGuard.exe" exit 5')) {
  $p = Start-Process cmd.exe "/c $try" -Credential $cred -Wait -PassThru -WorkingDirectory 'C:\Windows\System32' -LoadUserProfile
  Assert "standard user cannot: $($try.Split(' && ')[0])" ($p.ExitCode -ne 0)
}
Assert 'service is still the same process' ((Get-CimInstance Win32_Service -Filter "name='RustDeskGuard'").ProcessId -eq $servicePid)

Write-Host '--- pause and resume from the manager'
$pause = Start-Process $watch "-code $code -send pause" -PassThru -WindowStyle Hidden
Wait-For 'paused' { $s.paused -and -not $s.reason } 20 -Active
Start-Sleep 18
Assert 'no idle alarm while paused' (-not (Get-Status).reason)
Stop-Process $pause
$resume = Start-Process $watch "-code $code -send resume" -PassThru -WindowStyle Hidden
Wait-For 'resumed' { -not $s.paused } 20 -Active
Stop-Process $resume

Write-Host '--- manager program'
$rules = @{ idle_seconds = 15; grace_seconds = 5; require_session = $true }
New-Item -ItemType Directory -Force "$env:APPDATA\RustDeskGuard" | Out-Null
@{ rules = $rules; employees = @(@{ name = 'Ali'; code = $code; desired = @{ rev = [DateTimeOffset]::Now.ToUnixTimeMilliseconds(); paused = $false; rules = $rules } }) } |
  ConvertTo-Json -Depth 5 | Set-Content "$env:APPDATA\RustDeskGuard\manager.json"
$manager = Start-Process "$PSScriptRoot\dist\RustDeskGuard-Manager.exe" -PassThru
$seen = { (Get-Content "$env:APPDATA\RustDeskGuard\manager.json" -Raw | ConvertFrom-Json).employees[0].seen }
Wait-For 'manager program opens and hears from the employee PC' { [U]::Top('RustDesk Guard - Manager') -ne 0 -and (& $seen) } 30 -Active

Write-Host '--- RustDesk closed'
Get-CimInstance Win32_Process -Filter "name='rustdesk.exe'" | Where-Object CommandLine -match '--connect' | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Wait-For 'alarm: session closed' { $s.reason -eq 'disconnected' -and $s.rustdesk } 20 -Active
Stop-Service rustdesk -Force
Get-Process rustdesk -ErrorAction SilentlyContinue | Stop-Process -Force
Wait-For 'alarm: RustDesk switched off' { $s.reason -eq 'disconnected' -and -not $s.rustdesk } 20 -Active
Start-Sleep 1; Save-Shot '4-rustdesk-off'

Write-Host '--- password'
function Click-Options {
  $r = New-Object U+RECT; [U]::GetWindowRect((Window), [ref]$r) | Out-Null
  $scale = ($r.R - $r.L) / 312
  [U]::SetCursorPos($r.L + 280 * $scale, $r.T + 19 * $scale) | Out-Null; Start-Sleep -Milliseconds 300
  [U]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero); [U]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep 1
}
# Messages go straight to the controls, so whatever else has focus on the
# desktop does not matter.
function Use-Options($pw, $button) {
  if ([U]::Top('RustDesk Guard') -eq 0) { Click-Options }
  $dialog = [U]::Top('RustDesk Guard')
  $field = [U]::Child($dialog, 'Edit', $null)
  $press = [U]::Child($dialog, 'Button', $button)
  Assert 'options dialog is open' ($dialog -ne 0 -and $field -ne 0 -and $press -ne 0)
  [U]::SendMessage($field, 0x0C, 0, $pw) | Out-Null
  [U]::PostMessage($press, 0xF5, 0, 0) | Out-Null
  Start-Sleep 2
}
Use-Options 'wrong-pass' 'Turn off'
Save-Shot '5-wrong-password'
Assert 'wrong password is reported' ([U]::Child([U]::Top('RustDesk Guard'), 'Static', 'Wrong password.') -ne 0)
Assert 'wrong password does not turn it off' ((Get-Service RustDeskGuard).Status -eq 'Running' -and (Get-Status).reason -eq 'disconnected')
Use-Options $password 'Turn off'
Wait-For 'right password turns it off, and the manager is told' { $s.stopped -and (Get-Service RustDeskGuard).Status -eq 'Stopped' -and -not (Timer) } 15
Start-Sleep 5; Save-Shot '6-turned-off'
Assert 'it stays off' ((Get-Service RustDeskGuard).Status -eq 'Stopped')

Write-Host '--- uninstall'
Start-Service RustDeskGuard
Wait-For 'starts again' { -not $s.stopped -and (Timer) } 20 -Active
Assert 'uninstall refuses a wrong password' ((Guard-Exit @('uninstall') 'wrong-pass') -ne 0 -and (Get-Service RustDeskGuard).Status -eq 'Running')
Assert 'uninstall' ((Guard-Exit @('uninstall') $password) -eq 0)
Start-Sleep 5
Assert 'nothing is left' (-not (Get-Service RustDeskGuard -ErrorAction SilentlyContinue) -and -not (Test-Path "$env:ProgramFiles\RustDesk Guard") -and -not (Test-Path "$env:ProgramData\RustDeskGuard") -and -not (Timer))
Assert 'the manager is told' (Get-Status).stopped
Assert 'manager program is still running' (-not $manager.HasExited)
Stop-Process $watcher, $manager
Write-Host 'ALL PASSED'
exit 0 # Not the exit code of the last command that was meant to fail.
