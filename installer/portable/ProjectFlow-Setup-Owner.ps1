param(
  [Parameter(Mandatory=$true)][string]$NodePath,
  [Parameter(Mandatory=$true)][string]$OwnerScript,
  [Parameter(Mandatory=$true)][string]$KeyDir,
  [Parameter(Mandatory=$true)][string]$DataDir
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$profilePath = Join-Path $KeyDir 'owner-profile.json'
$hasProfile = Test-Path -LiteralPath $profilePath
$form = New-Object System.Windows.Forms.Form
$form.Text = 'ProjectFlow — Owner Setup'
$form.Size = New-Object System.Drawing.Size(470, $(if ($hasProfile) { 330 } else { 470 }))
$form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$form.Font = New-Object System.Drawing.Font('Segoe UI', 9)

function Add-Field([string]$label, [int]$top, [bool]$secret = $false) {
  $caption = New-Object System.Windows.Forms.Label
  $caption.Text = $label
  $caption.Location = New-Object System.Drawing.Point(24, $top)
  $caption.Size = New-Object System.Drawing.Size(400, 20)
  $form.Controls.Add($caption)
  $field = New-Object System.Windows.Forms.TextBox
  $field.Location = New-Object System.Drawing.Point(24, ($top + 22))
  $field.Size = New-Object System.Drawing.Size(400, 25)
  $field.UseSystemPasswordChar = $secret
  $form.Controls.Add($field)
  return $field
}

$intro = New-Object System.Windows.Forms.Label
$intro.Text = 'Create the local Owner credentials for this ProjectFlow installation. Your password stays on this PC.'
$intro.Location = New-Object System.Drawing.Point(24, 16)
$intro.Size = New-Object System.Drawing.Size(400, 42)
$form.Controls.Add($intro)
$top = 66
if (-not $hasProfile) {
  $username = Add-Field 'Owner username' $top
  $top += 58
  $displayName = Add-Field 'Display name' $top
  $top += 58
  $email = Add-Field 'Email address' $top
  $top += 58
}
$password = Add-Field 'Password (12–256 characters)' $top $true
$top += 58
$confirmation = Add-Field 'Confirm password' $top $true
$top += 62
$cancel = New-Object System.Windows.Forms.Button
$cancel.Text = 'Cancel'
$cancel.Location = New-Object System.Drawing.Point(244, $top)
$cancel.Size = New-Object System.Drawing.Size(85, 30)
$cancel.DialogResult = [System.Windows.Forms.DialogResult]::Cancel
$form.Controls.Add($cancel)
$submit = New-Object System.Windows.Forms.Button
$submit.Text = 'Create Owner'
$submit.Location = New-Object System.Drawing.Point(339, $top)
$submit.Size = New-Object System.Drawing.Size(85, 30)
$submit.DialogResult = [System.Windows.Forms.DialogResult]::OK
$form.Controls.Add($submit)
$form.AcceptButton = $submit
$form.CancelButton = $cancel
$result = $form.ShowDialog()
if ($result -ne [System.Windows.Forms.DialogResult]::OK) { exit 2 }

if ($password.Text.Length -lt 12 -or $password.Text.Length -gt 256) {
  [System.Windows.Forms.MessageBox]::Show('Password must contain between 12 and 256 characters.', 'ProjectFlow', 'OK', 'Warning') | Out-Null
  exit 1
}
if ($password.Text -cne $confirmation.Text) {
  [System.Windows.Forms.MessageBox]::Show('The passwords do not match.', 'ProjectFlow', 'OK', 'Warning') | Out-Null
  exit 1
}
$payload = @{
  password = $password.Text
  confirmation = $confirmation.Text
}
if (-not $hasProfile) {
  $payload.username = $username.Text
  $payload.displayName = $displayName.Text
  $payload.email = $email.Text
}
$json = $payload | ConvertTo-Json -Compress
$password.Clear()
$confirmation.Clear()
$payload.Clear()

$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = $NodePath
$psi.Arguments = '"' + $OwnerScript + '" provision --key-dir "' + $KeyDir + '" --data-dir "' + $DataDir + '" --input-stdin'
$psi.UseShellExecute = $false
$psi.RedirectStandardInput = $true
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $true
$psi.CreateNoWindow = $true
$process = New-Object System.Diagnostics.Process
$process.StartInfo = $psi
[void]$process.Start()
$process.StandardInput.Write($json)
$process.StandardInput.Close()
$json = $null
$output = $process.StandardOutput.ReadToEnd()
$errorOutput = $process.StandardError.ReadToEnd()
$process.WaitForExit()
if ($process.ExitCode -ne 0) {
  [System.Windows.Forms.MessageBox]::Show(($output + [Environment]::NewLine + $errorOutput), 'ProjectFlow Owner setup failed', 'OK', 'Error') | Out-Null
  exit 1
}
[System.Windows.Forms.MessageBox]::Show('Your ProjectFlow Owner account is ready. ProjectFlow will now start.', 'ProjectFlow', 'OK', 'Information') | Out-Null
exit 0
