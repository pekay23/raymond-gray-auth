# Kilo Session Export Script
# Exports all sessions for target projects to JSON files
# Usage: .\export-kilo-sessions.ps1

$ErrorActionPreference = "Continue"
$kilo = "C:\Users\Pekay\.bun\install\global\node_modules\.bin\kilo.exe"
$projects = @("aerojet-academy", "aerojet-aviation", "aerojet-careers", "after-sales", "exochet-web", "FarmManagementDashboard", "goatmaster", "invoice-app", "loons and blooms", "novastarmontissorischool", "raymond-gray-auth", "raymond-gray-autosales", "raymond-gray-platform", "raymond-gray-remote-support", "raymond-gray-vehicle-services", "raymond-gray-vmms", "samuel-hughes-portfolio", "schoolportalsystem", "smart-pos-rebuild", "powered solutions")

foreach ($project in $projects) {
    $worktree = "C:/Projects/$project"
    $exportDir = "C:\Projects\$project\kilo-sessions"
    New-Item -ItemType Directory -Path $exportDir -Force | Out-Null
    
    # Get session IDs
    $sessions = & $kilo db "SELECT s.id FROM session s JOIN project p ON s.project_id = p.id WHERE p.worktree = '$worktree';" 2>$null | Select-Object -Skip 1
    
    Write-Host "Exporting $($sessions.Count) sessions for $project..."
    
    $importCommands = @()
    foreach ($session in $sessions) {
        $sessionId = $session.Trim()
        if (-not $sessionId) { continue }
        
        $outputFile = "$exportDir\$sessionId.json"
        & $kilo export $sessionId --sanitize 2>$null | Out-File -FilePath $outputFile -Encoding utf8
        
        if (Test-Path $outputFile) {
            $importCommands += "kilo import https://raw.githubusercontent.com/pekay23/$(($project -replace ' ', '-').ToLower())/main/kilo-sessions/$sessionId.json"
        }
    }
    
    # Save import commands
    $importCommands | Out-File -FilePath "$exportDir\import-commands.txt" -Encoding utf8
    Write-Host "  Exported $($importCommands.Count) sessions. Import commands saved to $exportDir\import-commands.txt"
}
Write-Host ""
Write-Host "Export complete! Review the kilo-sessions/ directories in each project."
