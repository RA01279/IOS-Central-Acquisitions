# scripts/outlook-helper/excel-scenarios.ps1
#
# Runs the IC deck's required sensitivities through the workbook itself: set
# the model's own inputs, recalculate in Excel, read its outputs. Nothing about
# the cash flow is reimplemented here. Hopper writes the spec (lib/ic-deck/
# scenarios.ts finds every cell by label); this script only executes it.
#
#   spec.inputs    { name: ["Sheet!A1", ...] }   cells set together for that input
#   spec.outputs   { name: "Sheet!A1" }          cells read after each recalc
#   spec.scenarios [{ id, set: { name: value } }]
#   spec.caseSlot  { switch, slot, prefixes }      optional: set.case = "Rent -10%" copies the
#                  values of "Argus - Rent -10%" (and its Lease Audit / MLA tabs) into the
#                  model's own "<prefix><slot>" tabs, points the case switch at the slot,
#                  recalculates, then puts the slot tabs and switch back.
#
# Before any scenario: every input cell must be a typed number (not a formula),
# and a full recalculation of the untouched workbook must reproduce the saved
# outputs within 1 bp (0.0001), or the run stops. Results are written as JSON.

param([Parameter(Mandatory)][string]$InPath, [Parameter(Mandatory)][string]$SpecPath, [Parameter(Mandatory)][string]$OutPath)
# Excel resolves relative paths against its own folder, not ours.
$InPath = [IO.Path]::GetFullPath($InPath); $SpecPath = [IO.Path]::GetFullPath($SpecPath); $OutPath = [IO.Path]::GetFullPath($OutPath)
$ErrorActionPreference = "Stop"
$spec = Get-Content -Raw -Path $SpecPath | ConvertFrom-Json
$started = Get-Date

function Get-Cell($wb, [string]$ref) {
  $i = $ref.LastIndexOf("!")
  $sheet = $ref.Substring(0, $i).Trim("'").Replace("''", "'")
  return $wb.Worksheets.Item($sheet).Range($ref.Substring($i + 1))
}
function Read-Outputs($wb) {
  $o = [ordered]@{}
  foreach ($p in $spec.outputs.PSObject.Properties) {
    $v = (Get-Cell $wb $p.Value).Value2
    $o[$p.Name] = if ($v -is [double]) { $v } else { $null }
  }
  return $o
}

$xl = New-Object -ComObject Excel.Application
try {
  $xl.Visible = $false; $xl.DisplayAlerts = $false; $xl.AskToUpdateLinks = $false; $xl.EnableEvents = $false; $xl.ScreenUpdating = $false
  $wb = $xl.Workbooks.Open($InPath, 0, $false)
  try {
    $xl.Calculation = -4135   # manual: values change only when this script recalculates

    # 1. Inputs are typed numbers, and remember the base value of each.
    $base = @{}
    foreach ($p in $spec.inputs.PSObject.Properties) {
      $cells = @($p.Value | ForEach-Object { Get-Cell $wb $_ })
      foreach ($c in $cells) {
        if ($c.HasFormula -or -not ($c.Value2 -is [double])) { throw "INPUT $($p.Name): $($c.Worksheet.Name)!$($c.Address($false, $false)) is not a typed number ($($c.Formula))" }
      }
      $base[$p.Name] = @($cells | ForEach-Object { $_.Value2 })
    }

    # 2. Base case: the saved outputs, then a full recalculation of the untouched workbook.
    $saved = Read-Outputs $wb
    $xl.CalculateFull()
    $recalc = Read-Outputs $wb
    $drift = @()
    foreach ($k in $saved.Keys) {
      if ($null -eq $saved[$k] -or $null -eq $recalc[$k]) { continue }
      if ([math]::Abs($saved[$k] - $recalc[$k]) -gt 0.0001) { $drift += "$k saved $($saved[$k]) recalculated $($recalc[$k])" }
    }
    if ($drift.Count) { throw "BASE The recalculated base case differs from the saved model by more than 1 bp: $($drift -join '; ')" }

    # Case slot: remember the slot tabs and the switch so they can be put back.
    $slotSaved = @{}; $switchCell = $null; $switchBase = $null; $currentCase = $null
    if ($spec.caseSlot) {
      $switchCell = Get-Cell $wb $spec.caseSlot.switch; $switchBase = $switchCell.Value2
      # A scratch copy of each slot tab (the workbook is never saved).
      foreach ($pre in $spec.caseSlot.prefixes) {
        $t = $wb.Worksheets.Item("$pre$($spec.caseSlot.slot)")
        $tmp = $wb.Worksheets.Add(); $tmp.Name = "__slot_" + $slotSaved.Count
        $addr = $t.UsedRange.Address(); $t.UsedRange.Copy($tmp.Range($addr)) | Out-Null
        $slotSaved[$pre] = @{ sheet = $tmp; addr = $addr }
      }
    }
    function Use-Case([string]$name) {
      if ($script:currentCase -eq $name) { return }
      foreach ($pre in $spec.caseSlot.prefixes) {
        $src = $wb.Worksheets.Item("$pre$name"); $dst = $wb.Worksheets.Item("$pre$($spec.caseSlot.slot)")
        $dst.UsedRange.ClearContents() | Out-Null
        $u = $src.UsedRange
        $u.Copy($dst.Range($u.Address())) | Out-Null
      }
      $switchCell.Value2 = [string]$spec.caseSlot.slot
      $script:currentCase = $name
    }
    function Reset-Case {
      if (-not $spec.caseSlot -or -not $script:currentCase) { return }
      foreach ($pre in $spec.caseSlot.prefixes) {
        $dst = $wb.Worksheets.Item("$pre$($spec.caseSlot.slot)"); $dst.UsedRange.ClearContents() | Out-Null
        $k = $slotSaved[$pre]; $k.sheet.Range($k.addr).Copy($dst.Range($k.addr)) | Out-Null
      }
      $switchCell.Value2 = [string]$switchBase
      $script:currentCase = $null
    }

    # 3. Scenarios: set, recalculate, read; inputs restored to base after each.
    $results = @()
    foreach ($s in $spec.scenarios) {
      $caseName = $s.set.case
      if ($caseName) { if (-not $spec.caseSlot) { throw "CASE scenario $($s.id) needs spec.caseSlot" }; Use-Case $caseName } else { Reset-Case }
      foreach ($p in $s.set.PSObject.Properties) {
        if ($p.Name -eq "case") { continue }
        foreach ($ref in @($spec.inputs.($p.Name))) { (Get-Cell $wb $ref).Value2 = [double]$p.Value }
      }
      $xl.Calculate()
      $results += [ordered]@{ id = $s.id; outputs = (Read-Outputs $wb) }
      foreach ($p in $s.set.PSObject.Properties) {
        if ($p.Name -eq "case") { continue }
        $refs = @($spec.inputs.($p.Name))
        for ($j = 0; $j -lt $refs.Count; $j++) { (Get-Cell $wb $refs[$j]).Value2 = $base[$p.Name][$j] }
      }
    }
    Reset-Case
    $xl.Calculate()
    $after = Read-Outputs $wb
    foreach ($k in $saved.Keys) {
      if ($null -ne $saved[$k] -and $null -ne $after[$k] -and [math]::Abs($saved[$k] - $after[$k]) -gt 0.0001) { throw "RESTORE $k did not return to base after the scenarios ($($after[$k]) vs $($saved[$k]))" }
    }

    $out = [ordered]@{
      version = 1; engine = "Excel $($xl.Version)"; seconds = [math]::Round(((Get-Date) - $started).TotalSeconds, 1)
      base = [ordered]@{ saved = $saved; recalculated = $recalc }
      inputs = $base; results = $results
    }
    $out | ConvertTo-Json -Depth 8 | Set-Content -Path $OutPath -Encoding utf8
    Write-Output "SCENARIOS $($results.Count) in $($out.seconds)s"
  } finally { $wb.Close($false) }
} finally {
  $xl.Quit()
  [void][Runtime.InteropServices.Marshal]::ReleaseComObject($xl)
}
