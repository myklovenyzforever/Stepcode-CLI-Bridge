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
      public string theme, style;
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
    // The outer document is Codex. Embedded browser documents must not select a chat.
    static AutomationElement HostDocument(IntPtr target) {
      var root = AutomationElement.FromHandle(target);
      return root.FindFirst(TreeScope.Descendants, new AndCondition(
        new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document),
        new PropertyCondition(AutomationElement.AutomationIdProperty, "RootWebArea")));
    }
    AutomationElement document;
    IntPtr documentOwner;
    int reading, sample;
    void ObserveThread() {
      var target = owner;
      if (target == IntPtr.Zero || !IsWindow(target) || IsIconic(target)) return;
      if (sample++ % 2 != 0 || Interlocked.Exchange(ref reading, 1) != 0) return;
      ThreadPool.QueueUserWorkItem(delegate {
        try {
          if (target != documentOwner || document == null) {
            document = HostDocument(target);
            documentOwner = target;
          }
          string title = document == null ? "" : document.Current.Name;
          if (owner == target) Emit("scope " + new JavaScriptSerializer().Serialize(title));
        } catch {
          document = null;
          if (owner == target) Emit("scope null");
        } finally { Interlocked.Exchange(ref reading, 0); }
      });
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
          previous = line; view = next; MeasureLayout();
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
      ObserveThread();
      if (!view.visible || owner == IntPtr.Zero || !IsWindow(owner) || IsIconic(owner)) { Hide(); return; }
      Rect bounds;
      if (!GetClientRect(owner, out bounds)) { Hide(); return; }
      scale = GetDpiForWindow(owner) / 96f;
      int w = Math.Min(bounds.right - (int)(421 * scale), (int)Math.Ceiling(desired * scale));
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
      Hover();
      Report("visible " + owner + " " + left + " " + top + " " + width + " " + height + (front == owner ? " active" : " inactive"));
    }
    // Layout is in logical pixels. Paint and hit testing share the same three zones.
    const int SwitchEnd = 34, ModelStart = 54, DividerGap = 8;
    int desired, effortWidth, runWidth, quotaWidth, hover;
    bool Classic { get { return view.style == "agy"; } }
    static Font Face(bool strong) {
      return new Font(strong ? "Segoe UI Semibold" : "Segoe UI", strong ? 12.5f : 12f, FontStyle.Regular, GraphicsUnit.Pixel);
    }
    static int Measure(Graphics g, Font f, string s) {
      return String.IsNullOrEmpty(s) ? 0 : (int)Math.Ceiling(g.MeasureString(s, f, 2048, StringFormat.GenericTypographic).Width) + 2;
    }
    void MeasureLayout() {
      if (Classic) { desired = view.job == "" ? 326 : 418; return; }
      using (var bmp = new Bitmap(1, 1))
      using (var g = Graphics.FromImage(bmp))
      using (var regular = Face(false))
      using (var strong = Face(true)) {
        g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
        int model = Math.Min(174, Measure(g, strong, view.model));
        effortWidth = Math.Min(86, Measure(g, regular, view.effort)) + 6;
        runWidth = view.job == "" ? 0 : Math.Min(138, Measure(g, regular, view.job)) + 9;
        quotaWidth = Math.Min(80, Measure(g, regular, view.quota)) + 34;
        desired = Math.Max(154, ModelStart + model + effortWidth + runWidth + DividerGap + quotaWidth);
      }
    }
    int Zone(int x) {
      if (x < (Classic ? 40 : SwitchEnd)) return 1;
      return x >= (int)(width / scale) - (Classic ? 51 : quotaWidth) ? 3 : 2;
    }
    void Hover() {
      var cursor = Cursor.Position;
      var pt = new Position { X = cursor.X, Y = cursor.Y };
      int zone = !Classic && ScreenToClient(Handle, ref pt) && pt.X >= 0 && pt.X < width && pt.Y >= 0 && pt.Y < height
        ? Zone((int)(pt.X / scale)) : 0;
      if (hover != zone) { hover = zone; InvalidateRect(Handle, IntPtr.Zero, false); }
    }
    static void Text(Graphics g, string value, Font face, Color color, int x, int w, float offsetY = 0) {
      if (w < 1) return;
      using (var brush = new SolidBrush(color))
      using (var fmt = new StringFormat(StringFormat.GenericTypographic)) {
        fmt.FormatFlags = StringFormatFlags.NoWrap;
        fmt.LineAlignment = StringAlignment.Center;
        fmt.Trimming = StringTrimming.EllipsisCharacter;
        g.DrawString(value, face, brush, new RectangleF(x, offsetY, w, 25), fmt);
      }
    }
    void DrawEffort(Graphics g, Font font, Color color, int x, int w) {
      if (!view.effort.EndsWith("max", StringComparison.Ordinal)) {
        Text(g, view.effort, font, color, x, w);
        return;
      }
      // Center the lowercase glyphs without lifting the optional 按需≤ prefix.
      string prefix = view.effort.Substring(0, view.effort.Length - 3);
      int start = Measure(g, font, prefix);
      if (start > 0) Text(g, prefix, font, color, x, start);
      Text(g, "max", font, color, x + start, w - start, -2.3f);
    }
    void PaintCodex(Graphics g, int w) {
      Color ink = ColorTranslator.FromHtml(view.dark ? "#f3f3f3" : "#212121");
      Color muted = ColorTranslator.FromHtml(view.dark ? "#b4b4b4" : "#666666");
      Color line = ColorTranslator.FromHtml(view.dark ? "#494949" : "#dedede");
      Color active = ColorTranslator.FromHtml(view.dark ? "#49cf9c" : "#07835e");
      g.Clear(ColorTranslator.FromHtml(view.dark ? (hover > 0 ? "#383838" : "#2f2f2f") : (hover > 0 ? "#ededed" : "#f5f5f5")));
      using (var track = new Pen(view.enabled ? active : Color.FromArgb(118, muted), 13))
      using (var border = new Pen(line, .8f))
      using (var soft = new Pen(muted, 1.3f))
      using (var path = new GraphicsPath())
      using (var regular = Face(false))
      using (var strong = Face(true)) {
        path.AddArc(.6f,.6f,23.4f,23.4f,90,180);
        path.AddArc(w-24f,.6f,23.4f,23.4f,-90,180);
        path.CloseFigure();
        g.DrawPath(border, path);
        track.StartCap = track.EndCap = LineCap.Round;
        g.DrawLine(track, 14, 12.4f, 23, 12.4f);
        g.FillEllipse(Brushes.White, view.enabled ? 18 : 9, 7.4f, 10, 10);
        g.FillEllipse(view.dark ? Brushes.White : Brushes.Black, 35, 5, 15, 15);
        foreach (var p in new[] { new Point(41,8), new Point(45,8), new Point(41,11), new Point(41,14), new Point(38,14) })
          g.FillRectangle(view.dark ? Brushes.Black : Brushes.White, p.X,p.Y,2.5f,2.5f);
        int divider = w - quotaWidth, end = divider - DividerGap;
        int run = end - ModelStart - runWidth - effortWidth >= 38 ? runWidth : 0;
        int effort = end - ModelStart - run - effortWidth >= 32 ? effortWidth : 0;
        int labelEnd = end - effort - run;
        Text(g, view.model, strong, ink, ModelStart, labelEnd - ModelStart);
        if (effort > 0) DrawEffort(g, regular, muted, labelEnd + 5, effort - 4);
        if (run > 0) Text(g, view.job, regular, active, end - run + 7, run - 6);
        soft.StartCap = soft.EndCap = LineCap.Round;
        g.DrawLine(border, divider, 6, divider, 19);
        int pct = 0, qx = divider + 9;
        bool known = view.quota.EndsWith("%") && Int32.TryParse(view.quota.TrimEnd('%'), out pct);
        Color meter = muted;
        if (known && pct <= 10) meter = ColorTranslator.FromHtml(view.dark ? "#ff9389" : "#bf382f");
        using (var ring = new Pen(meter, 1.65f)) {
          var box = new RectangleF(qx, 7.4f, 10, 10);
          if (hover == 3 || view.busy || !known) {
            g.DrawArc(soft, box, -26, 296);
            g.DrawLines(soft, new[] { new Point(qx+7,11), new Point(qx+10,11), new Point(qx+10,8) });
          } else {
            border.Width = 1.65f;
            g.DrawEllipse(border, box);
            if (pct > 0) g.DrawArc(ring, box, -90, 3.6f * Math.Min(100, pct));
          }
        }
        Text(g, view.busy ? "…" : view.quota, regular, meter == muted ? ink : meter, qx+15, quotaWidth-30);
      }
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
        if (Classic) PaintClassic(g, w); else PaintCodex(g, w);
        using (var target = Graphics.FromHwnd(Handle)) target.DrawImageUnscaled(bitmap,0,0);
      }
    }
    void PaintClassic(Graphics g, int w) {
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
    }
    protected override void WndProc(ref Message m) {
      if (m.Msg == 0x0021) { m.Result = new IntPtr(3); return; }
      if (m.Msg == 0x0020) { Cursor.Current = Cursors.Hand; m.Result = new IntPtr(1); return; }
      if (m.Msg == 0x0202) {
        int px = (int)((m.LParam.ToInt64() & 65535) / scale);
        int zone = Zone(px);
        if (zone == 1) Emit("access " + view.cid);
        else if (zone == 3) Emit("quota " + view.cid);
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
