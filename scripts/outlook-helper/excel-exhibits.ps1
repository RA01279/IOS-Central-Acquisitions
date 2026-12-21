# scripts/outlook-helper/excel-exhibits.ps1
#
# Everything the exec summary needs from Excel itself, in one session on a COPY
# of the model (South Central's generator does the same; see its esg/snips.py):
#  1. Every snip_ named range exported as a picture, exactly as formatted in the
#     workbook (Overview, Model, Cash Flow, Sensitivity, DelayedDeal/LP).
#     Multi-area ranges give one picture per area; the cash flow is cropped
#     after the last year with figures.
#  2. The other hold length (60 <-> 36 months): Pro Forma's "Month of Sale" (D)
#     and "Capitalized NOI" (C) cells, found by label, set to it; full recalc so
#     the data tables refresh; its sensitivity pictures exported as alt_*; the
#     recalculated workbook saved to -AltPath.
# Output lines: "SNIP <file>", "HOLD <base> <alternate>" or "SKIPHOLD <why>".
# Excel must be visible while copying pictures: the clipboard hand-off is
# unreliable when it is hidden.
param([Parameter(Mandatory)][string]$InPath, [Parameter(Mandatory)][string]$OutDir, [Parameter(Mandatory)][string]$AltPath, [switch]$NoHold)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Windows.Forms

function Export-Area($area, [string]$path) {
  $ws = $area.Worksheet
  $chartObj = $ws.ChartObjects().Add(0, 0, $area.Width, $area.Height)
  $chart = $chartObj.Chart
  try { $chart.ChartArea.Border.LineStyle = -4142; $chart.ChartArea.Format.Fill.Visible = 0 } catch {}
  $ok = $false; $last = $null
  for ($try = 0; $try -lt 6 -and -not $ok; $try++) {
    try {
      # Empty the clipboard first: a failed copy must not paste the previous picture.
      [System.Windows.Forms.Clipboard]::Clear()
      [void]$ws.Activate()
      [void]$area.CopyPicture(1, 2)          # xlScreen, xlBitmap
      Start-Sleep -Milliseconds 350
      [void]$chartObj.Activate()
      [void]$chart.ChartArea.Select()
      [void]$chart.Paste()
      if ($chart.Shapes.Count -ne 1) { throw "expected 1 pasted picture, got $($chart.Shapes.Count)" }
      $ok = $true
    } catch {
      $last = $_
      for ($i = $chart.Shapes.Count; $i -ge 1; $i--) { try { $chart.Shapes.Item($i).Delete() } catch {} }
      Start-Sleep -Milliseconds 600
    }
  }
  if (-not $ok) { $chartObj.Delete(); throw "Could not copy $path : $last" }
  Start-Sleep -Milliseconds 200
  [void]$chart.Export($path, "PNG")
  $chartObj.Delete()
  Write-Output "SNIP $path"
}

# Years 6-10 of a 5-year hold are empty columns: stop at the last year with figures.
function Crop-CashFlow($area) {
  $ws = $area.Worksheet
  $r0 = $area.Row; $c0 = $area.Column; $r1 = $r0 + $area.Rows.Count - 1; $c1 = $c0 + $area.Columns.Count - 1
  $anchor = $null
  foreach ($want in "net cash flow to project", "total income", "noi", "scheduled base rent") {
    for ($r = $r0; $r -le $r1 -and -not $anchor; $r++) { $v = $ws.Cells.Item($r, $c0).Value2; if ($v -is [string] -and $v.Trim().ToLower() -eq $want) { $anchor = $r } }
    if ($anchor) { break }
  }
  if (-not $anchor) { Write-Output -NoEnumerate $area; return }
  $lastCol = $c0 + 1
  for ($c = $c0 + 1; $c -le $c1; $c++) { $v = $ws.Cells.Item($anchor, $c).Value2; if ($v -is [double] -and [Math]::Abs($v) -gt 1e-6) { $lastCol = $c } }
  Write-Output -NoEnumerate $ws.Range($ws.Cells.Item($r0, $c0), $ws.Cells.Item($r1, $lastCol))
}

function Export-Snips($wb, [string]$prefix, [string]$only) {
  foreach ($nm in @($wb.Names)) {
    $short = ($nm.Name -split "!")[-1]
    if (-not $short.ToLower().StartsWith("snip_")) { continue }
    if ($only -and -not $short.ToLower().StartsWith($only)) { continue }
    try { $rng = $nm.RefersToRange } catch { continue }   # a name pointing nowhere is skipped
    $key = $prefix + $short.ToLower()
    # Index the Areas collection: enumerating it in PowerShell unrolls each area into cells.
    $count = $rng.Areas.Count
    if ($count -eq 1) {
      $area = $rng.Areas.Item(1)
      if ($short.ToLower() -eq "snip_cashflow") { $area = Crop-CashFlow $area }
      Export-Area $area (Join-Path $OutDir "$key.png")
    } else {
      for ($i = 1; $i -le $count; $i++) { Export-Area $rng.Areas.Item($i) (Join-Path $OutDir "$key`_$i.png") }
    }
  }
}

$xl = New-Object -ComObject Excel.Application
try {
  $xl.Visible = $true; $xl.DisplayAlerts = $false; $xl.AskToUpdateLinks = $false; $xl.EnableEvents = $false; $xl.ScreenUpdating = $true
  $wb = $xl.Workbooks.Open($InPath, 0, $false)
  try {
    # Pictures as Excel last calculated and saved them: what the deck's figures are read from.
    $xl.Calculation = -4135                       # manual: no recalculation before the base pictures
    Export-Snips $wb "" ""
    if ($NoHold) { Write-Output "SKIPHOLD not requested"; return }
    $ws = $wb.Worksheets.Item("Pro Forma")
    $labels = $ws.Range("B1:B400").Value2
    function Find-Row([string]$want) {
      for ($i = 1; $i -le 400; $i++) { $v = $labels[$i, 1]; if ($v -is [string] -and $v.Trim().ToLower() -eq $want) { return $i } }
      return 0
    }
    $saleRow = Find-Row "month of sale"; $capRow = Find-Row "capitalized noi"
    if (-not $saleRow -or -not $capRow) { Write-Output "SKIPHOLD Pro Forma has no Month of Sale / Capitalized NOI rows"; return }
    $sale = $ws.Cells.Item($saleRow, 4); $cap = $ws.Cells.Item($capRow, 3)
    foreach ($cell in $sale, $cap) {
      if ($cell.HasFormula -or -not ($cell.Value2 -is [double])) { Write-Output "SKIPHOLD Pro Forma $($cell.Address($false, $false)) is not a typed month count"; return }
    }
    $base = [int]$sale.Value2
    if ($base -eq 60) { $alt = 36 } elseif ($base -eq 36) { $alt = 60 } else { Write-Output "SKIPHOLD base hold is $base months"; return }
    # Capitalized NOI keeps its offset from the sale month (60 / 66 -> 36 / 42).
    $cap.Value2 = $alt + ([double]$cap.Value2 - [double]$sale.Value2); $sale.Value2 = $alt
    $xl.Calculation = -4105                       # automatic, data tables included
    $xl.CalculateFullRebuild()
    if ([int]$sale.Value2 -ne $alt) { throw "The hold change did not stick." }
    Export-Snips $wb "alt_" "snip_sensitivity"
    $wb.SaveAs($AltPath, 51)
    Write-Output "HOLD $base $alt"
  } finally { $wb.Close($false) }
} finally {
  $xl.Quit()
  [void][Runtime.InteropServices.Marshal]::ReleaseComObject($xl)
}
