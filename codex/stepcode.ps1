# One-shot Windows accessibility client. Do not type into the chat or use the clipboard.
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
$request = [Console]::In.ReadToEnd() | ConvertFrom-Json
$target = $null
foreach ($folder in @('Programs','CommonPrograms')) {
    $shortcut = Join-Path ([Environment]::GetFolderPath($folder)) 'StepCode.lnk'
    if (Test-Path -LiteralPath $shortcut -PathType Leaf) {
        $target = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut).TargetPath
        if ([IO.Path]::GetFileName($target) -eq 'StepCode.exe' -and (Test-Path -LiteralPath $target -PathType Leaf)) { break }
        $target = $null
    }
}
if (!$target) {
    foreach ($dir in @("$env:LOCALAPPDATA\Programs", $env:ProgramFiles)) {
        $candidate = Join-Path $dir 'StepCode\StepCode.exe'
        if (Test-Path -LiteralPath $candidate -PathType Leaf) { $target = $candidate; break }
    }
}
if (!$target) { Write-Output 'not-installed'; exit }
# StepCode's single-instance handler restores an open window. The workspace
# environment only applies on a cold launch. No prompts, tokens or shell arguments.
$start = [Diagnostics.ProcessStartInfo]::new($target)
$start.WorkingDirectory = [IO.Path]::GetDirectoryName($target)
$start.UseShellExecute = $false
$start.EnvironmentVariables['STEPCODE_WEB_CWD'] = [string]$request.cwd
foreach ($key in @('ELECTRON_RUN_AS_NODE','STEP_API_KEY','STEP_PERMISSION_PRESET','STEP_APPROVAL_MODE','STEP_NON_INTERACTIVE_APPROVAL','CODEX_THREAD_ID')) {
    $start.EnvironmentVariables.Remove($key)
}
[Diagnostics.Process]::Start($start).Dispose()
if ($request.title -cnotmatch ' C-[0-9a-f]{10}$') { Write-Output 'opened'; exit }
Add-Type -AssemblyName WindowsBase,UIAutomationClient,UIAutomationTypes
$code = @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Automation;
public static class StepCodeNavigation {
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr window, int cmd);
    static AutomationElement FindWindow(string exe) {
        foreach (var p in Process.GetProcessesByName("StepCode")) using (p) {
            try {
                if (p.MainWindowHandle != IntPtr.Zero && String.Equals(p.MainModule.FileName, exe, StringComparison.OrdinalIgnoreCase)) {
                    if (IsIconic(p.MainWindowHandle)) ShowWindowAsync(p.MainWindowHandle, 9);
                    return AutomationElement.FromHandle(p.MainWindowHandle);
                }
            } catch { }
        }
        return null;
    }

    static AutomationElementCollection All(AutomationElement root, ControlType type, string name = null) {
        Condition c = new PropertyCondition(AutomationElement.ControlTypeProperty, type);
        if (name != null) c = new AndCondition(c, new PropertyCondition(AutomationElement.NameProperty, name));
        return root.FindAll(TreeScope.Descendants, c);
    }

    static bool Header(AutomationElement root, string title) {
        var bounds = root.Current.BoundingRectangle;
        foreach (AutomationElement label in All(root, ControlType.Text, title)) {
            var box = label.Current.BoundingRectangle;
            if (!box.IsEmpty && !label.Current.IsOffscreen && box.Top < bounds.Top + 160) return true;
        }
        return false;
    }

    static bool Invoke(AutomationElement item) {
        object pattern;
        if (item == null || !item.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) return false;
        ((InvokePattern)pattern).Invoke();
        return true;
    }

    static AutomationElement SearchBox(AutomationElement root) {
        foreach (AutomationElement item in All(root, ControlType.ComboBox)) {
            var name = item.Current.Name;
            if (name == "\u641c\u7d22\u4f1a\u8bdd" || name == "Search sessions") return item;
        }
        return null;
    }

    // The sidebar can lag a new CLI session. Use only the app's session search,
    // only if we opened it, and never edit a pre-existing query or the composer.
    static bool Search(AutomationElement root, AutomationElement button, string title) {
        if (SearchBox(root) != null || !Invoke(button)) return false;
        var query = title.Substring(title.Length - 10);
        bool entered = false;
        for (int attempt = 0; attempt < 22; attempt++) {
            Thread.Sleep(200);
            var box = SearchBox(root);
            if (box == null) { if (entered) return false; continue; }
            object pattern;
            if (!box.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) return false;
            var input = (ValuePattern)pattern;
            if (!entered) {
                if (!String.IsNullOrEmpty(input.Current.Value)) return false;
                input.SetValue(query);
                entered = true;
                continue;
            }
            if (input.Current.Value != query) return false;
            AutomationElement match = null;
            foreach (AutomationElement item in All(root, ControlType.ListItem)) {
                string text = item.Current.Name;
                if (text != title && !text.StartsWith(title + " ", StringComparison.Ordinal)) continue;
                if (match != null) return false;
                match = item;
            }
            if (match != null && Invoke(match)) return true;
        }
        return false;
    }

    public static string Select(string exe, string title, string project) {
        var timer = Stopwatch.StartNew();
        bool invoked = false, expanded = false, foundWindow = false, searched = false;
        while (timer.ElapsedMilliseconds < 13500) {
            Thread.Sleep(300);
            try {
                var root = FindWindow(exe);
                if (root == null) continue;
                foundWindow = true;
                if (Header(root, title) && Header(root, project)) return "selected";
                if (invoked) continue;
                var buttons = All(root, ControlType.Button);
                AutomationElement match = null, group = null, search = null;
                foreach (AutomationElement button in buttons) {
                    string name = button.Current.Name;
                    if (name == "\u641c\u7d22" || name == "Search") search = button;
                    if (name == title || name.StartsWith(title + " ", StringComparison.Ordinal)) {
                        if (match != null) return "ambiguous";
                        match = button;
                    }
                    if (name.StartsWith(project + " ", StringComparison.OrdinalIgnoreCase) &&
                        (name.Contains("\u6587\u4ef6\u6811") || name.Contains("File tree"))) group = button;
                }
                object pattern;
                if (Invoke(match)) { invoked = true; continue; }
                if (!expanded && group != null && group.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pattern)) {
                    var control = (ExpandCollapsePattern)pattern;
                    if (control.Current.ExpandCollapseState == ExpandCollapseState.Collapsed) {
                        control.Expand();
                        expanded = true;
                        continue;
                    }
                }
                if (!searched && search != null && timer.ElapsedMilliseconds >= 1900) {
                    searched = true;
                    invoked = Search(root, search, title);
                }
            } catch (ElementNotAvailableException) { }
            catch (InvalidOperationException) { }
        }
        return foundWindow ? "not-found" : "unavailable";
    }
}
'@
Add-Type -TypeDefinition $code -ReferencedAssemblies 'System.dll','WindowsBase','UIAutomationClient','UIAutomationTypes'
[StepCodeNavigation]::Select($target, [string]$request.title, [IO.Path]::GetFileName($request.cwd))
