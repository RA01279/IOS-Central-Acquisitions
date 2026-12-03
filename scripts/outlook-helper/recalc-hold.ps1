# scripts/outlook-helper/recalc-hold.ps1
#
# Recalculates a COPY of an acquisition model at the other hold length
# (60 <-> 36 months) and saves it, so Hopper can read that hold's sensitivity
# tables. Same approach as South Central's exec summary generator: write the
# month count into Pro Forma's two hold cells, found by label (they move between
# model versions), then a full recalculation so Excel's data tables refresh.
#   "Month of Sale"   -> column D (sale month)
#   "Capitalized NOI" -> column C (first month of the 12 whose NOI is capitalized)
# Prints "HOLD <base> <alternate>" on success. Exit 3 = not a 36/60-month model.
param([Parameter(Mandatory)][string]$InPath, [Parameter(Mandatory)][string]$OutPath)
$ErrorActionPreference = "Stop"
$xl = New-Object -ComObject Excel.Application
try {
  $xl.Visible = $false; $xl.DisplayAlerts = $false; $xl.AskToUpdateLinks = $false; $xl.EnableEvents = $false
  $wb = $xl.Workbooks.Open($InPath, 0, $false)
  try {
    $ws = $wb.Worksheets.Item("Pro Forma")
    $labels = $ws.Range("B1:B400").Value2
    function Find-Row([string]$want) {
      for ($i = 1; $i -le 400; $i++) { $v = $labels[$i, 1]; if ($v -is [string] -and $v.Trim().ToLower() -eq $want) { return $i } }
      throw "Pro Forma has no '$want' row."
    }
    $sale = $ws.Cells.Item((Find-Row "month of sale"), 4)
    $cap = $ws.Cells.Item((Find-Row "capitalized noi"), 3)
    # Both must already hold month counts typed in; anything else is the wrong cell.
    foreach ($cell in $sale, $cap) {
      if ($cell.HasFormula -or -not ($cell.Value2 -is [double])) { throw "Pro Forma $($cell.Address($false, $false)) is not a typed month count." }
    }
    $base = [int]$sale.Value2
    if ($base -eq 60) { $alt = 36 } elseif ($base -eq 36) { $alt = 60 } else { Write-Output "SKIP base hold is $base months"; exit 3 }
    $sale.Value2 = $alt
    $cap.Value2 = $alt
    $xl.Calculation = -4105            # automatic, data tables included
    $xl.CalculateFullRebuild()
    if ([int]$sale.Value2 -ne $alt) { throw "The hold change did not stick." }
    $wb.SaveAs($OutPath, 51)           # .xlsx with freshly cached values
    Write-Output "HOLD $base $alt"
  } finally { $wb.Close($false) }
} finally {
  $xl.Quit()
  [void][Runtime.InteropServices.Marshal]::ReleaseComObject($xl)
}
