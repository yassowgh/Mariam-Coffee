# Mariam Coffee - POS uploader
# Copies the ASEAL sales tables (Paradox .DB files) and uploads them to the Mariam Coffee website,
# so the reports update by themselves. Runs every 30 minutes through Windows Task Scheduler.
#
#   install.bat      find the ASEAL folder, schedule the upload, upload once now
#   upload-now.bat   upload now (and show what happened)
#   uninstall.bat    stop the automatic upload
#
# Version 3. Two uploads, each only when its files changed:
#   sales:  the sales invoices and their lines, and the item names            -> /api/data (reports)
#   till:   open and closed till orders, their lines, and the till sessions   -> /api/till-audit (deleted-order checks)
# The ASEAL files are only read (opened read-only, shared), never changed.

param([switch]$Install, [switch]$Uninstall, [switch]$Now)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$configPath = Join-Path $here 'config.json'
$statePath = Join-Path $here 'state.json'
$logPath = Join-Path $here 'upload-log.txt'
$taskName = 'Mariam Coffee - upload sales'
$version = '4'
$tables = @('Invoices', 'StockTransDetails', 'Items')
$tillTables = @('CRInvoices', 'CRDetails', 'CROldInvoices', 'CROldDetails', 'CRLog')

function Log([string]$m) {
  $line = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  $m"
  Add-Content -Path $logPath -Value $line -Encoding UTF8
  if ($Install -or $Now) { Write-Host $m }
  # keep the log small
  if ((Get-Item $logPath).Length -gt 500KB) { Get-Content $logPath -Tail 500 | Set-Content $logPath -Encoding UTF8 }
}

$cfg = Get-Content $configPath -Raw -Encoding UTF8 | ConvertFrom-Json

function Find-DbFolders {
  # every folder on this computer that holds Invoices.DB (ASEAL), newest first.
  # There can be old copies / backups; the one the till uses now is the one changed most recently.
  $roots = Get-PSDrive -PSProvider FileSystem -ErrorAction SilentlyContinue | Where-Object { $_.Root -and (Test-Path $_.Root) } | ForEach-Object { $_.Root }
  $hits = @()
  foreach ($r in $roots) {
    try { $hits += Get-ChildItem -Path $r -Filter 'Invoices.DB' -Recurse -Depth 7 -File -ErrorAction SilentlyContinue }
    catch { $hits += Get-ChildItem -Path $r -Filter 'Invoices.DB' -Recurse -File -ErrorAction SilentlyContinue } # older PowerShell
  }
  return $hits | Where-Object { $_.FullName -notmatch '\\(\$Recycle\.Bin|Windows|AppData\\Local\\Temp)\\' -and $_.FullName -notmatch 'mc-upload-' } | Sort-Object LastWriteTime -Descending
}

function Find-TillFolder {
  # the till tables are normally next to Invoices.DB; if not, the newest folder with CROldInvoices.DB
  if ($cfg.dbFolder -and (Test-Path (Join-Path $cfg.dbFolder 'CROldInvoices.DB'))) { return $cfg.dbFolder }
  $roots = Get-PSDrive -PSProvider FileSystem -ErrorAction SilentlyContinue | Where-Object { $_.Root -and (Test-Path $_.Root) } | ForEach-Object { $_.Root }
  $hits = @()
  foreach ($r in $roots) {
    try { $hits += Get-ChildItem -Path $r -Filter 'CROldInvoices.DB' -Recurse -Depth 7 -File -ErrorAction SilentlyContinue }
    catch { $hits += Get-ChildItem -Path $r -Filter 'CROldInvoices.DB' -Recurse -File -ErrorAction SilentlyContinue }
  }
  $h = $hits | Where-Object { $_.FullName -notmatch '\\(\$Recycle\.Bin|Windows|AppData\\Local\\Temp)\\' -and $_.FullName -notmatch 'mc-upload-' } | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if ($h) { return $h.DirectoryName }
  return $null
}

# Copy the files (read-only, shared: the till may have them open), zip them and send them. Returns the zip size.
function Send-Tables($folder, $files, $url, $metaObj) {
  $tmp = Join-Path $env:TEMP ('mc-upload-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $tmp | Out-Null
  $zip = "$tmp.zip"
  try {
    foreach ($f in $files) {
      $rel = $f.FullName.Substring($folder.TrimEnd('\').Length).TrimStart('\')
      $dest = Join-Path $tmp $rel
      New-Item -ItemType Directory -Path (Split-Path $dest) -Force | Out-Null
      $in = [System.IO.File]::Open($f.FullName, 'Open', 'Read', 'ReadWrite')
      try { $out = [System.IO.File]::Create($dest); try { $in.CopyTo($out) } finally { $out.Close() } } finally { $in.Close() }
    }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [System.IO.Compression.ZipFile]::CreateFromDirectory($tmp, $zip, 'Optimal', $false)
    $size = (Get-Item $zip).Length
    if ($size -gt 24MB) { throw "The tables are $([math]::Round($size / 1MB, 1)) MB zipped; the website accepts up to 24 MB." }
    $meta = [uri]::EscapeDataString(($metaObj | ConvertTo-Json -Compress))
    $res = Invoke-WebRequest -Uri ($cfg.site.TrimEnd('/') + $url) -Method Put -InFile $zip -ContentType 'application/zip' `
      -Headers @{ 'x-upload-token' = $cfg.token; 'x-meta' = $meta } -UseBasicParsing -TimeoutSec 300
    return @{ size = $size; status = $res.StatusCode }
  } finally {
    if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue }
    if (Test-Path $zip) { Remove-Item $zip -Force -ErrorAction SilentlyContinue }
  }
}

function Save-Config { $cfg | ConvertTo-Json | Set-Content $configPath -Encoding UTF8 }

if ($Uninstall) {
  schtasks /Delete /TN $taskName /F | Out-Null
  Write-Host 'The automatic upload is stopped. You can delete this folder.'
  exit 0
}

if ($Install) {
  Write-Host 'Mariam Coffee - POS uploader setup'
  Write-Host ''
  # always choose again on install (an old copy may have been chosen before)
  if ($true) {
    Write-Host 'Looking for the ASEAL database (Invoices.DB) on all drives... this can take a few minutes.'
    $list = @(Find-DbFolders)
    $found = $null
    if ($list.Count -gt 0) {
      Write-Host ''
      Write-Host 'Found these ASEAL databases (newest first). The till uses the one changed TODAY:'
      $i = 1
      foreach ($h in $list) { Write-Host ("  [{0}]  last changed {1}   {2}" -f $i, $h.LastWriteTime.ToString('dd MMM yyyy HH:mm'), $h.DirectoryName); $i++ }
      Write-Host ''
      $ans = Read-Host 'Type the number to use and press Enter (just Enter = 1)'
      if (-not $ans) { $ans = '1' }
      if ($ans -match '^\d+$' -and [int]$ans -ge 1 -and [int]$ans -le $list.Count) { $found = $list[[int]$ans - 1].DirectoryName }
      if ($found -and ((Get-Date) - (Get-Item (Join-Path $found 'Invoices.DB')).LastWriteTime).TotalDays -gt 2) {
        Write-Host 'WARNING: this database was not changed in the last 2 days, so it is probably an old copy.'
        $ok = Read-Host 'Use it anyway? (Y/N)'
        if ($ok -notmatch '^[Yy]') { $found = $null }
      }
    }
    if (-not $found) {
      Add-Type -AssemblyName System.Windows.Forms
      $dlg = New-Object System.Windows.Forms.FolderBrowserDialog
      $dlg.Description = 'Choose the ASEAL database folder the till uses now (the one with Invoices.DB)'
      if ($dlg.ShowDialog() -eq 'OK') { $found = $dlg.SelectedPath }
    }
    if (-not $found -or -not (Test-Path (Join-Path $found 'Invoices.DB'))) {
      Write-Host 'Invoices.DB was not found in that folder. Setup stopped.'
      exit 1
    }
    $cfg | Add-Member -NotePropertyName dbFolder -NotePropertyValue $found -Force
    Write-Host 'Looking for the till order tables (CROldInvoices.DB)...'
    $till = Find-TillFolder
    if ($till) { Write-Host "Till tables: $till" } else { Write-Host 'WARNING: the till order tables were not found. Sales will upload, but deleted orders cannot be checked.' }
    $cfg | Add-Member -NotePropertyName tillFolder -NotePropertyValue $till -Force
    Save-Config
  }
  $minutes = if ($cfg.everyMinutes) { [int]$cfg.everyMinutes } else { 30 }
  # run-hidden.vbs starts PowerShell without any window, so nothing pops up on the POS screen
  $tr = "wscript.exe `"$here\run-hidden.vbs`""
  schtasks /Create /TN $taskName /SC MINUTE /MO $minutes /TR $tr /F | Out-Null
  Write-Host "Scheduled: upload every $minutes minutes (only when the sales changed)."
  $Now = $true
  if (Test-Path $statePath) { Remove-Item $statePath -Force }
}

# ---------- automatic update ----------
# The website holds the latest version of this script. If it is newer, it replaces this file (checked first:
# it must come from our website, match its checksum and be a valid PowerShell script). It runs from the next upload on.
try {
  $hdr = @{ 'x-upload-token' = $cfg.token; 'x-uploader-version' = $version }
  $info = Invoke-RestMethod -Uri ($cfg.site.TrimEnd('/') + '/api/uploader/latest') -Headers $hdr -TimeoutSec 60
  if ($info.autoUpdate -and [int]$info.version -gt [int]$version) {
    $res = Invoke-WebRequest -Uri ($cfg.site.TrimEnd('/') + '/api/uploader/latest?script=1') -Headers $hdr -UseBasicParsing -TimeoutSec 120
    $text = [System.Text.Encoding]::UTF8.GetString($res.RawContentStream.ToArray())
    $sha = -join ([System.Security.Cryptography.SHA256]::Create().ComputeHash([System.Text.Encoding]::UTF8.GetBytes($text)) | ForEach-Object { $_.ToString('x2') })
    $errs = $null
    [void][System.Management.Automation.Language.Parser]::ParseInput($text, [ref]$null, [ref]$errs)
    if ($sha -ne $res.Headers['x-sha256']) { throw 'the download did not match its checksum' }
    if ($errs -and $errs.Count) { throw "the new version has errors: $($errs[0].Message)" }
    if ($text -notmatch '# Mariam Coffee - POS uploader') { throw 'the download is not the uploader' }
    $self = Join-Path $here 'MariamCoffeeUploader.ps1'
    Copy-Item $self "$self.bak" -Force
    [System.IO.File]::WriteAllText($self, ($text -replace "`r?`n", "`r`n"), (New-Object System.Text.UTF8Encoding $true))
    Log "Updated the uploader from version $version to version $($info.version). It is used from the next upload."
  }
} catch { Log "Update check failed: $($_.Exception.Message)" }

# ---------- upload ----------
$state = if (Test-Path $statePath) { Get-Content $statePath -Raw | ConvertFrom-Json } else { $null }
$newState = @{ sig = $state.sig; tillSig = $state.tillSig; at = $state.at; tillAt = $state.tillAt }
$failed = $false

# 1) sales tables -> reports
try {
  if (-not $cfg.dbFolder -or -not (Test-Path $cfg.dbFolder)) { throw 'The ASEAL folder is not set or not found. Run install.bat again.' }
  # only the folder itself: a backup copy in a sub-folder must not be mixed in
  $files = Get-ChildItem -Path $cfg.dbFolder -File -ErrorAction SilentlyContinue |
    Where-Object { $_.Extension -ieq '.DB' -and $tables -contains $_.BaseName }
  if (-not $files) { throw "No sales tables (Invoices.DB ...) found in $($cfg.dbFolder)." }
  $sig = ($files | Sort-Object FullName | ForEach-Object { "$($_.FullName)|$($_.Length)|$($_.LastWriteTimeUtc.Ticks)" }) -join ';'
  if ($Now -or -not $state -or $state.sig -ne $sig) {
    $r = Send-Tables $cfg.dbFolder $files '/api/data' @{ name = "POS automatic upload ($env:COMPUTERNAME)"; version = $version }
    $newState.sig = $sig; $newState.at = (Get-Date).ToString('s')
    Log "Uploaded $($files.Count) sales tables ($([math]::Round($r.size / 1KB)) KB). Website answered $($r.status)."
  }
} catch {
  $failed = $true
  $msg = $_.Exception.Message
  if ($_.Exception.Response) { try { $msg += ' - ' + (New-Object IO.StreamReader($_.Exception.Response.GetResponseStream())).ReadToEnd() } catch { } }
  Log "FAILED (sales): $msg"
}

# 2) till tables -> deleted-order checks
try {
  if (-not $cfg.tillFolder -or -not (Test-Path (Join-Path $cfg.tillFolder 'CROldInvoices.DB'))) {
    # look again at most once a day (the search can take minutes)
    if ($Now -or -not $state.tillSearch -or ((Get-Date) - [datetime]$state.tillSearch).TotalHours -gt 24) {
      $t = Find-TillFolder
      $cfg | Add-Member -NotePropertyName tillFolder -NotePropertyValue $t -Force
      Save-Config
      $newState.tillSearch = (Get-Date).ToString('s')
    } else { $newState.tillSearch = $state.tillSearch }
  }
  if ($cfg.tillFolder -and (Test-Path $cfg.tillFolder)) {
    $tfiles = Get-ChildItem -Path $cfg.tillFolder -File -ErrorAction SilentlyContinue |
      Where-Object { $_.Extension -ieq '.DB' -and $tillTables -contains $_.BaseName }
    $tsig = ($tfiles | Sort-Object FullName | ForEach-Object { "$($_.FullName)|$($_.Length)|$($_.LastWriteTimeUtc.Ticks)" }) -join ';'
    if ($tfiles -and ($Now -or -not $state -or $state.tillSig -ne $tsig)) {
      $names = ($tfiles | ForEach-Object { $_.Name }) -join ','
      $r = Send-Tables $cfg.tillFolder $tfiles '/api/till-audit' @{ name = "POS automatic upload ($env:COMPUTERNAME)"; version = $version; folder = $cfg.tillFolder; files = $names }
      $newState.tillSig = $tsig; $newState.tillAt = (Get-Date).ToString('s')
      Log "Uploaded $($tfiles.Count) till tables ($([math]::Round($r.size / 1KB)) KB). Website answered $($r.status)."
    }
  } elseif ($Now) { Log 'Till order tables (CROldInvoices.DB) not found on this computer: deleted orders cannot be checked.' }
} catch {
  $failed = $true
  $msg = $_.Exception.Message
  if ($_.Exception.Response) { try { $msg += ' - ' + (New-Object IO.StreamReader($_.Exception.Response.GetResponseStream())).ReadToEnd() } catch { } }
  Log "FAILED (till): $msg"
}

# 3) MAPOS (the second till program on this computer): once a day, report where it is and what database it uses,
#    so the website can be set up to read it. Only names, sizes and dates are sent, never the contents.
try {
  if ($Now -or -not $state.maposScan -or ((Get-Date) - [datetime]$state.maposScan).TotalHours -gt 24) {
    $newState.maposScan = (Get-Date).ToString('s')
    $places = @()
    foreach ($k in @('HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*')) {
      Get-ItemProperty $k -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -match 'mapos' } | ForEach-Object {
        $places += [pscustomobject]@{ kind = 'installed'; name = $_.DisplayName; version = $_.DisplayVersion; path = $_.InstallLocation }
      }
    }
    $roots = @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:ProgramData, $env:APPDATA, $env:LOCALAPPDATA, $env:PUBLIC) + (Get-PSDrive -PSProvider FileSystem -ErrorAction SilentlyContinue | ForEach-Object { $_.Root })
    $dirs = @()
    foreach ($r in ($roots | Where-Object { $_ -and (Test-Path $_) } | Select-Object -Unique)) {
      $dirs += Get-ChildItem -Path $r -Directory -Recurse -Depth 2 -ErrorAction SilentlyContinue | Where-Object { $_.Name -match 'mapos' }
    }
    $dirs += $places | Where-Object { $_.path -and (Test-Path $_.path) } | ForEach-Object { Get-Item $_.path }
    $files = @()
    foreach ($d in ($dirs | Sort-Object FullName -Unique | Select-Object -First 10)) {
      $files += Get-ChildItem -Path $d.FullName -File -Recurse -Depth 4 -ErrorAction SilentlyContinue |
        Where-Object { $_.Extension -match '^\.(db|db3|sqlite|sqlite3|s3db|mdb|accdb|fdb|gdb|mdf|ldf|sdf|bak|json|config|ini|xml|exe|dll)$' } |
        Sort-Object Length -Descending | Select-Object -First 80 |
        ForEach-Object { [pscustomobject]@{ path = $_.FullName; bytes = $_.Length; changed = $_.LastWriteTime.ToString('s') } }
    }
    $services = Get-Service -ErrorAction SilentlyContinue | Where-Object { $_.Name -match 'mapos|mssql|sqlexpress|firebird|mysql|maria|postgres|mongo' -or $_.DisplayName -match 'mapos' } |
      ForEach-Object { [pscustomobject]@{ name = $_.Name; display = $_.DisplayName; status = "$($_.Status)" } }
    $procs = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -match 'mapos|sqlservr|fbserver|firebird|mysqld|postgres' } |
      ForEach-Object { [pscustomobject]@{ name = $_.ProcessName; path = $(try { $_.Path } catch { '' }) } } | Select-Object -First 20
    $report = @{ computer = $env:COMPUTERNAME; version = $version; at = (Get-Date).ToString('s'); installed = $places; folders = @($dirs | ForEach-Object { $_.FullName } | Select-Object -Unique -First 20); files = $files; services = $services; processes = $procs }
    $json = $report | ConvertTo-Json -Depth 5 -Compress
    Invoke-WebRequest -Uri ($cfg.site.TrimEnd('/') + '/api/uploader/report?kind=mapos') -Method Post -Body ([System.Text.Encoding]::UTF8.GetBytes($json)) -ContentType 'application/json; charset=utf-8' `
      -Headers @{ 'x-upload-token' = $cfg.token } -UseBasicParsing -TimeoutSec 120 | Out-Null
    Log "MAPOS check sent: $(@($dirs).Count) folders, $(@($files).Count) files, $(@($services).Count) database services."
  } else { $newState.maposScan = $state.maposScan }
} catch { Log "MAPOS check failed: $($_.Exception.Message)" }

$newState | ConvertTo-Json | Set-Content $statePath -Encoding UTF8
if ($failed -and ($Install -or $Now)) { exit 1 }
