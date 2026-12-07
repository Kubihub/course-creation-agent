# Windows version of run_local.sh: starts all 4 agents and the web app,
# using Gemma in local Ollama (no Google Cloud project or billing needed).
# Usage:  powershell -ExecutionPolicy Bypass -File .\run_local.ps1

$ErrorActionPreference = "Stop"
$Root = $PSScriptRoot
$Ports = 8000, 8001, 8002, 8003, 8004

Write-Host "Stopping any existing processes on ports 8000-8004..."
foreach ($port in $Ports) {
    Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue |
        ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }
}

# Common environment variables for local development
$env:GOOGLE_GENAI_USE_VERTEXAI = "False"
$env:OLLAMA_API_BASE = "http://localhost:11434"
$env:OLLAMA_MODEL = "gemma3:4b"
$env:PYTHONIOENCODING = "utf-8"
$env:PYTHONUNBUFFERED = "1"  # show print() output in the logs right away
$env:RESEARCHER_AGENT_CARD_URL = "http://localhost:8001/a2a/agent/.well-known/agent-card.json"
$env:JUDGE_AGENT_CARD_URL = "http://localhost:8002/a2a/agent/.well-known/agent-card.json"
$env:CONTENT_BUILDER_AGENT_CARD_URL = "http://localhost:8003/a2a/agent/.well-known/agent-card.json"
$env:AGENT_SERVER_URL = "http://localhost:8004"

$LogDir = Join-Path $Root "logs"
New-Item -ItemType Directory -Force $LogDir | Out-Null

function Start-Service($Name, $Dir, [string[]]$UvArgs) {
    Write-Host "Starting $Name (logs\$Name.log)..."
    Start-Process -FilePath "uv" -ArgumentList (@("run") + $UvArgs) `
        -WorkingDirectory (Join-Path $Root $Dir) -NoNewWindow -PassThru `
        -RedirectStandardOutput (Join-Path $LogDir "$Name.out.log") `
        -RedirectStandardError (Join-Path $LogDir "$Name.log")
}

$procs = @(
    Start-Service "researcher" "agents\researcher" @("adk_app.py", "--host", "0.0.0.0", "--port", "8001", "--a2a", ".")
    Start-Service "judge" "agents\judge" @("adk_app.py", "--host", "0.0.0.0", "--port", "8002", "--a2a", ".")
    Start-Service "content_builder" "agents\content_builder" @("adk_app.py", "--host", "0.0.0.0", "--port", "8003", "--a2a", ".")
)
# The orchestrator reads the other agents' cards at startup, so give them a moment
Start-Sleep -Seconds 10
$procs += Start-Service "orchestrator" "agents\orchestrator" @("adk_app.py", "--host", "0.0.0.0", "--port", "8004", ".")
Start-Sleep -Seconds 5
$procs += Start-Service "app" "app" @("uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000")

Write-Host ""
Write-Host "All agents started!"
Write-Host "Researcher:      http://localhost:8001"
Write-Host "Judge:           http://localhost:8002"
Write-Host "Content Builder: http://localhost:8003"
Write-Host "Orchestrator:    http://localhost:8004"
Write-Host "Web App:         http://localhost:8000"
Write-Host ""
Write-Host "Press Ctrl+C to stop all agents."

try {
    while ($true) { Start-Sleep -Seconds 1 }
}
finally {
    Write-Host "Stopping all agents..."
    foreach ($p in $procs) {
        # /T also stops the Python process that uv started
        & taskkill /PID $p.Id /T /F 2>$null | Out-Null
    }
}
