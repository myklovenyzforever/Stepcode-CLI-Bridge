# Input and output are private pipes of the active StepCode MCP connection.
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$refs = @('System.dll','System.Core.dll','System.Drawing.dll','System.Windows.Forms.dll','System.Web.Extensions.dll',
    'WindowsBase','UIAutomationClient','UIAutomationTypes')
Add-Type -AssemblyName WindowsBase,UIAutomationClient,UIAutomationTypes
$code = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'Capsule.cs'))
Add-Type -TypeDefinition $code -ReferencedAssemblies $refs
[StepCode.Capsule]::Run()
