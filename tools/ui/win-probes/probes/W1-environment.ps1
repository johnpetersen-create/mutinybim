# SPDX-License-Identifier: Apache-2.0
# Read-only Windows UI Automation probe W1: host environment, DPI awareness,
# display scaling, and UI Automation runtime availability.
#
# Safety invariants (permitzip/mutinybim#3526):
# - Read-only: clicks nothing, types nothing, changes no focus or window state.
# - Writes raw capture JSON ONLY to the caller-supplied OutPath (defaults to
#   %TEMP%, never inside a tracked repository directory).
# - Raw captures MUST pass through redactWindowsProbeCapture before committing.

[CmdletBinding()]
param(
    [string]$OutPath = (Join-Path $env:TEMP "mutinybim-win-probes\W1-environment.raw.json")
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$stopwatch = [System.Diagnostics.Stopwatch]::StartNew()
$capturedAt = [DateTimeOffset]::UtcNow.ToString("o")

$outDir = Split-Path -Parent $OutPath
if ($outDir -and -not (Test-Path -LiteralPath $outDir)) {
    New-Item -ItemType Directory -Path $outDir -Force | Out-Null
}

# Read-only Win32 DPI query helper.
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class MutinyW1DpiNative {
    [DllImport("user32.dll")]
    public static extern uint GetDpiForSystem();

    [DllImport("user32.dll")]
    public static extern IntPtr GetDC(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);

    [DllImport("gdi32.dll")]
    public static extern int GetDeviceCaps(IntPtr hdc, int nIndex);
}
"@ -ErrorAction SilentlyContinue

$uiaAvailable = $false
$uiaError = $null
$rootControlType = $null
$rootFrameworkId = $null
$uiaInitMs = 0

$uiaWatch = [System.Diagnostics.Stopwatch]::StartNew()
try {
    Add-Type -AssemblyName UIAutomationClient -ErrorAction Stop
    Add-Type -AssemblyName UIAutomationTypes -ErrorAction Stop
    $root = [System.Windows.Automation.AutomationElement]::RootElement
    if ($null -ne $root) {
        $uiaAvailable = $true
        $rootControlType = $root.Current.ControlType.ProgrammaticName
        $rootFrameworkId = $root.Current.FrameworkId
    }
} catch {
    $uiaError = $_.Exception.Message
}
$uiaWatch.Stop()
$uiaInitMs = [math]::Round($uiaWatch.Elapsed.TotalMilliseconds, 2)

$osReg = Get-ItemProperty -Path "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion" -ErrorAction SilentlyContinue
$systemDpi = $null
$scalePercent = $null
try {
    $systemDpi = [int][MutinyW1DpiNative]::GetDpiForSystem()
    if ($systemDpi -gt 0) {
        $scalePercent = [math]::Round(($systemDpi / 96.0) * 100.0, 1)
    }
} catch {
    $hdc = [MutinyW1DpiNative]::GetDC([IntPtr]::Zero)
    if ($hdc -ne [IntPtr]::Zero) {
        try {
            $systemDpi = [MutinyW1DpiNative]::GetDeviceCaps($hdc, 88)
            $scalePercent = [math]::Round(($systemDpi / 96.0) * 100.0, 1)
        } finally {
            [void][MutinyW1DpiNative]::ReleaseDC([IntPtr]::Zero, $hdc)
        }
    }
}

$screens = @()
try {
    Add-Type -AssemblyName System.Windows.Forms -ErrorAction Stop
    foreach ($screen in [System.Windows.Forms.Screen]::AllScreens) {
        $screens += [ordered]@{
            primary = [bool]$screen.Primary
            bitsPerPixel = [int]$screen.BitsPerPixel
            boundingRectangle = [ordered]@{
                x = [int]$screen.Bounds.X
                y = [int]$screen.Bounds.Y
                width = [int]$screen.Bounds.Width
                height = [int]$screen.Bounds.Height
            }
            workArea = [ordered]@{
                x = [int]$screen.WorkingArea.X
                y = [int]$screen.WorkingArea.Y
                width = [int]$screen.WorkingArea.Width
                height = [int]$screen.WorkingArea.Height
            }
        }
    }
} catch {
    $screens = @()
}

$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
$stopwatch.Stop()

$capture = [ordered]@{
    schemaVersion = "1.0.0"
    probeId = "W1"
    probeName = "environment"
    readOnly = $true
    capturedAt = $capturedAt
    durationMs = [math]::Round($stopwatch.Elapsed.TotalMilliseconds, 2)
    host = [ordered]@{
        userName = $env:USERNAME
        userDomain = $env:USERDOMAIN
        machineName = $env:COMPUTERNAME
        userProfilePath = $env:USERPROFILE
        userSid = if ($null -ne $identity.User) { $identity.User.Value } else { $null }
    }
    data = [ordered]@{
        os = [ordered]@{
            productName = if ($null -ne $osReg) { [string]$osReg.ProductName } else { [System.Environment]::OSVersion.VersionString }
            displayVersion = if ($null -ne $osReg) { [string]$osReg.DisplayVersion } else { $null }
            currentBuild = if ($null -ne $osReg) { [string]$osReg.CurrentBuild } else { [string][System.Environment]::OSVersion.Version.Build }
            ubr = if ($null -ne $osReg) { [int]$osReg.UBR } else { $null }
            version = [System.Environment]::OSVersion.Version.ToString()
            is64BitOs = [System.Environment]::Is64BitOperatingSystem
            is64BitProcess = [System.Environment]::Is64BitProcess
        }
        runtime = [ordered]@{
            powershellVersion = $PSVersionTable.PSVersion.ToString()
            powershellEdition = [string]$PSVersionTable.PSEdition
            dotnetFramework = [System.Runtime.InteropServices.RuntimeInformation]::FrameworkDescription
            processArchitecture = [System.Runtime.InteropServices.RuntimeInformation]::ProcessArchitecture.ToString()
        }
        display = [ordered]@{
            systemDpi = $systemDpi
            scalePercent = $scalePercent
            screenCount = $screens.Count
            screens = $screens
        }
        uiAutomation = [ordered]@{
            available = $uiaAvailable
            initMs = $uiaInitMs
            rootControlType = $rootControlType
            rootFrameworkId = $rootFrameworkId
            error = $uiaError
        }
    }
}

$capture | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $OutPath -Encoding UTF8
Write-Output ("W1 raw capture written to: {0} (redact before committing)" -f $OutPath)
