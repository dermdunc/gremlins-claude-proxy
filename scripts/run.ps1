# =============================================================================
# gremlins-claude-proxy — One-Click Launcher (Windows PowerShell)
#
# Edit the configuration below, then run:
#   .\scripts\run.ps1
#
# This script checks prerequisites, builds if needed, and launches the proxy
# with Claude Code.
# =============================================================================

$ErrorActionPreference = "Stop"

# ---------------------------------------------------------------------------
# CONFIGURATION — Edit these values for your environment
# ---------------------------------------------------------------------------

# Required: Your Bedrock guardrail ARN (with version suffix)
if (-not $env:BEDROCK_GUARDRAIL_IDENTIFIER) {
    $env:BEDROCK_GUARDRAIL_IDENTIFIER = ""
}

# Required: Guardrail version number
if (-not $env:BEDROCK_GUARDRAIL_VERSION) {
    $env:BEDROCK_GUARDRAIL_VERSION = ""
}

# Required: AWS region where your guardrail is deployed
if (-not $env:AWS_REGION) {
    $env:AWS_REGION = "us-east-1"
}

# Optional: Corporate HTTPS proxy (uncomment if needed)
# $env:HTTPS_PROXY = "http://proxy.corp.example.com:8080"

# Optional: Corporate CA cert for TLS-inspecting proxies (uncomment if needed)
# $env:NODE_EXTRA_CA_CERTS = "C:\certs\corporate-ca-bundle.pem"

# Optional: Enable guardrail trace output for debugging
# $env:BEDROCK_TRACE = "ENABLED"

# ---------------------------------------------------------------------------
# PREFLIGHT CHECKS — Do not edit below this line
# ---------------------------------------------------------------------------

function Write-Error-And-Exit($msg) {
    Write-Host "ERROR: $msg" -ForegroundColor Red
    exit 1
}

function Write-Warning-Msg($msg) {
    Write-Host "WARN:  $msg" -ForegroundColor Yellow
}

function Write-OK($msg) {
    Write-Host "OK:    $msg" -ForegroundColor Green
}

# Find the project root (relative to this script)
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ProjectDir = Split-Path -Parent $ScriptDir

Write-Host "gremlins-claude-proxy launcher"
Write-Host "=============================="
Write-Host ""

# Check Node.js
try {
    $nodeVersion = (node --version) -replace 'v', ''
    $nodeMajor = [int]($nodeVersion.Split('.')[0])
    if ($nodeMajor -lt 18) {
        Write-Error-And-Exit "Node.js >= 18 required (found v$nodeVersion). Download from https://nodejs.org/"
    }
    Write-OK "Node.js v$nodeVersion"
} catch {
    Write-Error-And-Exit "Node.js is not installed. Download from https://nodejs.org/ or run: winget install OpenJS.NodeJS.LTS"
}

# Check npm
try {
    $npmVersion = npm --version
    Write-OK "npm $npmVersion"
} catch {
    Write-Error-And-Exit "npm is not installed."
}

# Check claude
try {
    $claudePath = (Get-Command claude).Source
    Write-OK "claude found at $claudePath"
} catch {
    Write-Error-And-Exit "'claude' command not found on PATH. Install Claude Code first."
}

# Check AWS credentials
try {
    $null = Get-Command aws -ErrorAction Stop
    try {
        $identity = aws sts get-caller-identity --query 'Account' --output text 2>$null
        Write-OK "AWS credentials valid (account: $identity)"
    } catch {
        Write-Warning-Msg "AWS credentials not configured or expired. Run: aws sso login"
    }
} catch {
    Write-Warning-Msg "AWS CLI not installed — credentials must be set via environment variables."
}

# Check required config
if ([string]::IsNullOrEmpty($env:BEDROCK_GUARDRAIL_IDENTIFIER)) {
    Write-Error-And-Exit "BEDROCK_GUARDRAIL_IDENTIFIER is not set. Edit this script or set the environment variable."
}
if ([string]::IsNullOrEmpty($env:BEDROCK_GUARDRAIL_VERSION)) {
    Write-Error-And-Exit "BEDROCK_GUARDRAIL_VERSION is not set. Edit this script or set the environment variable."
}
Write-OK "Guardrail: $env:BEDROCK_GUARDRAIL_IDENTIFIER (v$env:BEDROCK_GUARDRAIL_VERSION)"

Write-Host ""

# ---------------------------------------------------------------------------
# BUILD (if needed)
# ---------------------------------------------------------------------------

Push-Location $ProjectDir

if (-not (Test-Path "node_modules")) {
    Write-Host "Installing dependencies..."
    npm install
    Write-Host ""
}

if (-not (Test-Path "dist\cli.js")) {
    Write-Host "Building proxy..."
    npm run build
    Write-Host ""
}

# ---------------------------------------------------------------------------
# LAUNCH
# ---------------------------------------------------------------------------

Write-Host "Starting proxy + Claude Code..."
Write-Host ""

try {
    node dist/cli.js @args
} finally {
    Pop-Location
}
