# Sample only physical children registered by the Code Style Data worker.
param([Parameter(Mandatory=$true)][string]$Directory)
$maxBytes = [int64]0
$samples = 0
while (-not (Test-Path -LiteralPath (Join-Path $Directory 'java-sampler.stop'))) {
    $ids = @(Get-ChildItem -LiteralPath (Join-Path $Directory 'java-live') -File | ForEach-Object { [int]$_.Name })
    if ($ids.Count -gt 0) {
        $processes = @(Get-Process -Id $ids -ErrorAction SilentlyContinue)
        if ($processes.Count -eq $ids.Count) {
            $bytes = [int64]0
            foreach ($item in $processes) { $bytes += $item.PrivateMemorySize64 }
            $maxBytes = [Math]::Max($maxBytes, $bytes)
            $samples++
        }
    }
    Start-Sleep -Milliseconds 200
}
if ($samples -gt 0) {
    @{ peakSumPrivateBytes = $maxBytes; samples = $samples; samplingDelayMs = 200; tool = 'PowerShell Get-Process' } |
        ConvertTo-Json | Set-Content -Encoding utf8 -LiteralPath (Join-Path $Directory 'java-memory.json')
}
