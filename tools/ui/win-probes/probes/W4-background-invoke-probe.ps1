# SPDX-License-Identifier: Apache-2.0
# Read-only Windows UI Automation probe W4: checks window foreground/focus
# state and interactive pattern readiness on a background Showcase window
# WITHOUT stealing focus, clicking, typing, or activating any pattern.
#
# Safety invariants (permitzip/mutinybim#3526):
# - Read-only: clicks nothing, types nothing, does not steal focus, and does
#   not execute any UIA pattern action.
# - Writes raw capture JSON ONLY to the caller-supplied OutPath (defaults to
#   %TEMP%, never inside a tracked repository directory).
# - Raw captures MUST pass through redactWindowsProbeCapture before committing.

[CmdletBinding()]
param(
    [string]$WindowTitlePattern = "MutinyBIM",
    [int]$MaxDepth = 12,
    [int]$MaxNodes = 1200,
    [int]$CandidateLimit = 30,
    [string]$OutPath = (Join-Path $env:TEMP "mutinybim-win-probes\W4-background-invoke-probe.raw.json")
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class MutinyW4FocusNative {
    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();
}
"@ -ErrorAction SilentlyContinue

$stopwatch = [System.Diagnostics.Stopwatch]::StartNew()
$capturedAt = [DateTimeOffset]::UtcNow.ToString("o")

$outDir = Split-Path -Parent $OutPath
if ($outDir -and -not (Test-Path -LiteralPath $outDir)) {
    New-Item -ItemType Directory -Path $outDir -Force | Out-Null
}

$foregroundHwnd = [MutinyW4FocusNative]::GetForegroundWindow()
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

$targetHwndInt = 0
$targetIsForeground = $false
$windowState = $null
$candidates = New-Object System.Collections.ArrayList
$inspectedNodes = 0
$invokeReadyCount = 0
$toggleReadyCount = 0
$selectionItemReadyCount = 0
$valueReadyCount = 0
$offscreenInteractiveCount = 0

if ($null -ne $targetWindow) {
    $targetHwndInt = [int]$targetWindow.Current.NativeWindowHandle
    $targetIsForeground = ($foregroundHwnd.ToInt64() -eq [int64]$targetHwndInt)

    $windowInteractionState = $null
    $windowVisualState = $null
    $winPatObj = $null
    if ($targetWindow.TryGetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern, [ref]$winPatObj)) {
        $winPat = [System.Windows.Automation.WindowPattern]$winPatObj
        $windowInteractionState = $winPat.Current.WindowInteractionState.ToString()
        $windowVisualState = $winPat.Current.WindowVisualState.ToString()
    }

    $windowState = [ordered]@{
        windowTitle = [string]$targetWindow.Current.Name
        controlType = $targetWindow.Current.ControlType.ProgrammaticName
        className = [string]$targetWindow.Current.ClassName
        frameworkId = [string]$targetWindow.Current.FrameworkId
        nativeWindowHandle = ("0x{0:X}" -f $targetHwndInt)
        foregroundWindowHandle = ("0x{0:X}" -f $foregroundHwnd.ToInt64())
        isTargetForeground = $targetIsForeground
        hasKeyboardFocus = [bool]$targetWindow.Current.HasKeyboardFocus
        isOffscreen = [bool]$targetWindow.Current.IsOffscreen
        isEnabled = [bool]$targetWindow.Current.IsEnabled
        windowInteractionState = $windowInteractionState
        windowVisualState = $windowVisualState
        runtimeId = @($targetWindow.GetRuntimeId())
    }

    $queue = New-Object System.Collections.Queue
    $queue.Enqueue(@{ element = $targetWindow; depth = 0 })

    while ($queue.Count -gt 0 -and $inspectedNodes -lt $MaxNodes) {
        $entry = $queue.Dequeue()
        $el = $entry.element
        $depth = [int]$entry.depth
        $inspectedNodes++

        try {
            $cur = $el.Current
            $hasInvoke = [bool]$el.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::IsInvokePatternAvailableProperty)
            $hasToggle = [bool]$el.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::IsTogglePatternAvailableProperty)
            $hasSelItem = [bool]$el.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::IsSelectionItemPatternAvailableProperty)
            $hasValue = [bool]$el.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::IsValuePatternAvailableProperty)

            if ($hasInvoke) { $invokeReadyCount++ }
            if ($hasToggle) { $toggleReadyCount++ }
            if ($hasSelItem) { $selectionItemReadyCount++ }
            if ($hasValue) { $valueReadyCount++ }

            $isInteractive = ($hasInvoke -or $hasToggle -or $hasSelItem -or $hasValue)
            if ($isInteractive -and [bool]$cur.IsOffscreen) {
                $offscreenInteractiveCount++
            }

            if ($isInteractive -and $candidates.Count -lt $CandidateLimit) {
                $offered = @()
                if ($hasInvoke) { $offered += "InvokePatternIdentifiers.Pattern" }
                if ($hasToggle) { $offered += "TogglePatternIdentifiers.Pattern" }
                if ($hasSelItem) { $offered += "SelectionItemPatternIdentifiers.Pattern" }
                if ($hasValue) { $offered += "ValuePatternIdentifiers.Pattern" }

                [void]$candidates.Add([ordered]@{
                    depth = $depth
                    controlType = $cur.ControlType.ProgrammaticName
                    localizedControlType = [string]$cur.LocalizedControlType
                    className = [string]$cur.ClassName
                    frameworkId = [string]$cur.FrameworkId
                    automationId = [string]$cur.AutomationId
                    name = [string]$cur.Name
                    patterns = $offered
                    isEnabled = [bool]$cur.IsEnabled
                    isOffscreen = [bool]$cur.IsOffscreen
                    isKeyboardFocusable = [bool]$cur.IsKeyboardFocusable
                    hasKeyboardFocus = [bool]$cur.HasKeyboardFocus
                    runtimeId = @($el.GetRuntimeId())
                })
            }

            if ($depth -lt $MaxDepth) {
                $nextChild = $walker.GetFirstChild($el)
                while ($null -ne $nextChild) {
                    $queue.Enqueue(@{ element = $nextChild; depth = ($depth + 1) })
                    $nextChild = $walker.GetNextSibling($nextChild)
                }
            }
        } catch {
            # Skip transient element.
        }
    }
}

$foregroundAfterHwnd = [MutinyW4FocusNative]::GetForegroundWindow()
$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
$stopwatch.Stop()

$capture = [ordered]@{
    schemaVersion = "1.0.0"
    probeId = "W4"
    probeName = "background-invoke-probe"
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
        windowFound = ($null -ne $targetWindow)
        windowTitlePattern = $WindowTitlePattern
        focusUnchangedDuringProbe = ($foregroundHwnd.ToInt64() -eq $foregroundAfterHwnd.ToInt64())
        window = $windowState
        readinessSummary = [ordered]@{
            inspectedNodes = $inspectedNodes
            invokeReadyCount = $invokeReadyCount
            toggleReadyCount = $toggleReadyCount
            selectionItemReadyCount = $selectionItemReadyCount
            valueReadyCount = $valueReadyCount
            offscreenInteractiveCount = $offscreenInteractiveCount
            actionExecuted = $false
        }
        candidates = @($candidates)
    }
}

$capture | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $OutPath -Encoding UTF8
Write-Output ("W4 raw capture written to: {0} (redact before committing)" -f $OutPath)
