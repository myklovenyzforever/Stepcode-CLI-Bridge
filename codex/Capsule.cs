using System;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Automation;
using System.Windows.Forms;
using System.Web.Script.Serialization;

namespace StepCode {
  // An actual WS_CHILD, clipped and moved by Codex. Never creates a top-level or tray window.
  public sealed class Capsule : NativeWindow {
    [StructLayout(LayoutKind.Sequential)]
    struct Rect { public int left, top, right, bottom; }
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out int pid);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll")] static extern int GetDpiForWindow(IntPtr hwnd);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr mode);
    [DllImport("user32.dll")] static extern bool SetLayeredWindowAttributes(IntPtr hwnd, int color, byte alpha, int flags);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int w, int h, int flags);
    [DllImport("user32.dll")] static extern bool InvalidateRect(IntPtr hwnd, IntPtr area, bool erase);
    [DllImport("gdi32.dll")] static extern IntPtr CreateRoundRectRgn(int x, int y, int r, int b, int w, int h);
    [DllImport("user32.dll")] static extern int SetWindowRgn(IntPtr hwnd, IntPtr region, bool redraw);
    [StructLayout(LayoutKind.Sequential)] struct Position { public int X,Y; }
    [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr hwnd, ref Position p);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr hwnd, int msg, IntPtr w, IntPtr l);

    public class View {
      public string model = "StepCode", effort = "", quota = "--", job = "", url, cid;
      public bool enabled, visible, dark, busy, fresh;
      public string theme;
    }
    static readonly ConcurrentQueue<string> Input = new ConcurrentQueue<string>();
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    static volatile bool done;
    static int opening;
    IntPtr owner, lastFront;
    int quiet;
    View view = new View();
    float scale = 1;
    int width, height, left, top;
    string previous = "", report = "";
    static void Emit(string action) { Console.WriteLine(action); }
    static bool IsHost(IntPtr h) {
      if (h == IntPtr.Zero || !IsWindow(h)) return false;
      try {
        int pid;
        GetWindowThreadProcessId(h, out pid);
        using (Process p = Process.GetProcessById(pid)) {
          if (p.ProcessName != "ChatGPT" && p.ProcessName != "Codex") return false;
          string path = p.MainModule.FileName;
          return path.IndexOf(@"\WindowsApps\OpenAI.Codex_", StringComparison.OrdinalIgnoreCase) >= 0
            && p.MainWindowHandle == h;
        }
      } catch { return false; }
    }
    void Report(string value) { if (value != report) { report = value; Emit(value); } }
    void Hide() {
      if (Handle != IntPtr.Zero) DestroyHandle();
      Report("hidden");
    }
    void Tick() {
      if (done) { Hide(); Application.ExitThread(); return; }
      string line;
      while (Input.TryDequeue(out line)) {
        var next = Json.Deserialize<View>(line);
        if (next.url != null) { Open(next.url, next.fresh); continue; }
        if (previous != line) {
          if (next.theme == "auto") {
            var light = Microsoft.Win32.Registry.GetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", "AppsUseLightTheme", 1);
            next.dark = Object.Equals(light, 0);
          }
          previous = line; view = next;
          if (Handle != IntPtr.Zero) InvalidateRect(Handle, IntPtr.Zero, false);
        }
      }
      IntPtr front = GetForegroundWindow();
      if (front != lastFront) {
        lastFront = front;
        if (front != owner && IsHost(front)) { Hide(); owner = front; }
      }
      if (owner == IntPtr.Zero || !IsWindow(owner)) {
        if (quiet++ % 15 == 0) {
          foreach (var candidate in Process.GetProcessesByName("ChatGPT")) using (candidate) {
            var window = candidate.MainWindowHandle;
            if (IsHost(window)) { owner = window; break; }
          }
        }
      }
      if (!view.visible || owner == IntPtr.Zero || !IsWindow(owner) || IsIconic(owner)) { Hide(); return; }
      Rect bounds;
      if (!GetClientRect(owner, out bounds)) { Hide(); return; }
      scale = GetDpiForWindow(owner) / 96f;
      int w = Math.Min(bounds.right - (int)(421 * scale), (int)((view.job == "" ? 326 : 418) * scale));
      int h = (int)(25 * scale), x = bounds.right - (int)(151 * scale) - w, y = (int)(5.5 * scale);
      if (w < 150 * scale) { Hide(); return; }
      bool changed = w != width || h != height || x != left || y != top;
      width = w; height = h; left = x; top = y;
      if (Handle == IntPtr.Zero) {
        CreateHandle(new CreateParams { Parent = owner, Caption = "StepCode", X = x, Y = y, Width = w, Height = h,
          Style = 0x40000000 | 0x04000000, ExStyle = 0x08080000 });
        SetLayeredWindowAttributes(Handle, 0, 255, 2);
        changed = true;
      }
      if (changed) {
        SetWindowRgn(Handle, CreateRoundRectRgn(0,0,w+1,h+1,h,h), true);
        SetWindowPos(Handle, IntPtr.Zero, x, y, w, h, 0x0010 | 0x0040);
        InvalidateRect(Handle, IntPtr.Zero, false);
      }
      Report("visible " + owner + " " + left + " " + top + " " + width + " " + height + (front == owner ? " active" : " inactive"));
    }
    static void Label(Graphics g, string text, Color color, int x, int w, bool bold) {
      if (w <= 0) return;
      using (var f = new Font("Microsoft YaHei UI", 11.5f, bold ? FontStyle.Bold : FontStyle.Regular, GraphicsUnit.Pixel))
      using (var b = new SolidBrush(color))
      using (var fmt = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center,
        FormatFlags = StringFormatFlags.NoWrap, Trimming = StringTrimming.EllipsisCharacter })
        g.DrawString(text, f, b, new RectangleF(x,0,w,24), fmt);
    }
    void Paint() {
      if (Handle == IntPtr.Zero || width < 1) return;
      using (var bitmap = new Bitmap(width, height))
      using (var g = Graphics.FromImage(bitmap)) {
        g.ScaleTransform(scale, scale);
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
        int w = (int)(width / scale);
        Color bg = ColorTranslator.FromHtml(view.dark ? "#23242c" : "#fafafd");
        Color ink = ColorTranslator.FromHtml(view.dark ? "#ebebee" : "#252732");
        Color line = ColorTranslator.FromHtml(view.dark ? "#565966" : "#bbbfce");
        Color green = ColorTranslator.FromHtml(view.dark ? "#65dfbd" : "#007858");
        g.Clear(bg);
        using (var border = new Pen(view.job != "" ? green : line, 1)) {
          g.DrawArc(border, .6f,.6f,23.4f,23.4f,90,180);
          g.DrawArc(border, w-24.3f,.6f,23.4f,23.4f,-90,180);
          g.DrawLine(border,12,.6f,w-12,.6f);
          g.DrawLine(border,12,24,w-12,24);
          g.DrawLine(border,40,1,40,24);
          g.DrawLine(border,w-51,1,w-51,24);
        }
        using (var dot = new SolidBrush(view.enabled ? green : line)) g.FillEllipse(dot,9,9,7,7);
        Label(g,view.enabled ? "开" : "关",view.enabled ? green : ink,17,19,false);
        g.FillEllipse(Brushes.Black,48,5,15,15);
        foreach (var p in new[] { new Point(54,8), new Point(58,8), new Point(54,11), new Point(54,14), new Point(51,14) })
          g.FillRectangle(Brushes.White,p.X,p.Y,2.5f,2.5f);
        int run = view.job != "" && w >= 310 ? 94 : 0;
        int effort = w >= 242 ? (view.effort.Length > 5 ? 76 : 49) : 0;
        int end = w - 51 - run - effort;
        Label(g,view.model,ink,66,end-67,false);
        if (effort > 0) {
          using (var chip = new SolidBrush(Color.FromArgb(28, ink))) g.FillRectangle(chip,end+2,4,effort-7,17);
          Label(g,view.effort,ink,end+2,effort-7,false);
        }
        if (run > 0) Label(g,view.job,green,w-145,94,false);
        Label(g,view.busy ? "…" : view.quota,ink,w-51,35,false);
        Label(g,"↻",ink,w-18,15,true);
        using (var target = Graphics.FromHwnd(Handle)) target.DrawImageUnscaled(bitmap,0,0);
      }
    }
    protected override void WndProc(ref Message m) {
      if (m.Msg == 0x0021) { m.Result = new IntPtr(3); return; }
      if (m.Msg == 0x0020) { Cursor.Current = Cursors.Hand; m.Result = new IntPtr(1); return; }
      if (m.Msg == 0x0202) {
        int px = (int)((m.LParam.ToInt64() & 65535) / scale);
        if (px < 40) Emit("access " + view.cid);
        else if (px >= width / scale - 51) Emit("quota " + view.cid);
        else Emit("panel");
        return;
      }
      base.WndProc(ref m);
      if (m.Msg == 0x000F) Paint();
    }
    public static void Run() {
      SetThreadDpiAwarenessContext(new IntPtr(-4));
      var capsule = new Capsule();
      var input = new Thread(delegate() {
        try { string line; while ((line = Console.ReadLine()) != null) Input.Enqueue(line); }
        finally { done = true; }
      }) { IsBackground = true };
      input.Start();
      using (var timer = new System.Windows.Forms.Timer { Interval = 180 }) {
        timer.Tick += delegate { capsule.Tick(); };
        timer.Start();
        Application.Run();
      }
    }
    static AutomationElement Find(AutomationElement root, ControlType type, params string[] names) {
      var choices = Array.ConvertAll(names, n => (Condition)new PropertyCondition(AutomationElement.NameProperty, n));
      return root.FindFirst(TreeScope.Descendants, new AndCondition(
        new PropertyCondition(AutomationElement.ControlTypeProperty, type),
        choices.Length == 1 ? choices[0] : new OrCondition(choices)));
    }
    static bool Invoke(AutomationElement root, AutomationElement e) {
      object action;
      if (e == null || e.Current.IsOffscreen) return false;
      // Only invoke Codex toolbar controls, never controls within the page below.
      var box = e.Current.BoundingRectangle;
      var frame = root.Current.BoundingRectangle;
      if (box.IsEmpty || box.Top < frame.Top || box.Bottom > frame.Top + 110 * GetDpiForWindow(GetForegroundWindow()) / 96.0) return false;
      if (e.TryGetCurrentPattern(SelectionItemPattern.Pattern, out action)) ((SelectionItemPattern)action).Select();
      else if (e.TryGetCurrentPattern(InvokePattern.Pattern, out action)) ((InvokePattern)action).Invoke();
      else if (e.TryGetCurrentPattern(TogglePattern.Pattern, out action)) ((TogglePattern)action).Toggle();
      else return false;
      return true;
    }
    static AutomationElement WaitFor(Func<AutomationElement> read) {
      for (int i = 0; i < 14; i++) {
        try {
          var found = read();
          if (found != null && !found.Current.IsOffscreen) return found;
        } catch (ElementNotAvailableException) { /* tab layout changed */ }
        Thread.Sleep(80);
      }
      return null;
    }
    static AutomationElement GetSearch(AutomationElement root) {
      var entry = Find(root, ControlType.ComboBox, "搜索文件或输入 URL", "Search files or enter URL", "Search files or enter a URL");
      if (entry == null || entry.Current.IsOffscreen) return null;
      // Never type into the conversation composer or a field inside a web page.
      for (var p = entry; p != null; p = TreeWalker.RawViewWalker.GetParent(p)) {
        if (p.Current.ControlType == ControlType.Document) break;
        if (p.Current.AutomationId.StartsWith("app-shell-tab-panel-")) return entry;
      }
      return null;
    }
    void Open(string url, bool fresh) {
      var target = owner;
      if (Interlocked.Exchange(ref opening, 1) != 0) return;
      ThreadPool.QueueUserWorkItem(delegate {
        try {
          if (target == IntPtr.Zero || GetForegroundWindow() != target || !IsHost(target)) { Emit("error focus"); return; }
          var root = AutomationElement.FromHandle(target);
          var toggle = Find(root, ControlType.Button, "显示标签页", "Show tabs", "Show Tabs");
          if (toggle != null) {
            if (!Invoke(root, toggle)) { Emit("error toggle"); return; }
            Thread.Sleep(230);
          }
          var existing = Find(root, ControlType.TabItem, "StepCode · 控制面板");
          if (!fresh && existing != null && existing.Current.AutomationId.StartsWith("app-shell-tab-") && Invoke(root, existing)) {
            Emit("selected"); return;
          }
          var entry = GetSearch(root);
          if (entry == null) {
            var blank = Find(root, ControlType.TabItem, "新标签页", "New tab", "New Tab");
            if (blank != null && blank.Current.AutomationId.StartsWith("app-shell-tab-")) Invoke(root, blank);
            else {
              var plus = Find(root, ControlType.Button,"新建标签页","新标签页","打开新标签页","New tab","New Tab","Open new tab");
              if (!Invoke(root, plus)) { Emit("error new-tab"); return; }
            }
            entry = WaitFor(() => GetSearch(root));
          }
          if (entry == null) { Emit("error address"); return; }
          var value = (ValuePattern)entry.GetCurrentPattern(ValuePattern.Pattern);
          if (!String.IsNullOrEmpty(value.Current.Value) || GetForegroundWindow() != target) { Emit("error occupied"); return; }
          entry.SetFocus();
          Thread.Sleep(75);
          if (!entry.Current.HasKeyboardFocus || GetForegroundWindow() != target) { Emit("error address-focus"); return; }
          value.SetValue(url);
          Thread.Sleep(120);
          // Chromium moves accessibility focus to the suggestion after a controlled input change.
          // Resolve the suggestion again after re-render and click only this exact one-time URL.
          var address = WaitFor(() => Find(root, ControlType.ListItem, url));
          if (address == null) { Emit("error suggestion"); return; }
          for (int attempt = 0; attempt < 3; attempt++) {
            try {
              var item = Find(root, ControlType.ListItem, url);
              if (item == null) { Thread.Sleep(60); continue; }
              var list = TreeWalker.ControlViewWalker.GetParent(item);
              if (list == null || !list.Current.AutomationId.StartsWith("address-suggestions-workspace-new-tab:") ||
                  GetForegroundWindow() != target) { Emit("error suggestion-owner"); return; }
              var r = item.Current.BoundingRectangle;
              var point = new Position { X = (int)(r.Left + r.Width/2), Y = (int)(r.Top + r.Height/2) };
              if (!ScreenToClient(target, ref point) || GetForegroundWindow() != target || item.Current.Name != url) return;
              var loc = new IntPtr((point.Y << 16) | (point.X & 65535));
              PostMessage(target, 0x0201, new IntPtr(1), loc);
              PostMessage(target, 0x0202, IntPtr.Zero, loc);
              Emit("submitted"); return;
            } catch (ElementNotAvailableException) { Thread.Sleep(60); }
          }
          Emit("error suggestion-refresh");
        } catch (Exception ex) { Emit("error " + ex.GetType().Name); }
        finally { Interlocked.Exchange(ref opening, 0); }
      });
    }
  }
}
