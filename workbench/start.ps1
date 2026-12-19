$ErrorActionPreference = 'Stop'
$oldKey = $env:OPENAI_API_KEY
$oldPort = $env:PORT
try {
    if (!$oldKey) {
        $secret = Read-Host 'OpenAI API key (Enter for text only)' -AsSecureString
        if ($secret.Length) {
            $env:OPENAI_API_KEY = [System.Net.NetworkCredential]::new('', $secret).Password
        }
    }
    if (!$oldPort) { $env:PORT = '3488' }
    node (Join-Path $PSScriptRoot '../workbench-3d/demo/server.mjs')
} finally {
    $env:OPENAI_API_KEY = $oldKey
    $env:PORT = $oldPort
}
