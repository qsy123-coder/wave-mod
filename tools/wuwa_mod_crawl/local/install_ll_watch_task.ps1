# Register the LoversLab watch task (crawler).
# ASCII-only on purpose: Windows PowerShell 5.1 decodes BOM-less .ps1 as ANSI,
# so any non-ASCII text in here would get mangled (see README pitfalls).
# Re-run this after moving the project folder.
$root = Split-Path -Parent $PSScriptRoot
$wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
$hidden = Join-Path $root 'local\hidden_run.vbs'
$bat = Join-Path $root 'local\run_ll.bat'

$action = New-ScheduledTaskAction -Execute $wscript -Argument ('//B //Nologo "{0}" "{1}"' -f $hidden, $bat)

# Every 20 minutes, repeat indefinitely.
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) `
    -RepetitionInterval (New-TimeSpan -Minutes 20)

# 15-minute execution limit: five listing pages plus a few file pages through
# a headless Chrome + Cloudflare challenge. A hung run must not pile up.
$settings = New-ScheduledTaskSettingsSet `
    -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries `
    -StartWhenAvailable `
    -MultipleInstances IgnoreNew `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 15)

Register-ScheduledTask -TaskName 'LoversLabModWatch' `
    -Action $action -Trigger $trigger -Settings $settings -Force `
    -Description 'LoversLab crawler (Wuthering Waves only, headless Chrome)' | Out-Null

$task = Get-ScheduledTask -TaskName 'LoversLabModWatch'
$info = Get-ScheduledTaskInfo -TaskName 'LoversLabModWatch'
Write-Output ('Registered: {0} / state={1} / limit={2} / next={3}' -f `
    $task.TaskName, $task.State, $task.Settings.ExecutionTimeLimit, $info.NextRunTime)
