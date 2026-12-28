param(
  [Parameter(Mandatory=$true)][string]$NodePath,
  [Parameter(Mandatory=$true)][string]$AppDirectory,
  [Parameter(Mandatory=$true)][string]$DataDirectory
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

function Show-Error([string]$message) {
  [System.Windows.Forms.MessageBox]::Show($message, 'ProjectFlow setup', 'OK', 'Error') | Out-Null
}
function Invoke-Node([string[]]$arguments, [string]$stdinText = '') {
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $NodePath
  $psi.Arguments = ($arguments | ForEach-Object { '"' + $_.Replace('"','\"') + '"' }) -join ' '
  $psi.WorkingDirectory = $AppDirectory
  $psi.UseShellExecute = $false
  $psi.RedirectStandardInput = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.CreateNoWindow = $true
  $process = New-Object System.Diagnostics.Process
  $process.StartInfo = $psi
  [void]$process.Start()
  if ($stdinText) { $process.StandardInput.Write($stdinText) }
  $process.StandardInput.Close()
  $stdout = $process.StandardOutput.ReadToEnd()
  $stderr = $process.StandardError.ReadToEnd()
  $process.WaitForExit()
  if ($process.ExitCode -ne 0) { throw (($stdout + [Environment]::NewLine + $stderr).Trim()) }
  return $stdout
}

$localData = Join-Path $DataDirectory 'data'
$localBusinessDb = Join-Path $localData 'projectflow.sqlite'
$ownerDirectory = Join-Path $DataDirectory 'Owner'
$bootstrapFolder = $null
if (Test-Path $localBusinessDb) {
  foreach ($requiredFile in @('owner-profile.json','owner-public.pem','bootstrap-manifest.json')) {
    if (-not (Test-Path (Join-Path $ownerDirectory $requiredFile))) { throw 'The existing local bootstrap is incomplete. Existing data was preserved; use the recovery workflow.' }
  }
} else {
  $folderDialog = New-Object System.Windows.Forms.FolderBrowserDialog
  $folderDialog.Description = 'Select the synchronised ProjectFlow Bootstrap folder in SharePoint/OneDrive.'
  $folderDialog.ShowNewFolderButton = $false
  if ($folderDialog.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) { exit 2 }
  $bootstrapFolder = $folderDialog.SelectedPath
}

$fileDialog = New-Object System.Windows.Forms.OpenFileDialog
$fileDialog.Title = 'Select the enrolment invitation supplied by the ProjectFlow Owner'
$fileDialog.Filter = 'ProjectFlow enrolment (*.json)|*.json'
$fileDialog.CheckFileExists = $true
if ($fileDialog.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) { exit 2 }
$invitation = $fileDialog.FileName

$form = New-Object System.Windows.Forms.Form
$form.Text = 'ProjectFlow — Join workspace'
$form.Size = New-Object System.Drawing.Size(470, 270)
$form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$form.Font = New-Object System.Drawing.Font('Segoe UI', 9)
$intro = New-Object System.Windows.Forms.Label
$intro.Text = 'Create a local sign-in password for the account authorised by your ProjectFlow Owner. This does not create an Owner or change workspace roles.'
$intro.Location = New-Object System.Drawing.Point(22, 16)
$intro.Size = New-Object System.Drawing.Size(410, 48)
$form.Controls.Add($intro)
$label1 = New-Object System.Windows.Forms.Label
$label1.Text = 'Local password (12–256 characters)'
$label1.Location = New-Object System.Drawing.Point(22, 76)
$label1.Size = New-Object System.Drawing.Size(400, 20)
$form.Controls.Add($label1)
$password = New-Object System.Windows.Forms.TextBox
$password.Location = New-Object System.Drawing.Point(22, 98)
$password.Size = New-Object System.Drawing.Size(410, 25)
$password.UseSystemPasswordChar = $true
$form.Controls.Add($password)
$label2 = New-Object System.Windows.Forms.Label
$label2.Text = 'Confirm local password'
$label2.Location = New-Object System.Drawing.Point(22, 132)
$label2.Size = New-Object System.Drawing.Size(400, 20)
$form.Controls.Add($label2)
$confirmation = New-Object System.Windows.Forms.TextBox
$confirmation.Location = New-Object System.Drawing.Point(22, 154)
$confirmation.Size = New-Object System.Drawing.Size(410, 25)
$confirmation.UseSystemPasswordChar = $true
$form.Controls.Add($confirmation)
$cancel = New-Object System.Windows.Forms.Button
$cancel.Text = 'Cancel'
$cancel.Location = New-Object System.Drawing.Point(250, 195)
$cancel.Size = New-Object System.Drawing.Size(85, 30)
$cancel.DialogResult = [System.Windows.Forms.DialogResult]::Cancel
$form.Controls.Add($cancel)
$join = New-Object System.Windows.Forms.Button
$join.Text = 'Join workspace'
$join.Location = New-Object System.Drawing.Point(345, 195)
$join.Size = New-Object System.Drawing.Size(87, 30)
$join.DialogResult = [System.Windows.Forms.DialogResult]::OK
$form.Controls.Add($join)
$form.AcceptButton = $join
$form.CancelButton = $cancel
if ($form.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) { exit 2 }
if ($password.Text.Length -lt 12 -or $password.Text.Length -gt 256 -or $password.Text -cne $confirmation.Text) {
  Show-Error 'Enter matching passwords between 12 and 256 characters.'
  exit 1
}
$secret = $password.Text
$password.Clear()
$confirmation.Clear()
try {
  $data = $localData
  if (-not (Test-Path $localBusinessDb)) {
    Invoke-Node @((Join-Path $AppDirectory 'scripts/projectflow-bootstrap.mjs'), '--source', $bootstrapFolder, '--data-dir', $data) | Out-Null
  }
  $securePayload = @{ password = $secret; confirmation = $secret } | ConvertTo-Json -Compress
  Invoke-Node @((Join-Path $AppDirectory 'scripts/projectflow-enrolment.mjs'), 'enrol', '--bootstrap-dir', $ownerDirectory, '--invitation', $invitation, '--data-dir', $data) $securePayload | Out-Null
  [System.Windows.Forms.MessageBox]::Show('Workspace verified and this device enrolled. ProjectFlow will now start.', 'ProjectFlow', 'OK', 'Information') | Out-Null
  exit 0
} catch {
  Show-Error $_.Exception.Message
  exit 1
} finally {
  $secret = $null
  $securePayload = $null
}
