using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

namespace WorkLink;

public readonly record struct SharedFrame(byte[] Jpeg, int Width, int Height);

public static class RemoteDesktop
{
    private static readonly object GrabLock = new();
    private static byte[]? _jpeg;
    private static int _width;
    private static int _height;
    private static DateTime _taken = DateTime.MinValue;

    public static SharedFrame? Capture()
    {
        lock (GrabLock)
        {
            if (_jpeg is not null && DateTime.UtcNow - _taken < TimeSpan.FromMilliseconds(180))
            {
                return new SharedFrame(_jpeg, _width, _height);
            }
        }
        var fresh = Grab();
        if (fresh is null)
        {
            lock (GrabLock)
            {
                return _jpeg is null ? null : new SharedFrame(_jpeg, _width, _height);
            }
        }
        lock (GrabLock)
        {
            _jpeg = fresh.Value.Jpeg;
            _width = fresh.Value.Width;
            _height = fresh.Value.Height;
            _taken = DateTime.UtcNow;
            return fresh;
        }
    }

    public static int InputIdleSeconds()
    {
        if (!OperatingSystem.IsWindows())
        {
            return 0;
        }
        var info = new LASTINPUTINFO { cbSize = (uint)Marshal.SizeOf<LASTINPUTINFO>() };
        if (!GetLastInputInfo(ref info))
        {
            return 0;
        }
        var idle = unchecked((uint)Environment.TickCount - info.dwTime);
        return (int)(idle / 1000);
    }

    public static void ApplyInput(string kind, double x, double y, string? button, int delta, int vk, bool down)
    {
        if (!OperatingSystem.IsWindows())
        {
            return;
        }
        if (kind is "keydown" or "keyup")
        {
            if (vk <= 0 || IsBlockedKey(vk, down))
            {
                return;
            }
            if (vk is 0x11 or 0xA2 or 0xA3)
            {
                _ctrlDown = down;
            }
            if (vk is 0x12 or 0xA4 or 0xA5)
            {
                _altDown = down;
            }
            SendKey(vk, down);
            return;
        }
        var px = (int)Math.Clamp(Math.Round(x * 65535), 0, 65535);
        var py = (int)Math.Clamp(Math.Round(y * 65535), 0, 65535);
        if (HitsOwnerPanel(x, y))
        {
            return;
        }
        var flags = MouseFlags.Move | MouseFlags.Absolute | MouseFlags.VirtualDesk;
        if (kind == "down")
        {
            flags |= ButtonFlag(button, down: true);
        }
        else if (kind == "up")
        {
            flags |= ButtonFlag(button, down: false);
        }
        else if (kind == "wheel")
        {
            flags |= MouseFlags.Wheel;
        }
        SendMouse(px, py, flags, kind == "wheel" ? delta : 0);
    }

    public static void SetOwnerPanel(IntPtr handle) => _ownerPanel = handle;

    private static IntPtr _ownerPanel;
    private static bool _ctrlDown;
    private static bool _altDown;

    private static bool IsBlockedKey(int vk, bool down)
    {
        if (vk is 0x5B or 0x5C or 0x5D)
        {
            return true;
        }
        if (_altDown && vk is 0x09 or 0x73)
        {
            return true;
        }
        if (_ctrlDown && vk == 0x1B)
        {
            return true;
        }
        _ = down;
        return false;
    }

    private static bool HitsOwnerPanel(double x, double y)
    {
        if (_ownerPanel == IntPtr.Zero)
        {
            return false;
        }
        var left = GetSystemMetrics(76);
        var top = GetSystemMetrics(77);
        var width = Math.Max(1, GetSystemMetrics(78));
        var height = Math.Max(1, GetSystemMetrics(79));
        var point = new POINT
        {
            X = left + (int)Math.Round(Math.Clamp(x, 0, 1) * width),
            Y = top + (int)Math.Round(Math.Clamp(y, 0, 1) * height)
        };
        var hwnd = WindowFromPoint(point);
        while (hwnd != IntPtr.Zero)
        {
            if (hwnd == _ownerPanel)
            {
                return true;
            }
            hwnd = GetParent(hwnd);
        }
        return false;
    }

    private static SharedFrame? Grab()
    {
        if (!OperatingSystem.IsWindows())
        {
            return null;
        }
        try
        {
            var left = GetSystemMetrics(76);
            var top = GetSystemMetrics(77);
            var width = GetSystemMetrics(78);
            var height = GetSystemMetrics(79);
            if (width < 2 || height < 2)
            {
                width = GetSystemMetrics(0);
                height = GetSystemMetrics(1);
                left = 0;
                top = 0;
            }
            if (width < 2 || height < 2)
            {
                return null;
            }
            using var screen = new Bitmap(width, height, PixelFormat.Format24bppRgb);
            using (var graphics = Graphics.FromImage(screen))
            {
                graphics.CopyFromScreen(left, top, 0, 0, new Size(width, height), CopyPixelOperation.SourceCopy);
            }
            var fitWidth = width;
            var fitHeight = height;
            var maxEdge = 768;
            if (width > maxEdge || height > maxEdge)
            {
                var scale = Math.Min(maxEdge / (double)width, maxEdge / (double)height);
                fitWidth = Math.Max(1, (int)Math.Round(width * scale));
                fitHeight = Math.Max(1, (int)Math.Round(height * scale));
            }
            using var scaled = fitWidth == width && fitHeight == height
                ? null
                : new Bitmap(screen, new Size(fitWidth, fitHeight));
            using var stream = new MemoryStream();
            var codec = ImageCodecInfo.GetImageEncoders().First(encoder => encoder.MimeType == "image/jpeg");
            using var parameters = new EncoderParameters(1);
            parameters.Param[0] = new EncoderParameter(Encoder.Quality, 32L);
            (scaled ?? screen).Save(stream, codec, parameters);
            return new SharedFrame(stream.ToArray(), width, height);
        }
        catch
        {
            return null;
        }
    }

    private static uint ButtonFlag(string? button, bool down) => button switch
    {
        "right" => down ? MouseFlags.RightDown : MouseFlags.RightUp,
        "middle" => down ? MouseFlags.MiddleDown : MouseFlags.MiddleUp,
        _ => down ? MouseFlags.LeftDown : MouseFlags.LeftUp
    };

    private static void SendMouse(int x, int y, uint flags, int wheel)
    {
        var input = new INPUT
        {
            type = 0,
            U = new INPUTUNION
            {
                mi = new MOUSEINPUT
                {
                    dx = x,
                    dy = y,
                    mouseData = wheel,
                    dwFlags = flags,
                    time = 0,
                    dwExtraInfo = IntPtr.Zero
                }
            }
        };
        _ = SendInput(1, new[] { input }, Marshal.SizeOf<INPUT>());
    }

    private static void SendKey(int vk, bool down)
    {
        var input = new INPUT
        {
            type = 1,
            U = new INPUTUNION
            {
                ki = new KEYBDINPUT
                {
                    wVk = (ushort)vk,
                    wScan = 0,
                    dwFlags = down ? 0u : 2u,
                    time = 0,
                    dwExtraInfo = IntPtr.Zero
                }
            }
        };
        _ = SendInput(1, new[] { input }, Marshal.SizeOf<INPUT>());
    }

    private static class MouseFlags
    {
        public const uint Move = 0x0001;
        public const uint LeftDown = 0x0002;
        public const uint LeftUp = 0x0004;
        public const uint RightDown = 0x0008;
        public const uint RightUp = 0x0010;
        public const uint MiddleDown = 0x0020;
        public const uint MiddleUp = 0x0040;
        public const uint Wheel = 0x0800;
        public const uint Absolute = 0x8000;
        public const uint VirtualDesk = 0x4000;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct LASTINPUTINFO
    {
        public uint cbSize;
        public uint dwTime;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT
    {
        public int X;
        public int Y;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct INPUT
    {
        public uint type;
        public INPUTUNION U;
    }

    [StructLayout(LayoutKind.Explicit)]
    private struct INPUTUNION
    {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MOUSEINPUT
    {
        public int dx;
        public int dy;
        public int mouseData;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct KEYBDINPUT
    {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [DllImport("user32.dll")]
    private static extern int GetSystemMetrics(int index);

    [DllImport("user32.dll")]
    private static extern bool GetLastInputInfo(ref LASTINPUTINFO info);

    [DllImport("user32.dll")]
    private static extern uint SendInput(uint count, INPUT[] inputs, int size);

    [DllImport("user32.dll")]
    private static extern IntPtr WindowFromPoint(POINT point);

    [DllImport("user32.dll")]
    private static extern IntPtr GetParent(IntPtr hwnd);
}
