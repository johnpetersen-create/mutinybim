# SPDX-License-Identifier: Apache-2.0
# Read-only Windows UI Automation probe W2: UIA tree census on a Showcase
# browser window/sheet (control types, depth, name/automationId presence,
# and tree-build timing).
#
# Safety invariants (permitzip/mutinybim#3526):
# - Read-only: clicks nothing, types nothing, changes no focus or window state.
# - Writes raw capture JSON ONLY to the caller-supplied OutPath (defaults to
#   %TEMP%, never inside a tracked repository directory).
# - Raw captures MUST pass through redactWindowsProbeCapture before committing.

[CmdletBinding()]
param(
    [string]$WindowTitlePattern = "MutinyBIM",
    [int]$MaxDepth = 16,
    [int]$MaxNodes = 2500,
    [int]$SampleLimit = 40,
    [string]$OutPath = (Join-Path $env:TEMP "mutinybim-win-probes\W2-showcase-tree-census.raw.json")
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

function Convert-RectToMap {
    param([System.Windows.Rect]$Rect)
    if ($Rect.IsEmpty -or [double]::IsInfinity($Rect.Width) -or [double]::IsInfinity($Rect.Height)) {
        return [ordered]@{ x = 0; y = 0; width = 0; height = 0 }
    }
    return [ordered]@{
        x = [math]::Round($Rect.X, 1)
        y = [math]::Round($Rect.Y, 1)
        width = [math]::Round($Rect.Width, 1)
        height = [math]::Round($Rect.Height, 1)
    }
}

$root = [System.Windows.Automation.AutomationElement]::RootElement
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker

$targetWindow = $null
$child = $walker.GetFirstChild($root)
while ($null -ne $child) {
    try {
        $winName = [string]$child.Current.Name
        if ($winName -like "*$WindowTitlePattern*") {
            $targetWindow = $child
            break
        }
    } catch {
        # Skip transient windows that closed mid-enumeration.
    }
    $child = $walker.GetNextSibling($child)
}

$treeWatch = [System.Diagnostics.Stopwatch]::StartNew()
$controlTypeCounts = [ordered]@{}
$frameworkIdCounts = [ordered]@{}
$samples = New-Object System.Collections.ArrayList
$totalNodes = 0
$maxObservedDepth = 0
$withNameCount = 0
$withAutomationIdCount = 0
$withHelpTextCount = 0
$truncated = $false
$windowSummary = $null

if ($null -ne $targetWindow) {
    $windowSummary = [ordered]@{
        windowTitle = [string]$targetWindow.Current.Name
        controlType = $targetWindow.Current.ControlType.ProgrammaticName
        localizedControlType = [string]$targetWindow.Current.LocalizedControlType
        className = [string]$targetWindow.Current.ClassName
        frameworkId = [string]$targetWindow.Current.FrameworkId
        nativeWindowHandle = ("0x{0:X}" -f [int]$targetWindow.Current.NativeWindowHandle)
        processId = [int]$targetWindow.Current.ProcessId
        runtimeId = @($targetWindow.GetRuntimeId())
        boundingRectangle = Convert-RectToMap -Rect $targetWindow.Current.BoundingRectangle
    }

    $queue = New-Object System.Collections.Queue
    $queue.Enqueue(@{ element = $targetWindow; depth = 0 })

    while ($queue.Count -gt 0) {
        if ($totalNodes -ge $MaxNodes) {
            $truncated = $true
            break
        }
        $entry = $queue.Dequeue()
        $el = $entry.element
        $depth = [int]$entry.depth
        $totalNodes++
        if ($depth -gt $maxObservedDepth) {
            $maxObservedDepth = $depth
        }

        try {
            $cur = $el.Current
            $ct = $cur.ControlType.ProgrammaticName
            if (-not $controlTypeCounts.Contains($ct)) { $controlTypeCounts[$ct] = 0 }
            $controlTypeCounts[$ct] = [int]$controlTypeCounts[$ct] + 1

            $fw = if ([string]::IsNullOrEmpty($cur.FrameworkId)) { "(empty)" } else { [string]$cur.FrameworkId }
            if (-not $frameworkIdCounts.Contains($fw)) { $frameworkIdCounts[$fw] = 0 }
            $frameworkIdCounts[$fw] = [int]$frameworkIdCounts[$fw] + 1

            $hasName = -not [string]::IsNullOrWhiteSpace($cur.Name)
            $hasAutoId = -not [string]::IsNullOrWhiteSpace($cur.AutomationId)
            $hasHelp = -not [string]::IsNullOrWhiteSpace($cur.HelpText)
            if ($hasName) { $withNameCount++ }
            if ($hasAutoId) { $withAutomationIdCount++ }
            if ($hasHelp) { $withHelpTextCount++ }

            if ($samples.Count -lt $SampleLimit) {
                [void]$samples.Add([ordered]@{
                    depth = $depth
                    controlType = $ct
                    localizedControlType = [string]$cur.LocalizedControlType
                    className = [string]$cur.ClassName
                    frameworkId = [string]$cur.FrameworkId
                    automationId = [string]$cur.AutomationId
                    name = [string]$cur.Name
                    helpText = [string]$cur.HelpText
                    isEnabled = [bool]$cur.IsEnabled
                    isOffscreen = [bool]$cur.IsOffscreen
                    runtimeId = @($el.GetRuntimeId())
                    boundingRectangle = Convert-RectToMap -Rect $cur.BoundingRectangle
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
            # Transient UIA node removed while walking; keep census read-only.
        }
    }
}

$treeWatch.Stop()
$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
$stopwatch.Stop()

$capture = [ordered]@{
    schemaVersion = "1.0.0"
    probeId = "W2"
    probeName = "showcase-tree-census"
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
        census = [ordered]@{
            treeBuildMs = [math]::Round($treeWatch.Elapsed.TotalMilliseconds, 2)
            totalNodes = $totalNodes
            maxObservedDepth = $maxObservedDepth
            maxDepthLimit = $MaxDepth
            maxNodesLimit = $MaxNodes
            truncated = $truncated
            withNameCount = $withNameCount
            withAutomationIdCount = $withAutomationIdCount
            withHelpTextCount = $withHelpTextCount
            controlTypeCounts = $controlTypeCounts
            frameworkIdCounts = $frameworkIdCounts
        }
        samples = @($samples)
    }
}

$capture | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $OutPath -Encoding UTF8
Write-Output ("W2 raw capture written to: {0} (redact before committing)" -f $OutPath)
