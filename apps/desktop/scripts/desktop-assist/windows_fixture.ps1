# Exercise UI Automation from another process. The UI thread keeps pumping
# messages while the helper inspects and invokes the private WinForms button.
param([string]$FixtureTitle)
$ErrorActionPreference = "Stop"
if ($FixtureTitle) {
    Add-Type -AssemblyName System.Windows.Forms
    $form = New-Object System.Windows.Forms.Form
    $form.Text = $FixtureTitle
    $form.StartPosition = "CenterScreen"
    $save = New-Object System.Windows.Forms.Button
    $save.Text = "Save"
    $save.Add_Click({ $form.Text = "Saved " + $FixtureTitle })
    $form.Controls.Add($save)
    [System.Windows.Forms.Application]::Run($form)
    exit
}
$env:PRAXIS_HOST_PID = "$PID"
$env:PRAXIS_LANG = "en"
. "$PSScriptRoot\..\..\src\main\desktop-assist\windows.ps1"
$title = "Fixture-" + [guid]::NewGuid().ToString("N")
$child = Start-Process -FilePath "$PSHOME\powershell.exe" -ArgumentList @(
    "-NoProfile", "-STA", "-File", ('"' + $PSCommandPath + '"'), "-FixtureTitle", $title
) -PassThru
try {
    for ($i=0; $i -lt 50; $i++) {
        if ($child.HasExited) { throw "Fixture exited early" }
        $child.Refresh()
        if ($child.MainWindowTitle -eq $title) { break }
        Start-Sleep -Milliseconds 150
    }
    $wins = @(Windows | Where-Object { $_.element.Current.ProcessId -eq $child.Id -and $_.label.EndsWith($title) })
    if ($wins.Count -ne 1) {
        throw "Expected one matching window, got $($wins.Count). Visible fixture: $($child.MainWindowTitle -eq $title)"
    }
    $rows = @(Buttons $wins[0] | Where-Object { $_.label -eq "Save" })
    if ($rows.Count -ne 1) {
        $descendants = $wins[0].element.FindAll([System.Windows.Automation.TreeScope]::Descendants,
            [System.Windows.Automation.Condition]::TrueCondition)
        foreach ($item in $descendants) {
            $c = $item.Current
            Write-Output "$($c.ControlType.ProgrammaticName) enabled=$($c.IsEnabled) offscreen=$($c.IsOffscreen)"
        }
        throw "Expected Save button, got $($rows.Count)"
    }
    $second = @(Buttons $wins[0] | Where-Object { $_.label -eq "Save" })
    if (!(Same $rows[0] $second[0])) { throw "UI Automation button identity failed" }
    $rows[0].element.GetCurrentPattern($invoke).Invoke()
    for ($i=0; $i -lt 50; $i++) {
        $child.Refresh()
        if ($child.MainWindowTitle -eq "Saved $title") { break }
        Start-Sleep -Milliseconds 100
    }
    if ($child.MainWindowTitle -ne "Saved $title") { throw "UI Automation action failed" }
    Write-Output "WinForms / UI Automation interaction passed"
} finally {
    if (!$child.HasExited) { $child.Kill() }
}
