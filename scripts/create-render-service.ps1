param(
  [string]$OwnerId = $env:RENDER_OWNER_ID,
  [string]$Repo = "https://github.com/chiziuwaga/afaprotocol",
  [string]$Branch = "main",
  [string]$ServiceName = "agent-authority-protocol",
  [string]$ApiUrl = "https://afaprotocol.onrender.com"
)

$ErrorActionPreference = "Stop"

if (-not $env:RENDER_API_KEY) {
  throw "Set RENDER_API_KEY before running this script."
}

if (-not $OwnerId) {
  throw "Set RENDER_OWNER_ID or pass -OwnerId."
}

$headers = @{
  Authorization = "Bearer $env:RENDER_API_KEY"
  Accept = "application/json"
  "Content-Type" = "application/json"
}

$body = @{
  type = "static_site"
  name = $ServiceName
  ownerId = $OwnerId
  repo = $Repo
  autoDeploy = "yes"
  branch = $Branch
  buildFilter = @{
    paths = @("src/**", "scripts/**", "package.json", "render.yaml")
  }
  envVars = @(
    @{ key = "AGENT_AUTHORITY_API_URL"; value = $ApiUrl }
  )
  serviceDetails = @{
    buildCommand = "node scripts/build.mjs"
    publishPath = "dist"
    routes = @(
      @{ type = "rewrite"; source = "/*"; destination = "/index.html" }
    )
    headers = @(
      @{ path = "/*"; name = "X-Frame-Options"; value = "SAMEORIGIN" }
      @{ path = "/*"; name = "X-Content-Type-Options"; value = "nosniff" }
      @{ path = "/*"; name = "Referrer-Policy"; value = "strict-origin-when-cross-origin" }
    )
  }
} | ConvertTo-Json -Depth 10

try {
  $response = Invoke-RestMethod -Method Post -Uri "https://api.render.com/v1/services" -Headers $headers -Body $body
  $service = $response.service
  [PSCustomObject]@{
    id = $service.id
    name = $service.name
    type = $service.type
    repo = $service.repo
    autoDeploy = $service.autoDeploy
    dashboardUrl = $service.dashboardUrl
    deployId = $response.deployId
  } | ConvertTo-Json -Depth 4
} catch {
  $message = $_.ErrorDetails.Message
  if ($message) {
    Write-Error $message
  }
  throw
}