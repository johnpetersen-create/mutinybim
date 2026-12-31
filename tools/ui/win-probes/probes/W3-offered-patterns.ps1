# SPDX-License-Identifier: Apache-2.0
# Read-only Windows UI Automation probe W3: enumerates which UIA control
# patterns (InvokePattern, ValuePattern, SelectionItemPattern,
# ExpandCollapsePattern, ScrollPattern, TogglePattern, etc.) are advertised
# per control type on the target Showcase window.
#
# Safety invariants (permitzip/mutinybim#3526):
# - Read-only: queries GetSupportedPatterns() only; never calls pattern methods,
#   clicks nothing, types nothing, changes no focus or window state.
# - Writes raw capture JSON ONLY to the caller-supplied OutPath (defaults to
#   %TEMP%, never inside a tracked repository directory).
# - Raw captures MUST pass through redactWindowsProbeCapture before committing.

[CmdletBinding()]
param(
    [string]$WindowTitlePattern = "MutinyBIM",
    [int]$MaxDepth = 16,
    [int]$MaxNodes = 2500,
    [int]$SampleLimit = 40,
    [string]$OutPath = (Join-Path $env:TEMP "mutinybim-win-probes\W3-offered-patterns.raw.json")
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

$stopwatch = [System.Diagnostics.Stopwatch]::StartNew()
$capturedAt = [DateTimeOffset]::UtcNow.ToString("o")

$outDir = Split-Path -Parent $OutPath
if ($outDir -and -not (Test-Path -LiteralPath $outDir)) {
    New-Item -ItemType Directory -Path $outDir -Force | Out-Null
}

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

$patternsByControlType = @{}
$globalPatternCounts = @{}
$samples = New-Object System.Collections.ArrayList
$inspectedNodes = 0
$truncated = $false
$windowSummary = $null

if ($null -ne $targetWindow) {
    $windowSummary = [ordered]@{
        windowTitle = [string]$targetWindow.Current.Name
        controlType = $targetWindow.Current.ControlType.ProgrammaticName
        className = [string]$targetWindow.Current.ClassName
        frameworkId = [string]$targetWindow.Current.FrameworkId
        nativeWindowHandle = ("0x{0:X}" -f [int]$targetWindow.Current.NativeWindowHandle)
        runtimeId = @($targetWindow.GetRuntimeId())
    }

    $queue = New-Object System.Collections.Queue
    $queue.Enqueue(@{ element = $targetWindow; depth = 0 })

    while ($queue.Count -gt 0) {
        if ($inspectedNodes -ge $MaxNodes) {
            $truncated = $true
            break
        }
        $entry = $queue.Dequeue()
        $el = $entry.element
        $depth = [int]$entry.depth
        $inspectedNodes++

        try {
            $cur = $el.Current
            $ct = $cur.ControlType.ProgrammaticName
            $patternNames = @($el.GetSupportedPatterns() | ForEach-Object { $_.ProgrammaticName } | Sort-Object -Unique)

            if (-not $patternsByControlType.ContainsKey($ct)) {
                $patternsByControlType[$ct] = @{
                    nodeCount = 0
                    patterns = @{}
                }
            }
            $patternsByControlType[$ct].nodeCount = [int]$patternsByControlType[$ct].nodeCount + 1

            foreach ($pat in $patternNames) {
                if (-not $patternsByControlType[$ct].patterns.ContainsKey($pat)) {
                    $patternsByControlType[$ct].patterns[$pat] = 0
                }
                $patternsByControlType[$ct].patterns[$pat] = [int]$patternsByControlType[$ct].patterns[$pat] + 1

                if (-not $globalPatternCounts.ContainsKey($pat)) {
                    $globalPatternCounts[$pat] = 0
                }
                $globalPatternCounts[$pat] = [int]$globalPatternCounts[$pat] + 1
            }

            if ($patternNames.Count -gt 0 -and $samples.Count -lt $SampleLimit) {
                [void]$samples.Add([ordered]@{
                    depth = $depth
                    controlType = $ct
                    localizedControlType = [string]$cur.LocalizedControlType
                    className = [string]$cur.ClassName
                    frameworkId = [string]$cur.FrameworkId
                    automationId = [string]$cur.AutomationId
                    name = [string]$cur.Name
                    patterns = $patternNames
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
            # Transient node closed during inspection.
        }
    }
}

$matrix = [ordered]@{}
foreach ($ctKey in ($patternsByControlType.Keys | Sort-Object)) {
    $entry = $patternsByControlType[$ctKey]
    $sortedCounts = [ordered]@{}
    foreach ($patKey in ($entry.patterns.Keys | Sort-Object)) {
        $sortedCounts[$patKey] = [int]$entry.patterns[$patKey]
    }
    $matrix[$ctKey] = [ordered]@{
        nodeCount = [int]$entry.nodeCount
        patterns = @($entry.patterns.Keys | Sort-Object)
        patternCounts = $sortedCounts
    }
}

$sortedGlobalPatterns = [ordered]@{}
foreach ($patKey in ($globalPatternCounts.Keys | Sort-Object)) {
    $sortedGlobalPatterns[$patKey] = [int]$globalPatternCounts[$patKey]
}

$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
$stopwatch.Stop()

$capture = [ordered]@{
    schemaVersion = "1.0.0"
    probeId = "W3"
    probeName = "offered-patterns"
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
        window = $windowSummary
        inspectedNodes = $inspectedNodes
        truncated = $truncated
        globalPatternCounts = $sortedGlobalPatterns
        byControlType = $matrix
        samples = @($samples)
    }
}

$capture | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $OutPath -Encoding UTF8
Write-Output ("W3 raw capture written to: {0} (redact before committing)" -f $OutPath)
