# One UI Automation client per request. Keep references out of the renderer.
$ErrorActionPreference = 'Stop'
$pt = $env:PRAXIS_LANG -eq 'pt-BR'
$wpf = [IO.Path]::Combine([Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory(), 'WPF')
foreach ($name in 'WindowsBase', 'UIAutomationTypes', 'UIAutomationClient', 'PresentationFramework') {
    [void][Reflection.Assembly]::LoadFrom([IO.Path]::Combine($wpf, "$name.dll"))
}
$writer = [IO.StreamWriter]::new([Console]::OpenStandardOutput(), [Text.UTF8Encoding]::new($false))
$writer.AutoFlush = $true
$reader = [IO.StreamReader]::new([Console]::OpenStandardInput())
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$button = [System.Windows.Automation.ControlType]::Button
$invoke = [System.Windows.Automation.InvokePattern]::Pattern
function Clean([string]$s) {
    return ($s.Length -ge 1 -and $s.Length -le 96 -and $s -notmatch '[\p{Cc}\p{Cf}]' -and $s.Trim().Length -gt 0)
}
function Identity($element) { return $element.GetRuntimeId() -join '.' }
function Pick($rows) {
    $unique = @($rows | Where-Object {
        $label = $_.label
        @($rows | Where-Object { $_.label -eq $label }).Count -eq 1
    } | Select-Object -First 48)
    $labels = @($unique | ForEach-Object { $_.label })
    $writer.WriteLine((ConvertTo-Json -InputObject @{items=$labels} -Compress))
    if (!$labels.Count) { exit }
    $index = [int]$reader.ReadLine()
    if ($index -lt 1 -or $index -gt $labels.Count) { exit }
    return $unique[$index - 1]
}
function Windows {
    $root = [System.Windows.Automation.AutomationElement]::RootElement
    $item = $walker.GetFirstChild($root)
    for ($n=0; $item -and $n -lt 100; $n++) {
        $element = $item
        $item = $walker.GetNextSibling($item)
        try {
            $c = $element.Current
            if ($c.ControlType -ne [System.Windows.Automation.ControlType]::Window -or
                $c.IsOffscreen -or !$c.IsEnabled -or $c.ProcessId -eq [int]$env:PRAXIS_HOST_PID -or
                $c.ProcessId -eq $PID -or !(Clean $c.Name)) { continue }
            $proc = [Diagnostics.Process]::GetProcessById($c.ProcessId)
            if (!(Clean $proc.ProcessName) -or $proc.ProcessName -in 'Praxis','Modus') { continue }
            [PSCustomObject]@{
                label = $proc.ProcessName + ' — ' + $c.Name
                id = "$(Identity $element):$($proc.Id):$($proc.StartTime.Ticks)"
                element = $element
            }
        } catch { continue }
    }
}
function Buttons($window) {
    $queue = [Collections.Queue]::new()
    $queue.Enqueue($window.element)
    for ($seen=0; $queue.Count -gt 0 -and $seen -lt 400; $seen++) {
        $element = $queue.Dequeue()
        try {
            $c = $element.Current
            if ($c.IsPassword -or $c.ControlType -eq [System.Windows.Automation.ControlType]::Edit) { continue }
            if ($c.ControlType -eq $button) {
                if ($c.IsEnabled -and !$c.IsOffscreen -and (Clean $c.Name)) {
                    if ($element.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::IsInvokePatternAvailableProperty)) {
                        [PSCustomObject]@{
                            label = $c.Name
                            id = "$(Identity $element):$($c.ProcessId):$($c.AutomationId):$($c.BoundingRectangle)"
                            element = $element
                        }
                    }
                }
                continue
            }
            $child = $walker.GetFirstChild($element)
            while ($child -and $queue.Count -lt 400) {
                $queue.Enqueue($child)
                $child = $walker.GetNextSibling($child)
            }
        } catch { continue }
    }
}
function Same($a, $b) {
    return ($a.id -ceq $b.id -and $a.label -ceq $b.label -and
            [System.Windows.Automation.Automation]::Compare($a.element, $b.element))
}
function Run-Assist {
    $window = Pick @(Windows)
    $target = Pick @(Buttons $window)
    $question = if ($pt) { 'Ativar este controle?' } else { 'Activate this control?' }
    $message = $question + [Environment]::NewLine + $window.label + [Environment]::NewLine + $target.label
    $answer = [System.Windows.MessageBox]::Show($message, 'Praxis', 'OKCancel', 'Question', 'Cancel')
    if ($answer -ne [System.Windows.MessageBoxResult]::OK) { return 'cancelled' }
    $current = @(Windows | Where-Object { Same $_ $window })
    if ($current.Count -ne 1) { return 'changed' }
    $matches = @(Buttons $current[0] | Where-Object { $_.label -eq $target.label })
    if ($matches.Count -ne 1 -or !(Same $matches[0] $target)) { return 'changed' }
    $pattern = $target.element.GetCurrentPattern($invoke)
    try { $pattern.Invoke(); return 'activated' } catch { return 'uncertain' }
}
if ($MyInvocation.InvocationName -ne '.') {
    $writer.WriteLine((ConvertTo-Json -InputObject @{kind=(Run-Assist)} -Compress))
}
