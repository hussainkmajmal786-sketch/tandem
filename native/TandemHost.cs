// Reads the screen and performs input on Windows. Speaks JSON lines on stdin/stdout.
// C# 5 only: it is compiled with the compiler that ships inside Windows.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using Dict = System.Collections.Generic.Dictionary<string, object>;

static class Native
{
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx, dy; public uint data, flags, time; public IntPtr extra; }
    [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort vk, scan; public uint flags, time; public IntPtr extra; }
    [StructLayout(LayoutKind.Explicit)] public struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
    [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public UNION u; }
    public delegate bool EnumProc(IntPtr h, IntPtr p);

    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);
    [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint code, uint type);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc f, IntPtr p);
    [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr h, EnumProc f, IntPtr p);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flag);
    [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint n, INPUT[] i, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern short VkKeyScan(char c);
    [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int size);
    [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int a, out RECT v, int size);
    [DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct PROCESSENTRY32
    {
        public uint size, usage, pid; public IntPtr heap; public uint module, threads, parent; public int priority; public uint flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string exe;
    }
    [DllImport("kernel32.dll")] public static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern bool Process32FirstW(IntPtr s, ref PROCESSENTRY32 e);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern bool Process32NextW(IntPtr s, ref PROCESSENTRY32 e);
    [DllImport("kernel32.dll")] public static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);
    [DllImport("advapi32.dll", SetLastError = true)] public static extern bool OpenProcessToken(IntPtr p, uint access, out IntPtr t);
    [DllImport("advapi32.dll")] public static extern bool GetTokenInformation(IntPtr t, int cls, out int v, int len, out int ret);
}

/// <summary>A problem to report in plain words.</summary>
class Problem : Exception { public Problem(string m) : base(m) { } }

class Host
{
    const int MaxElements = 350;
    const int MaxPictureSide = 1400;
    const int MaxText = 20000;
    const int Tiles = 32;

    readonly HashSet<uint> excluded = new HashSet<uint>();
    readonly Dictionary<string, string> idByRuntime = new Dictionary<string, string>();
    /// <summary>The taskbar and desktop belong to the same program as File Explorer but are not part of its window.</summary>
    static readonly HashSet<string> ShellClasses = new HashSet<string> { "Shell_TrayWnd", "Shell_SecondaryTrayWnd", "Progman", "WorkerW" };
    readonly HashSet<IntPtr> woken = new HashSet<IntPtr>();
    readonly Dictionary<IntPtr, string> idByWindow = new Dictionary<IntPtr, string>();
    Dictionary<string, AutomationElement> elements = new Dictionary<string, AutomationElement>();
    IntPtr front = IntPtr.Zero;
    /// <summary>The part of the screen the last picture shows, and where its window was then.</summary>
    Rectangle pictureArea = Rectangle.Empty, pictureWindow = Rectangle.Empty;
    double pictureScale = 1;
    List<KeyValuePair<string, string>> apps;

    public object Run(string cmd, Dict a)
    {
        switch (cmd)
        {
            case "init":
                foreach (object p in (System.Collections.IEnumerable)a["exclude"]) excluded.Add(Convert.ToUInt32(p));
                return true;
            case "observe": return Observe();
            case "glance": return Glance(Str(a, "id"));
            case "picture": return TakePicture(a);
            case "drag": Drag(a); return true;
            case "move": Move(a); return true;
            case "read": return ReadAll(Str(a, "id"));
            case "elementAt": return ElementAt(ToScreen(a));
            case "click": Click(a); return true;
            case "focus": Focus(Str(a, "id")); return true;
            case "clear": Clear(); return true;
            case "type": Ready(); TypeText(Str(a, "text")); return true;
            case "press": Ready(); PressMany(a); return true;
            case "scroll": Scroll(a); return true;
            case "openApp": return OpenApp(Str(a, "name"));
            case "openUrl": OpenUrl(Str(a, "url")); return true;
            case "focusWindow": Activate(WindowById(Str(a, "id"))); return true;
            default: throw new Problem("Unknown command " + cmd);
        }
    }

    static string Str(Dict a, string k) { object v; return a.TryGetValue(k, out v) && v != null ? v.ToString() : null; }
    static int Int(Dict a, string k, int d) { object v; return a.TryGetValue(k, out v) && v != null ? (int)Convert.ToDouble(v) : d; }
    static bool Flag(Dict a, string k) { object v; return a.TryGetValue(k, out v) && v is bool && (bool)v; }

    // ---- Windows ----

    static uint PidOf(IntPtr h) { uint pid; Native.GetWindowThreadProcessId(h, out pid); return pid; }
    static string Title(IntPtr h) { var s = new StringBuilder(512); Native.GetWindowText(h, s, 512); return s.ToString(); }
    static string Class(IntPtr h) { var s = new StringBuilder(256); Native.GetClassName(h, s, 256); return s.ToString(); }

    static bool Shown(IntPtr h)
    {
        if (!Native.IsWindowVisible(h)) return false;
        int cloaked;
        if (Native.DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0) return false;
        Native.RECT r;
        return Native.GetWindowRect(h, out r) && (Native.IsIconic(h) || (r.R - r.L > 1 && r.B - r.T > 1));
    }

    static string AppName(IntPtr h)
    {
        uint pid = PidOf(h);
        string name = ProcessName(pid);
        if (!string.Equals(name, "ApplicationFrameHost", StringComparison.OrdinalIgnoreCase)) return name;
        // Store apps sit inside a shared frame; the real app is the child window.
        string real = name;
        Native.EnumChildWindows(h, delegate(IntPtr c, IntPtr p)
        {
            uint cp = PidOf(c);
            if (cp == pid) return true;
            real = ProcessName(cp);
            return false;
        }, IntPtr.Zero);
        return real;
    }
    static string ProcessName(uint pid) { try { using (var p = Process.GetProcessById((int)pid)) return p.ProcessName; } catch { return "unknown"; } }

    static readonly Dictionary<uint, uint> hostOf = new Dictionary<uint, uint>();
    /// <summary>
    /// The program a window belongs to in the user's eyes. Apps such as WhatsApp show their content
    /// through a web view, which Windows treats as a separate program with a window of its own.
    /// </summary>
    static uint OwnerPid(IntPtr h)
    {
        uint pid = PidOf(h), host;
        if (!Class(h).StartsWith("Chrome_WidgetWin")) return pid;
        if (hostOf.TryGetValue(pid, out host)) return host;
        host = pid;
        if (string.Equals(ProcessName(pid), "msedgewebview2", StringComparison.OrdinalIgnoreCase))
        {
            IntPtr snap = Native.CreateToolhelp32Snapshot(2, 0);
            var e = new Native.PROCESSENTRY32();
            e.size = (uint)Marshal.SizeOf(typeof(Native.PROCESSENTRY32));
            for (bool ok = Native.Process32FirstW(snap, ref e); ok; ok = Native.Process32NextW(snap, ref e)) if (e.pid == pid) { host = e.parent; break; }
            Native.CloseHandle(snap);
        }
        hostOf[pid] = host;
        return host;
    }
    static bool IsWebView(IntPtr h) { return OwnerPid(h) != PidOf(h); }

    /// <summary>Visible windows that are not ours, front to back.</summary>
    List<IntPtr> TopWindows()
    {
        var list = new List<IntPtr>();
        Native.EnumWindows(delegate(IntPtr h, IntPtr p) { if (Shown(h) && !excluded.Contains(PidOf(h))) list.Add(h); return true; }, IntPtr.Zero);
        return list;
    }

    IntPtr FindFront(List<IntPtr> top)
    {
        IntPtr f = Native.GetForegroundWindow();
        if (f != IntPtr.Zero && IsWebView(f)) f = top.FirstOrDefault(h => PidOf(h) == OwnerPid(f) && Title(h).Length > 0);
        if (f != IntPtr.Zero && !excluded.Contains(PidOf(f)) && Shown(f) && !Native.IsIconic(f)) return f;
        return top.FirstOrDefault(h => !Native.IsIconic(h) && Title(h).Length > 0 && !IsWebView(h));
    }

    string WindowId(IntPtr h)
    {
        string id;
        if (!idByWindow.TryGetValue(h, out id)) idByWindow[h] = id = "w" + (idByWindow.Count + 1);
        return id;
    }
    IntPtr WindowById(string id)
    {
        foreach (var kv in idByWindow) if (kv.Value == id && Native.IsWindow(kv.Key)) return kv.Key;
        throw new Problem("That window is closed.");
    }
    Dict WindowInfo(IntPtr h) { return new Dict { { "id", WindowId(h) }, { "title", Title(h) }, { "app", AppName(h) } }; }

    static bool RunsAboveUs(IntPtr h)
    {
        IntPtr p = Native.OpenProcess(0x1000, false, PidOf(h));
        if (p == IntPtr.Zero) return false;
        try { return Elevated(p) && !Elevated(Native.GetCurrentProcess()); } finally { Native.CloseHandle(p); }
    }
    static bool Elevated(IntPtr process)
    {
        IntPtr t;
        if (!Native.OpenProcessToken(process, 8, out t)) return Marshal.GetLastWin32Error() == 5;
        try { int v, n; return Native.GetTokenInformation(t, 20, out v, 4, out n) && v != 0; } finally { Native.CloseHandle(t); }
    }

    void Activate(IntPtr h)
    {
        if (Native.IsIconic(h)) Native.ShowWindow(h, 9);
        for (int i = 0; i < 6; i++)
        {
            if (Native.GetForegroundWindow() == h) { front = h; return; }
            // Windows only lets a program change the front window right after input, so tap an unused key.
            Send(Key(0xFF, false), Key(0xFF, true));
            Native.SetForegroundWindow(h);
            Thread.Sleep(80);
        }
        if (Native.GetForegroundWindow() != h) throw new Problem("Windows would not bring that window to the front.");
        front = h;
    }

    /// <summary>Makes sure input goes to the window the agent last saw, and never to our own bar.</summary>
    void Ready()
    {
        if (front == IntPtr.Zero || !Native.IsWindow(front)) throw new Problem("The window is no longer open.");
        if (RunsAboveUs(front)) throw new Problem("This app runs as administrator, so Windows blocks input to it. The user must do this part.");
        IntPtr now = Native.GetForegroundWindow();
        if (now == front || (now != IntPtr.Zero && IsWebView(now) && OwnerPid(now) == PidOf(front))) return;
        if (now != IntPtr.Zero && !excluded.Contains(PidOf(now)) && OwnerPid(now) != PidOf(front) && Title(now).Length > 0)
            throw new Problem("Another window came to the front, so nothing was done.");
        // Going back to the main window would put the keys behind a dialog that has just opened.
        if (now != IntPtr.Zero && PidOf(now) == PidOf(front) && Title(now).Length > 0 && Shown(now))
            throw new Problem("This app opened another window, so nothing was done.");
        Activate(front);
    }

    // ---- Reading the screen ----

    static readonly HashSet<ControlType> Interactive = new HashSet<ControlType> {
        ControlType.Button, ControlType.CheckBox, ControlType.ComboBox, ControlType.DataItem, ControlType.Document, ControlType.Edit,
        ControlType.Hyperlink, ControlType.ListItem, ControlType.MenuItem, ControlType.RadioButton, ControlType.Slider, ControlType.Spinner,
        ControlType.SplitButton, ControlType.TabItem, ControlType.TreeItem, ControlType.HeaderItem };
    static readonly HashSet<ControlType> Readable = new HashSet<ControlType> {
        ControlType.Text, ControlType.Image, ControlType.StatusBar, ControlType.ProgressBar, ControlType.Header, ControlType.ToolTip };

    static CacheRequest Cache()
    {
        var c = new CacheRequest();
        foreach (var p in new[] {
            AutomationElement.NameProperty, AutomationElement.ControlTypeProperty, AutomationElement.BoundingRectangleProperty,
            AutomationElement.IsEnabledProperty, AutomationElement.HasKeyboardFocusProperty, AutomationElement.IsPasswordProperty,
            AutomationElement.HelpTextProperty, AutomationElement.IsTextPatternAvailableProperty, AutomationElement.RuntimeIdProperty, AutomationElement.ProcessIdProperty,
            ValuePattern.ValueProperty, TogglePattern.ToggleStateProperty, SelectionItemPattern.IsSelectedProperty, ExpandCollapsePattern.ExpandCollapseStateProperty })
            c.Add(p);
        c.AutomationElementMode = AutomationElementMode.Full;
        c.TreeScope = TreeScope.Element;
        return c;
    }

    object Observe()
    {
        var top = TopWindows();
        front = FindFront(top);
        var found = new Dictionary<string, AutomationElement>();
        var list = new List<Dict>();
        bool truncated = false;
        if (front != IntPtr.Zero)
        {
            // Menus and drop-downs are separate windows of the same program, above the main one.
            uint pid = PidOf(front);
            var roots = top.TakeWhile(h => h != front).Where(h => PidOf(h) == pid && !Native.IsIconic(h) && !ShellClasses.Contains(Class(h))).ToList();
            roots.Add(front);
            var views = top.Where(h => IsWebView(h) && OwnerPid(h) == pid && !Native.IsIconic(h)).ToList();
            roots.AddRange(views);
            // Browsers and apps built on them list their controls only some time after the first request.
            string kind = Class(front);
            int tries = (kind.StartsWith("Chrome_WidgetWin") || kind == "ApplicationFrameWindow" || views.Count > 0) && woken.Add(front) ? 12 : 1;
            while (true)
            {
                foreach (var root in roots) truncated |= Scan(root, list, found);
                if (--tries <= 0 || list.Count > 5) break;
                list.Clear(); found.Clear(); truncated = false;
                Thread.Sleep(300);
            }
        }
        elements = found;
        return new Dict {
            { "window", front == IntPtr.Zero ? null : WindowInfo(front) },
            { "windows", top.Where(h => Title(h).Length > 0 && Class(h) != "Progman" && !IsWebView(h)).Take(20).Select(WindowInfo).ToList() },
            { "elements", list }, { "truncated", truncated } };
    }

    bool Scan(IntPtr root, List<Dict> list, Dictionary<string, AutomationElement> found)
    {
        AutomationElementCollection all = null;
        // Some apps answer very slowly. Give up on the list rather than freeze.
        var t = new Thread(delegate()
        {
            try
            {
                using (Cache().Activate())
                    all = AutomationElement.FromHandle(root).FindAll(TreeScope.Descendants,
                        new AndCondition(Automation.ControlViewCondition, new PropertyCondition(AutomationElement.IsOffscreenProperty, false)));
            }
            catch (Exception) { }
        });
        t.IsBackground = true;
        t.Start();
        if (!t.Join(5000) || all == null) return true;

        string previous = null;
        bool sheet = string.Equals(ProcessName(PidOf(root)), "EXCEL", StringComparison.OrdinalIgnoreCase);
        var bar = System.Windows.Rect.Empty;
        foreach (AutomationElement e in all)
        {
            Dict d;
            try
            {
                // The arrows and tracks of a scroll bar come right after it. Scrolling has its own tool.
                if (e.Cached.ControlType == ControlType.ScrollBar) bar = e.Cached.BoundingRectangle;
                else if (e.Cached.ControlType == ControlType.Button && !bar.IsEmpty && bar.Contains(e.Cached.BoundingRectangle)) continue;
                d = Describe(e);
            }
            catch (Exception) { continue; }
            if (d == null) continue;
            // A sheet shows hundreds of empty cells, which would crowd out everything else.
            if (sheet && (string)d["role"] == "dataitem" && !d.ContainsKey("value") && !d.ContainsKey("focused") && !d.ContainsKey("state")) continue;
            string name = (string)d["name"];
            if ((string)d["role"] == "text" && name == previous) continue;
            if (list.Count >= MaxElements) return true;
            previous = name;
            list.Add(d);
            found[(string)d["id"]] = e;
        }
        return false;
    }

    /// <summary>Null for layout containers and other things nobody would point at.</summary>
    Dict Describe(AutomationElement e)
    {
        var c = e.Cached;
        bool interactive = Interactive.Contains(c.ControlType);
        string name = string.IsNullOrWhiteSpace(c.Name) ? (c.HelpText ?? "") : c.Name;
        if (!interactive && !(Readable.Contains(c.ControlType) && name.Trim().Length > 0)) return null;
        var r = c.BoundingRectangle;
        if (r.IsEmpty || r.Width < 1 || r.Height < 1) return null;

        var d = new Dict {
            { "id", ElementId(e) }, { "role", c.ControlType.ProgrammaticName.Replace("ControlType.", "").ToLowerInvariant() }, { "name", Cut(name, 300) },
            { "enabled", c.IsEnabled }, { "rect", new Dict { { "x", (int)r.X }, { "y", (int)r.Y }, { "w", (int)r.Width }, { "h", (int)r.Height } } } };
        if (c.HasKeyboardFocus) d["focused"] = true;
        if (c.IsPassword) { d["password"] = true; return d; }

        string value = e.GetCachedPropertyValue(ValuePattern.ValueProperty, true) as string;
        if (string.IsNullOrEmpty(value) && (c.ControlType == ControlType.Document || c.ControlType == ControlType.Edit) && true.Equals(e.GetCachedPropertyValue(AutomationElement.IsTextPatternAvailableProperty)))
        {
            object p;
            if (e.TryGetCurrentPattern(TextPattern.Pattern, out p)) value = ((TextPattern)p).DocumentRange.GetText(2000);
        }
        if (!string.IsNullOrEmpty(value) && value != name) d["value"] = Cut(value, 2000);

        var states = new List<string>();
        object s = e.GetCachedPropertyValue(TogglePattern.ToggleStateProperty, true);
        if (s is ToggleState) states.Add((ToggleState)s == ToggleState.On ? "on" : (ToggleState)s == ToggleState.Off ? "off" : "partly on");
        s = e.GetCachedPropertyValue(SelectionItemPattern.IsSelectedProperty, true);
        if (s is bool && (bool)s) states.Add("selected");
        s = e.GetCachedPropertyValue(ExpandCollapsePattern.ExpandCollapseStateProperty, true);
        if (s is ExpandCollapseState && (ExpandCollapseState)s != ExpandCollapseState.LeafNode) states.Add(s.ToString().ToLowerInvariant());
        if (states.Count > 0) d["state"] = string.Join(", ", states);
        return d;
    }
    static string Cut(string s, int n) { return s.Length > n ? s.Substring(0, n) : s; }

    string ElementId(AutomationElement e)
    {
        var rid = e.GetCachedPropertyValue(AutomationElement.RuntimeIdProperty) as int[] ?? e.GetRuntimeId();
        string key = string.Join(".", rid), id;
        if (!idByRuntime.TryGetValue(key, out id)) idByRuntime[key] = id = "e" + (idByRuntime.Count + 1);
        return id;
    }

    AutomationElement ById(string id)
    {
        AutomationElement e;
        if (id == null || !elements.TryGetValue(id, out e)) throw new Problem("That control is gone.");
        return e;
    }

    static Rectangle WindowArea(IntPtr h)
    {
        Native.RECT r;
        if (Native.DwmGetWindowAttribute(h, 9, out r, 16) != 0) Native.GetWindowRect(h, out r);
        return Rectangle.Intersect(Rectangle.FromLTRB(r.L, r.T, r.R, r.B), System.Windows.Forms.SystemInformation.VirtualScreen);
    }

    /// <summary>Tells in a few milliseconds whether the window changed, where a full read can take most of a second.</summary>
    object Glance(string id)
    {
        IntPtr now = FindFront(TopWindows());
        var d = new Dict { { "window", now == IntPtr.Zero ? "" : WindowId(now) }, { "title", now == IntPtr.Zero ? "" : Title(now) }, { "pixels", Print(now) } };
        if (id == null) return d;
        d["element"] = null;
        AutomationElement e;
        if (elements.TryGetValue(id, out e))
            try { d["element"] = Describe(e.GetUpdatedCache(Cache())); } catch (Exception) { }
        return d;
    }

    /// <summary>One character for each square of the window, so that a blinking cursor can be told from a real change.</summary>
    static string Print(IntPtr h)
    {
        if (h == IntPtr.Zero) return "";
        var area = WindowArea(h);
        if (area.Width < 2 || area.Height < 2) return "";
        using (var b = new Bitmap(area.Width, area.Height, PixelFormat.Format32bppRgb))
        {
            using (var g = Graphics.FromImage(b)) g.CopyFromScreen(area.Location, Point.Empty, area.Size);
            var bits = b.LockBits(new Rectangle(0, 0, area.Width, area.Height), ImageLockMode.ReadOnly, PixelFormat.Format32bppRgb);
            try
            {
                var row = new int[area.Width];
                var tiles = new uint[Tiles * Tiles];
                unchecked
                {
                    for (int y = 0; y < area.Height; y += 2)
                    {
                        Marshal.Copy(new IntPtr(bits.Scan0.ToInt64() + (long)y * bits.Stride), row, 0, row.Length);
                        int line = y * Tiles / area.Height * Tiles;
                        for (int x = 0; x < row.Length; x++) { int t = line + x * Tiles / row.Length; tiles[t] = (tiles[t] ^ (uint)row[x]) * 16777619; }
                    }
                }
                var text = new StringBuilder(area.X + "," + area.Y + "," + area.Width + "," + area.Height + ":");
                foreach (uint t in tiles) text.Append((char)('0' + (t >> 26)));
                return text.ToString();
            }
            finally { b.UnlockBits(bits); }
        }
    }

    object TakePicture(Dict a)
    {
        if (front == IntPtr.Zero || !Native.IsWindow(front)) throw new Problem("There is no window to look at.");
        var area = WindowArea(front);
        if (area.Width < 2 || area.Height < 2) throw new Problem("The window is not visible.");
        var whole = area;
        double most = 1.0;
        if (a.ContainsKey("w"))
        {
            var from = ToScreen(a);
            area = Rectangle.Intersect(pictureArea, new Rectangle(from.X, from.Y, (int)(Int(a, "w", 1) / pictureScale), (int)(Int(a, "h", 1) / pictureScale)));
            if (area.Width < 4 || area.Height < 4) throw new Problem("That part is too small.");
            most = 4.0;
        }
        double scale = Math.Min(most, (double)MaxPictureSide / Math.Max(area.Width, area.Height));
        int w = Math.Max(1, (int)(area.Width * scale)), h = Math.Max(1, (int)(area.Height * scale));
        using (var full = new Bitmap(area.Width, area.Height, PixelFormat.Format24bppRgb))
        using (var small = new Bitmap(w, h, PixelFormat.Format24bppRgb))
        using (var ms = new MemoryStream())
        {
            using (var g = Graphics.FromImage(full)) g.CopyFromScreen(area.Location, Point.Empty, area.Size);
            using (var g = Graphics.FromImage(small)) { g.InterpolationMode = InterpolationMode.HighQualityBicubic; g.DrawImage(full, 0, 0, w, h); }
            var jpeg = ImageCodecInfo.GetImageEncoders().First(x => x.MimeType == "image/jpeg");
            var q = new EncoderParameters(1);
            q.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 80L);
            small.Save(ms, jpeg, q);
            pictureArea = area;
            pictureWindow = whole;
            pictureScale = scale;
            return new Dict { { "base64", Convert.ToBase64String(ms.ToArray()) }, { "mediaType", "image/jpeg" }, { "width", w }, { "height", h } };
        }
    }

    Point ToScreen(Dict a)
    {
        if (pictureArea.IsEmpty) throw new Problem("Use look first, then point at that picture.");
        if (WindowArea(front) != pictureWindow) throw new Problem("The window moved since the picture was taken. Use look again.");
        var p = new Point(pictureArea.X + (int)(Convert.ToDouble(a["x"]) / pictureScale), pictureArea.Y + (int)(Convert.ToDouble(a["y"]) / pictureScale));
        if (!pictureArea.Contains(p)) throw new Problem("That point is outside the picture.");
        return p;
    }

    bool CoveredByUs(Point p)
    {
        IntPtr h = Native.WindowFromPoint(new Native.POINT { X = p.X, Y = p.Y });
        return h != IntPtr.Zero && excluded.Contains(PidOf(h));
    }

    object ElementAt(Point p)
    {
        if (CoveredByUs(p)) throw new Problem("The assistant's own bar covers that spot.");
        using (Cache().Activate())
        {
            AutomationElement hit = AutomationElement.FromPoint(new System.Windows.Point(p.X, p.Y));
            // An icon or label inside a button counts as the button.
            var e = hit;
            for (int i = 0; e != null && i < 4; i++)
            {
                if (Interactive.Contains(e.Cached.ControlType) && e.Cached.ControlType != ControlType.Document && !string.IsNullOrWhiteSpace(e.Cached.Name)) return Describe(e);
                e = TreeWalker.ControlViewWalker.GetParent(e, Cache());
            }
            return hit == null ? null : Describe(hit);
        }
    }

    // ---- Acting ----

    void Click(Dict a)
    {
        Ready();
        bool dbl = Flag(a, "double"), right = Flag(a, "right");
        Point p;
        string id = Str(a, "id");
        if (id != null)
        {
            var e = ById(id);
            object pattern;
            if (e.Current.IsOffscreen && e.TryGetCurrentPattern(ScrollItemPattern.Pattern, out pattern)) { ((ScrollItemPattern)pattern).ScrollIntoView(); Thread.Sleep(150); }
            var r = e.Current.BoundingRectangle;
            bool visible = !r.IsEmpty && r.Width >= 1 && r.Height >= 1;
            var c = new System.Windows.Point(-1, -1);
            if (visible && !e.TryGetClickablePoint(out c)) c = new System.Windows.Point(r.X + r.Width / 2, r.Y + r.Height / 2);
            p = new Point((int)c.X, (int)c.Y);
            if (!visible || CoveredByUs(p) || !Reaches(p, e))
            {
                // Something is in the way: press the control directly instead of clicking whatever covers it.
                if (!dbl && !right && e.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) { InvokeSafely((InvokePattern)pattern); return; }
                throw new Problem("Something covers that control, so it was not clicked.");
            }
        }
        else
        {
            p = ToScreen(a);
            if (CoveredByUs(p)) throw new Problem("The assistant's own bar covers that spot.");
        }
        Native.SetCursorPos(p.X, p.Y);
        Thread.Sleep(30);
        uint down = right ? 0x0008u : 0x0002u, up = right ? 0x0010u : 0x0004u;
        using (new Held(Str(a, "holding")))
            for (int i = 0; i < (dbl ? 2 : 1); i++) { Send(Mouse(down, 0), Mouse(up, 0)); Thread.Sleep(40); }
    }

    /// <summary>Keeps a key such as Ctrl down, and always lets go of it.</summary>
    class Held : IDisposable
    {
        readonly ushort vk;
        public Held(string key) { if (key != null && Keys.TryGetValue(key, out vk)) { Send(Key(vk, false)); Thread.Sleep(20); } }
        public void Dispose() { if (vk != 0) Send(Key(vk, true)); }
    }

    void Drag(Dict a)
    {
        Ready();
        var points = new List<Point>();
        foreach (object o in (System.Collections.IEnumerable)a["points"]) points.Add(ToScreen((Dict)o));
        if (points.Any(CoveredByUs)) throw new Problem("The assistant's own bar covers part of that path.");
        bool right = Flag(a, "right");
        double length = 0;
        for (int i = 1; i < points.Count; i++) length += Far(points[i - 1], points[i]);
        // Small steps, or drawing apps leave corners and others miss the movement. Few enough to end within a few seconds.
        double stride = Math.Max(6, length / 200);
        Native.SetCursorPos(points[0].X, points[0].Y);
        Thread.Sleep(40);
        using (new Held(Str(a, "holding")))
        {
            Send(Mouse(right ? 0x0008u : 0x0002u, 0));
            try
            {
                Thread.Sleep(40);
                for (int i = 1; i < points.Count; i++)
                {
                    Point p = points[i - 1], q = points[i];
                    int n = Math.Max(1, (int)(Far(p, q) / stride));
                    for (int k = 1; k <= n; k++)
                    {
                        Native.SetCursorPos(p.X + (q.X - p.X) * k / n, p.Y + (q.Y - p.Y) * k / n);
                        Thread.Sleep(5);
                    }
                }
                Thread.Sleep(60);
            }
            finally { Send(Mouse(right ? 0x0010u : 0x0004u, 0)); }
        }
        Thread.Sleep(20);
    }
    static double Far(Point p, Point q) { return Math.Sqrt(Math.Pow(p.X - q.X, 2) + Math.Pow(p.Y - q.Y, 2)); }

    void Move(Dict a)
    {
        Ready();
        if (a.ContainsKey("dx"))
        {
            // Games read how far the mouse moved, not where it is.
            int dx = Int(a, "dx", 0), dy = Int(a, "dy", 0), n = Math.Max(1, Math.Max(Math.Abs(dx), Math.Abs(dy)) / 40);
            for (int k = 1; k <= n; k++) { Send(Mouse(1, 0, dx * k / n - dx * (k - 1) / n, dy * k / n - dy * (k - 1) / n)); Thread.Sleep(5); }
            return;
        }
        Point p = At(a);
        if (CoveredByUs(p)) throw new Problem("The assistant's own bar covers that spot.");
        Native.SetCursorPos(p.X, p.Y);
        // A nudge, because some apps ignore a pointer that jumps and then stays still.
        Send(Mouse(1, 0, 1, 0)); Send(Mouse(1, 0, -1, 0));
        Thread.Sleep(250);
    }

    /// <summary>A control's middle, a point in the last picture, or the middle of the window.</summary>
    Point At(Dict a)
    {
        string id = Str(a, "id");
        if (id != null) { var r = ById(id).Current.BoundingRectangle; if (r.IsEmpty) throw new Problem("That control is not visible."); return new Point((int)(r.X + r.Width / 2), (int)(r.Y + r.Height / 2)); }
        if (Str(a, "x") != null && Str(a, "y") != null) return ToScreen(a);
        var w = WindowArea(front);
        return new Point(w.X + w.Width / 2, w.Y + w.Height / 2);
    }

    string ReadAll(string id)
    {
        var e = ById(id);
        if (e.Current.IsPassword) throw new Problem("This is a password field.");
        object p;
        string text = null;
        if (e.TryGetCurrentPattern(TextPattern.Pattern, out p)) text = ((TextPattern)p).DocumentRange.GetText(MaxText);
        if (string.IsNullOrWhiteSpace(text) && e.TryGetCurrentPattern(ValuePattern.Pattern, out p)) text = ((ValuePattern)p).Current.Value;
        return Cut(string.IsNullOrWhiteSpace(text) ? e.Current.Name ?? "" : text, MaxText);
    }

    /// <summary>An open dialog can keep Invoke from returning, so do not wait for it.</summary>
    static void InvokeSafely(InvokePattern p)
    {
        Exception error = null;
        var t = new Thread(delegate() { try { p.Invoke(); } catch (Exception x) { error = x; } });
        t.IsBackground = true;
        t.Start();
        t.Join(1500);
        if (error != null) throw new Problem("The control did not respond.");
    }

    /// <summary>True when a click at p lands on e, on something inside it, or on its own container.</summary>
    static bool Reaches(Point p, AutomationElement e)
    {
        AutomationElement hit;
        try { hit = AutomationElement.FromPoint(new System.Windows.Point(p.X, p.Y)); } catch (Exception) { return true; }
        return Within(hit, e) || Within(e, hit);
    }
    static bool Within(AutomationElement inner, AutomationElement outer)
    {
        for (int i = 0; inner != null && i < 12; i++)
        {
            if (Automation.Compare(inner, outer)) return true;
            inner = TreeWalker.RawViewWalker.GetParent(inner);
        }
        return false;
    }

    void Focus(string id)
    {
        Ready();
        var e = ById(id);
        try { e.SetFocus(); } catch (Exception) { }
        Thread.Sleep(50);
        if (HasFocus(e)) return;
        Click(new Dict { { "id", id } });
        Thread.Sleep(100);
        if (!HasFocus(e)) throw new Problem("Could not put the cursor in that field, so nothing was typed.");
    }
    static bool HasFocus(AutomationElement e)
    {
        try { return e.Current.HasKeyboardFocus || Within(AutomationElement.FocusedElement, e); } catch (Exception) { return false; }
    }

    /// <summary>Empties the focused field, or fails so that nothing is typed after text that should be gone.</summary>
    void Clear()
    {
        Ready();
        string before = FocusedText();
        // Older text boxes ignore Ctrl+A, so select from start to end instead.
        foreach (string[] keys in new[] { new[] { "ctrl+a" }, new[] { "ctrl+home", "ctrl+shift+end" } })
        {
            foreach (string k in keys) Press(k);
            Press("delete");
            Thread.Sleep(80);
            if (string.IsNullOrWhiteSpace(before) || FocusedText() != before) return;
        }
        throw new Problem("The field could not be cleared, so nothing was typed. If it is already empty, type without clearing.");
    }

    /// <summary>Null when the field does not say what it holds.</summary>
    static string FocusedText()
    {
        try
        {
            var e = AutomationElement.FocusedElement;
            object p;
            if (e.TryGetCurrentPattern(ValuePattern.Pattern, out p)) return ((ValuePattern)p).Current.Value;
            return e.TryGetCurrentPattern(TextPattern.Pattern, out p) ? ((TextPattern)p).DocumentRange.GetText(5000) : null;
        }
        catch (Exception) { return null; }
    }

    void Scroll(Dict a)
    {
        Ready();
        Point p = At(a);
        Native.SetCursorPos(p.X, p.Y);
        string way = Str(a, "direction");
        bool side = way == "left" || way == "right";
        int step = way == "up" || way == "right" ? 120 : -120;
        using (new Held(Flag(a, "zoom") ? "ctrl" : null))
            for (int i = 0, n = Convert.ToInt32(a["amount"]); i < n; i++) { Send(Mouse(side ? 0x1000u : 0x0800u, unchecked((uint)step))); Thread.Sleep(15); }
    }

    static Native.INPUT Mouse(uint flags, uint data, int dx = 0, int dy = 0) { var i = new Native.INPUT { type = 0 }; i.u.mi.flags = flags; i.u.mi.data = data; i.u.mi.dx = dx; i.u.mi.dy = dy; return i; }
    static Native.INPUT Key(ushort vk, bool up)
    {
        var i = new Native.INPUT { type = 1 };
        i.u.ki.vk = vk;
        i.u.ki.scan = (ushort)Native.MapVirtualKey(vk, 0); // Games read this one.
        bool extended = (vk >= 0x21 && vk <= 0x2E) || vk == 0x5B;
        i.u.ki.flags = (up ? 2u : 0u) | (extended ? 1u : 0u);
        return i;
    }
    static Native.INPUT Char(char c, bool up) { var i = new Native.INPUT { type = 1 }; i.u.ki.scan = c; i.u.ki.flags = 4u | (up ? 2u : 0u); return i; }
    static void Send(params Native.INPUT[] inputs)
    {
        if (Native.SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(Native.INPUT))) != inputs.Length) throw new Problem("Windows blocked the input.");
    }

    static void TypeText(string text)
    {
        int n = 0;
        foreach (char c in text)
        {
            if (c == '\n') Send(Key(0x0D, false), Key(0x0D, true));
            else if (c == '\t') Send(Key(0x09, false), Key(0x09, true));
            else Send(Char(c, false), Char(c, true));
            if (++n % 10 == 0) Thread.Sleep(5);
        }
    }

    static readonly Dictionary<string, ushort> Keys = new Dictionary<string, ushort> {
        { "ctrl", 0x11 }, { "alt", 0x12 }, { "shift", 0x10 }, { "win", 0x5B }, { "enter", 0x0D }, { "tab", 0x09 }, { "escape", 0x1B }, { "space", 0x20 },
        { "backspace", 0x08 }, { "delete", 0x2E }, { "insert", 0x2D }, { "home", 0x24 }, { "end", 0x23 }, { "pageup", 0x21 }, { "pagedown", 0x22 },
        { "left", 0x25 }, { "up", 0x26 }, { "right", 0x27 }, { "down", 0x28 }, { "plus", 0xBB }, { "minus", 0xBD }, { "apps", 0x5D } };

    static void PressMany(Dict a)
    {
        int hold = Math.Min(5000, Int(a, "holdMs", 0)), times = Math.Max(1, Math.Min(50, Int(a, "times", 1)));
        for (int i = 0; i < times; i++) { if (i > 0) Thread.Sleep(30); Press(Str(a, "keys"), hold); }
    }

    static void Press(string combo, int hold = 0)
    {
        var codes = new List<ushort>();
        foreach (string k in combo.Split('+'))
        {
            ushort vk; int f;
            if (Keys.TryGetValue(k, out vk)) codes.Add(vk);
            else if (k.Length > 1 && k[0] == 'f' && int.TryParse(k.Substring(1), out f) && f >= 1 && f <= 24) codes.Add((ushort)(0x6F + f));
            else if (k.Length == 1 && Native.VkKeyScan(k[0]) != -1) codes.Add((ushort)(Native.VkKeyScan(k[0]) & 0xFF));
            else throw new Problem("Unknown key " + k);
        }
        var down = codes.Select(c => Key(c, false)).ToArray();
        var up = Enumerable.Reverse(codes).Select(c => Key(c, true)).ToArray();
        if (hold == 0) { Send(down.Concat(up).ToArray()); return; }
        Send(down);
        try { Thread.Sleep(hold); } finally { Send(up); }
    }

    // ---- Opening things ----

    /// <summary>Only apps in the Start menu can be opened, never a path or a command.</summary>
    string OpenApp(string name)
    {
        if (apps == null) apps = StartMenuApps();
        string q = name.Trim().ToLowerInvariant();
        var match = apps.Select(x => new { x.Key, x.Value, Low = x.Key.ToLowerInvariant() })
            .Where(x => x.Low.Contains(q) && !x.Low.Contains("uninstall"))
            .OrderBy(x => x.Low == q ? 0 : x.Low.StartsWith(q) ? 1 : 2).ThenBy(x => x.Low.Length).ToList();
        if (match.Count == 0) throw new Problem("No installed app is called \"" + name + "\".");
        var known = new HashSet<IntPtr>(TopWindows());
        IntPtr before = Native.GetForegroundWindow();
        Process.Start("explorer.exe", "shell:AppsFolder\\" + match[0].Value);
        bool up = false;
        for (int i = 0; i < 100 && !up; i++)
        {
            Thread.Sleep(100);
            IntPtr f = Native.GetForegroundWindow();
            IntPtr fresh = TopWindows().FirstOrDefault(h => !known.Contains(h) && Title(h).Length > 0 && !Native.IsIconic(h) && !ShellClasses.Contains(Class(h)));
            // Sometimes Windows opens the app behind the others.
            if (fresh != IntPtr.Zero && f != fresh && i > 5) { try { Activate(fresh); f = fresh; } catch (Problem) { } }
            // An app that was already running comes back in its old window, but another window can also pop up while a new app starts.
            up = f != IntPtr.Zero && (f == fresh || (fresh != IntPtr.Zero && IsWebView(f) && OwnerPid(f) == OwnerPid(fresh)) || (f != before && known.Contains(f) && Title(f).Length > 0 && i > 25));
        }
        if (!up) return "Started " + match[0].Key + ", but no new window has come to the front. It may still be loading, or it was already open.";
        string others = string.Join(", ", match.Skip(1).Take(4).Select(x => x.Key));
        return "Opened " + match[0].Key + "." + (others.Length > 0 ? " Similar names: " + others + "." : "");
    }

    static List<KeyValuePair<string, string>> StartMenuApps()
    {
        var list = new List<KeyValuePair<string, string>>();
        var flags = System.Reflection.BindingFlags.GetProperty;
        var call = System.Reflection.BindingFlags.InvokeMethod;
        Type t = Type.GetTypeFromProgID("Shell.Application");
        object shell = Activator.CreateInstance(t);
        object folder = t.InvokeMember("NameSpace", call, null, shell, new object[] { "shell:AppsFolder" });
        object items = folder.GetType().InvokeMember("Items", call, null, folder, null);
        int n = (int)items.GetType().InvokeMember("Count", flags, null, items, null);
        for (int i = 0; i < n; i++)
        {
            object it = items.GetType().InvokeMember("Item", call, null, items, new object[] { i });
            list.Add(new KeyValuePair<string, string>((string)it.GetType().InvokeMember("Name", flags, null, it, null), (string)it.GetType().InvokeMember("Path", flags, null, it, null)));
        }
        return list;
    }

    static void OpenUrl(string url)
    {
        Uri u;
        if (!Uri.TryCreate(url, UriKind.Absolute, out u) || (u.Scheme != "http" && u.Scheme != "https")) throw new Problem("Only http and https addresses can be opened.");
        Process.Start(new ProcessStartInfo(u.AbsoluteUri) { UseShellExecute = true });
        Thread.Sleep(600);
    }
}

static class Program
{
    [STAThread]
    static int Main(string[] args)
    {
        if (args.Contains("--testwindow")) return TestWindow.Show();
        try { Native.SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch (Exception) { }
        var utf8 = new UTF8Encoding(false);
        var input = new StreamReader(Console.OpenStandardInput(), utf8);
        var output = new StreamWriter(Console.OpenStandardOutput(), utf8) { AutoFlush = true };
        var json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
        Host host = null;
        string line;
        while ((line = input.ReadLine()) != null)
        {
            if (line.Length == 0) continue;
            object id = null;
            Dict reply;
            try
            {
                var m = json.Deserialize<Dict>(line);
                m.TryGetValue("id", out id);
                string cmd = (string)m["cmd"];
                if (cmd == "ping") reply = new Dict { { "id", id }, { "result", "pong" } };
                else
                {
                    if (host == null) host = new Host();
                    object a;
                    reply = new Dict { { "id", id }, { "result", host.Run(cmd, m.TryGetValue("args", out a) && a is Dict ? (Dict)a : new Dict()) } };
                }
            }
            catch (Problem x) { reply = new Dict { { "id", id }, { "error", x.Message } }; }
            catch (ElementNotAvailableException) { reply = new Dict { { "id", id }, { "error", "That control is gone." } }; }
            catch (Exception x) { reply = new Dict { { "id", id }, { "error", "Windows reported: " + x.Message } }; }
            output.WriteLine(json.Serialize(reply));
        }
        return 0;
    }
}

/// <summary>A small window for the self-test, so it needs no other app.</summary>
static class TestWindow
{
    public static int Show()
    {
        var f = new System.Windows.Forms.Form { Text = "Tandem self-test", Width = 420, Height = 260, StartPosition = System.Windows.Forms.FormStartPosition.CenterScreen };
        var box = new System.Windows.Forms.TextBox { AccessibleName = "Your name", Left = 20, Top = 20, Width = 300 };
        var secret = new System.Windows.Forms.TextBox { AccessibleName = "Secret", Left = 20, Top = 55, Width = 300, UseSystemPasswordChar = true, Text = "hunter2" };
        var button = new System.Windows.Forms.Button { Text = "Greet", Left = 20, Top = 90, Width = 100 };
        var result = new System.Windows.Forms.Label { Text = "Waiting", Left = 20, Top = 130, Width = 360 };
        button.Click += delegate { result.Text = "Hello " + box.Text; };
        f.Controls.AddRange(new System.Windows.Forms.Control[] { box, secret, button, result });
        var t = new System.Windows.Forms.Timer { Interval = 60000 };
        t.Tick += delegate { f.Close(); };
        t.Start();
        System.Windows.Forms.Application.Run(f);
        return 0;
    }
}
