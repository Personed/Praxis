# Run inside a Windows runner. A private WinForms test window is the only
# possible target. This test does not send system keyboard or mouse input.
$ErrorActionPreference = "Stop"
$env:PRAXIS_HOST_PID = "$PID"
$env:PRAXIS_LANG = "en"
. "$PSScriptRoot\..\..\src\main\desktop-assist\windows.ps1"
Add-Type -AssemblyName System.Windows.Forms
$form = New-Object System.Windows.Forms.Form
$form.Text = "Praxis isolated test"
$save = New-Object System.Windows.Forms.Button
$save.Text = "Save"
$save.Add_Click({ $form.Tag = "activated" })
$form.Controls.Add($save)
try {
    $form.Show()
    [System.Windows.Forms.Application]::DoEvents()
    $window = [System.Windows.Automation.AutomationElement]::FromHandle($form.Handle)
    $rows = @(Buttons ([PSCustomObject]@{element=$window}) | Where-Object { $_.label -eq "Save" })
    if ($rows.Count -ne 1 -or !(Same $rows[0] $rows[0])) { throw "UI Automation button identity failed" }
    $rows[0].element.GetCurrentPattern($invoke).Invoke()
    for ($i=0; $i -lt 50 -and $form.Tag -ne "activated"; $i++) {
        [System.Windows.Forms.Application]::DoEvents()
        Start-Sleep -Milliseconds 20
    }
    if ($form.Tag -ne "activated") { throw "UI Automation action failed" }
    Write-Output "WinForms / UI Automation interaction passed"
} finally {
    $form.Dispose()
}
