# Kodu invokes this fixed helper with data in the environment, never as script text.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$request = ConvertFrom-Json -InputObject $env:KODU_ACTION
if ($request.action -eq 'dictate') {
    Add-Type -AssemblyName System.Speech
    $engine = [System.Speech.Recognition.SpeechRecognitionEngine]::new()
    try {
        $engine.LoadGrammar([System.Speech.Recognition.DictationGrammar]::new())
        $engine.SetInputToDefaultAudioDevice()
        $speech = $engine.Recognize([TimeSpan]::FromSeconds(8))
        if (!$speech) { throw 'No speech recognized. Check the Windows speech language and microphone.' }
        [Console]::Write($speech.Text)
    } finally { $engine.Dispose() }
    exit
}

function Get-WindowBinding($process) {
    [PSCustomObject]@{
        pid = $process.Id
        started = [string]$process.StartTime.ToUniversalTime().Ticks
        handle = [string]$process.MainWindowHandle.ToInt64()
        title = $process.MainWindowTitle
        exe = $process.Path
    }
}
if ($request.action -eq 'list') {
    $items = @(Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.Path -eq $env:KODU_BUILD } |
        ForEach-Object { Get-WindowBinding $_ })
    [Console]::Write((ConvertTo-Json -InputObject $items -Compress))
    exit
}
function Confirm-Window {
    $binding = Get-WindowBinding (Get-Process -Id $request.pid)
    if ($binding.started -ne $request.started -or $binding.handle -ne $request.handle -or
        $binding.handle -eq '0' -or $binding.exe -ne $env:KODU_BUILD) {
        throw 'The selected development window changed. Select the build again.'
    }
}
Confirm-Window
$handle = [IntPtr]::new([long]$request.handle)
if ($request.action -eq 'screenshot') {
    Add-Type -AssemblyName System.Drawing
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class WindowOnly {
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr window, IntPtr dc, uint flags);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, out Rect rect);
    public struct Rect { public int left, top, right, bottom; }
}
'@
    $rect = [WindowOnly+Rect]::new()
    if (![WindowOnly]::GetWindowRect($handle,[ref]$rect)) { throw 'Window not available.' }
    $width = $rect.right - $rect.left
    $height = $rect.bottom - $rect.top
    if ($width -le 0 -or $height -le 0 -or $width * $height -gt 16000000) { throw 'Resize the window before capturing.' }
    $image = [Drawing.Bitmap]::new($width,$height)
    $graphics = [Drawing.Graphics]::FromImage($image)
    $dc = $graphics.GetHdc()
    try {
        Confirm-Window
        if (![WindowOnly]::PrintWindow($handle,$dc,2)) { throw 'Window capture unavailable.' }
    } finally { $graphics.ReleaseHdc($dc); $graphics.Dispose() }
    $scale = [Math]::Min(1.0, 1440.0 / [Math]::Max($width,$height))
    $scaled = [Drawing.Bitmap]::new($image,[int]($width*$scale),[int]($height*$scale))
    $buffer = [IO.MemoryStream]::new()
    $scaled.Save($buffer,[Drawing.Imaging.ImageFormat]::Jpeg)
    [Console]::Write([Convert]::ToBase64String($buffer.ToArray()))
    exit
}

Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$rootNode = [Windows.Automation.AutomationElement]::FromHandle($handle)
if ($rootNode.Current.ProcessId -ne $request.pid) { throw 'Window owner changed.' }
$walker = [Windows.Automation.TreeWalker]::ControlViewWalker
$queue = [Collections.Queue]::new()
$queue.Enqueue($rootNode)
$rows = [Collections.Generic.List[object]]::new()
while ($queue.Count -and $rows.Count -lt 120) {
    $node = $queue.Dequeue()
    $data = $node.Current
    if ($data.IsPassword) { continue }
    $name = [string]$data.Name
    $name = $name.Substring(0,[Math]::Min(120, $name.Length))
    $role = $data.ControlType.ProgrammaticName.Replace('ControlType.', '')
    $pattern = $null
    $canInvoke = $data.IsEnabled -and !$data.IsOffscreen -and $node.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern,[ref]$pattern)
    $id = $node.GetRuntimeId() -join '.'
    if ($request.action -eq 'invoke' -and $request.target -ceq $id) {
        if (!$canInvoke -or $request.name -cne $name -or $request.role -cne $role) { throw 'The control changed. Inspect again.' }
        Confirm-Window
        $pattern.Invoke()
        [Console]::Write('Invoked the selected control. Inspect again to check the result.')
        exit
    }
    $rows.Add([PSCustomObject]@{ name=$name; role=$role; id=$id; canInvoke=$canInvoke })
    $child = $walker.GetFirstChild($node)
    while ($child -and $queue.Count -lt 120) {
        $queue.Enqueue($child)
        $child = $walker.GetNextSibling($child)
    }
}
if ($request.action -eq 'invoke') { throw 'Control no longer available. Inspect again.' }
[Console]::Write((ConvertTo-Json -InputObject $rows.ToArray() -Compress))
