# SPDX-License-Identifier: Apache-2.0
# Read-only Windows UI Automation probe W5: checks current process elevation
# and mandatory integrity level vs a target window's UIPI / elevation boundary.
#
# Safety invariants (permitzip/mutinybim#3526):
# - Read-only: clicks nothing, types nothing, changes no privileges or focus.
# - Queries process tokens with PROCESS_QUERY_LIMITED_INFORMATION and
#   TOKEN_QUERY only; records ACCESS_DENIED cleanly across UIPI boundaries.
# - Writes raw capture JSON ONLY to the caller-supplied OutPath (defaults to
#   %TEMP%, never inside a tracked repository directory).
# - Raw captures MUST pass through redactWindowsProbeCapture before committing.

[CmdletBinding()]
param(
    [string]$WindowTitlePattern = "MutinyBIM",
    [string]$OutPath = (Join-Path $env:TEMP "mutinybim-win-probes\W5-elevation-check.raw.json")
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class MutinyW5ElevationNative {
    public const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    public const uint TOKEN_QUERY = 0x0008;
    public const int TokenElevation = 20;
    public const int TokenIntegrityLevel = 25;

    [StructLayout(LayoutKind.Sequential)]
    public struct TOKEN_ELEVATION {
        public uint TokenIsElevated;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct SID_AND_ATTRIBUTES {
        public IntPtr Sid;
        public uint Attributes;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct TOKEN_MANDATORY_LABEL {
        public SID_AND_ATTRIBUTES Label;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern IntPtr OpenProcess(uint access, bool inheritHandle, uint processId);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern IntPtr GetCurrentProcess();

    [DllImport("advapi32.dll", SetLastError = true)]
    public static extern bool OpenProcessToken(IntPtr processHandle, uint desiredAccess, out IntPtr tokenHandle);

    [DllImport("advapi32.dll", SetLastError = true)]
    public static extern bool GetTokenInformation(
        IntPtr tokenHandle,
        int tokenInformationClass,
        IntPtr tokenInformation,
        uint tokenInformationLength,
        out uint returnLength);

    [DllImport("advapi32.dll", SetLastError = true)]
    public static extern IntPtr GetSidSubAuthorityCount(IntPtr pSid);

    [DllImport("advapi32.dll", SetLastError = true)]
    public static extern IntPtr GetSidSubAuthority(IntPtr pSid, uint nSubAuthority);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool CloseHandle(IntPtr hObject);
}
"@ -ErrorAction SilentlyContinue

function Get-IntegrityLabel {
    param([Nullable[uint32]]$Rid)
    if ($null -eq $Rid) { return "unknown" }
    if ($Rid -ge 0x4000) { return "System" }
    if ($Rid -ge 0x3000) { return "High" }
    if ($Rid -ge 0x2000) { return "Medium" }
    if ($Rid -ge 0x1000) { return "Low" }
    return "Untrusted"
}

function Read-ProcessTokenPosture {
    param([IntPtr]$ProcessHandle)
    $tokenHandle = [IntPtr]::Zero
    if (-not [MutinyW5ElevationNative]::OpenProcessToken($ProcessHandle, [MutinyW5ElevationNative]::TOKEN_QUERY, [ref]$tokenHandle)) {
        return [ordered]@{
            readable = $false
            win32Error = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()
            isElevated = $null
            integrityRid = $null
            integrityLevel = "inaccessible"
            integritySid = $null
        }
    }
    try {
        $isElevated = $null
        $elevSize = [uint32][System.Runtime.InteropServices.Marshal]::SizeOf([type][MutinyW5ElevationNative+TOKEN_ELEVATION])
        $elevBuf = [System.Runtime.InteropServices.Marshal]::AllocHGlobal([int]$elevSize)
        try {
            $retLen = [uint32]0
            if ([MutinyW5ElevationNative]::GetTokenInformation($tokenHandle, [MutinyW5ElevationNative]::TokenElevation, $elevBuf, $elevSize, [ref]$retLen)) {
                $elevStruct = [System.Runtime.InteropServices.Marshal]::PtrToStructure($elevBuf, [type][MutinyW5ElevationNative+TOKEN_ELEVATION])
                $isElevated = ($elevStruct.TokenIsElevated -ne 0)
            }
        } finally {
            [System.Runtime.InteropServices.Marshal]::FreeHGlobal($elevBuf)
        }

        $integrityRid = $null
        $needed = [uint32]0
        [void][MutinyW5ElevationNative]::GetTokenInformation($tokenHandle, [MutinyW5ElevationNative]::TokenIntegrityLevel, [IntPtr]::Zero, 0, [ref]$needed)
        if ($needed -gt 0) {
            $ilBuf = [System.Runtime.InteropServices.Marshal]::AllocHGlobal([int]$needed)
            try {
                if ([MutinyW5ElevationNative]::GetTokenInformation($tokenHandle, [MutinyW5ElevationNative]::TokenIntegrityLevel, $ilBuf, $needed, [ref]$needed)) {
                    $label = [System.Runtime.InteropServices.Marshal]::PtrToStructure($ilBuf, [type][MutinyW5ElevationNative+TOKEN_MANDATORY_LABEL])
                    $countPtr = [MutinyW5ElevationNative]::GetSidSubAuthorityCount($label.Label.Sid)
                    $subAuthCount = [int][System.Runtime.InteropServices.Marshal]::ReadByte($countPtr)
                    if ($subAuthCount -gt 0) {
                        $ridPtr = [MutinyW5ElevationNative]::GetSidSubAuthority($label.Label.Sid, [uint32]($subAuthCount - 1))
                        $integrityRid = [uint32][System.Runtime.InteropServices.Marshal]::ReadInt32($ridPtr)
                    }
                }
            } finally {
                [System.Runtime.InteropServices.Marshal]::FreeHGlobal($ilBuf)
            }
        }

        return [ordered]@{
            readable = $true
            win32Error = 0
            isElevated = $isElevated
            integrityRid = $integrityRid
            integrityLevel = Get-IntegrityLabel -Rid $integrityRid
            integritySid = if ($null -ne $integrityRid) { ("S-1-16-{0}" -f $integrityRid) } else { $null }
        }
    } finally {
        [void][MutinyW5ElevationNative]::CloseHandle($tokenHandle)
    }
}

$stopwatch = [System.Diagnostics.Stopwatch]::StartNew()
$capturedAt = [DateTimeOffset]::UtcNow.ToString("o")

$outDir = Split-Path -Parent $OutPath
if ($outDir -and -not (Test-Path -LiteralPath $outDir)) {
    New-Item -ItemType Directory -Path $outDir -Force | Out-Null
}

$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object System.Security.Principal.WindowsPrincipal($identity)
$isAdminRole = $principal.IsInRole([System.Security.Principal.WindowsBuiltInRole]::Administrator)
$currentPosture = Read-ProcessTokenPosture -ProcessHandle ([MutinyW5ElevationNative]::GetCurrentProcess())

$root = [System.Windows.Automation.AutomationElement]::RootElement
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker

$targetWindow = $null
$child = $walker.GetFirstChild($root)
while ($null -ne $child) {
    try {
        if ([string]$child.Current.Name -like "*$WindowTitlePattern*") {
            $targetWindow = $child
            break
        }
    } catch {
        # Skip transient window.
    }
    $child = $walker.GetNextSibling($child)
}

$targetAssessment = $null
if ($null -ne $targetWindow) {
    $targetPid = [int]$targetWindow.Current.ProcessId
    $targetPosture = $null
    $hProc = [MutinyW5ElevationNative]::OpenProcess([MutinyW5ElevationNative]::PROCESS_QUERY_LIMITED_INFORMATION, $false, [uint32]$targetPid)
    if ($hProc -eq [IntPtr]::Zero) {
        $targetPosture = [ordered]@{
            readable = $false
            win32Error = [System.Runtime.InteropServices.Marshal]::GetLastWin32Error()
            isElevated = $null
            integrityRid = $null
            integrityLevel = "inaccessible"
            integritySid = $null
        }
    } else {
        try {
            $targetPosture = Read-ProcessTokenPosture -ProcessHandle $hProc
        } finally {
            [void][MutinyW5ElevationNative]::CloseHandle($hProc)
        }
    }

    $uipiBoundaryCrossed = $false
    if (-not $targetPosture.readable) {
        $uipiBoundaryCrossed = $true
    } elseif ($null -ne $currentPosture.integrityRid -and $null -ne $targetPosture.integrityRid) {
        $uipiBoundaryCrossed = ($targetPosture.integrityRid -gt $currentPosture.integrityRid)
    }

    $targetAssessment = [ordered]@{
        windowTitle = [string]$targetWindow.Current.Name
        controlType = $targetWindow.Current.ControlType.ProgrammaticName
        className = [string]$targetWindow.Current.ClassName
        frameworkId = [string]$targetWindow.Current.FrameworkId
        nativeWindowHandle = ("0x{0:X}" -f [int]$targetWindow.Current.NativeWindowHandle)
        processId = $targetPid
        runtimeId = @($targetWindow.GetRuntimeId())
        uiaReadable = $true
        tokenPosture = $targetPosture
        uipiBoundaryCrossed = $uipiBoundaryCrossed
    }
}

$stopwatch.Stop()

$capture = [ordered]@{
    schemaVersion = "1.0.0"
    probeId = "W5"
    probeName = "elevation-check"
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
        currentProcess = [ordered]@{
            processId = $PID
            isAdminRole = [bool]$isAdminRole
            tokenPosture = $currentPosture
        }
        windowFound = ($null -ne $targetWindow)
        windowTitlePattern = $WindowTitlePattern
        targetWindow = $targetAssessment
    }
}

$capture | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $OutPath -Encoding UTF8
Write-Output ("W5 raw capture written to: {0} (redact before committing)" -f $OutPath)
