using System.Diagnostics;
using System.Net.Sockets;
using System.Text.Json;
using Avalonia.Controls;
using Avalonia.Layout;
using Avalonia.Media;
using Avalonia.Threading;

namespace WorkLink;

public class HostWindow : Window
{
    private readonly LinkClock _clock = new();
    private readonly TextBlock _address = new() { Text = "Reading the Tailscale address...", FontSize = 18, FontWeight = FontWeight.SemiBold, TextWrapping = TextWrapping.Wrap };
    private readonly TextBlock _code = new() { FontSize = 40, FontWeight = FontWeight.SemiBold };
    private readonly TextBlock _status = new() { TextWrapping = TextWrapping.Wrap, FontSize = 16 };
    private readonly string _sessionCode = Random.Shared.Next(0, 1000000).ToString("D6");
    private LinkServer? _server;
    private TimerWindow? _timer;
    private DispatcherTimer? _tick;
    private int _alarming;
    private DateTime _savedAt = DateTime.MinValue;
    private readonly CancellationTokenSource _stopBeep = new();

    public HostWindow()
    {
        Title = "WorkLink";
        Width = 760;
        Height = 640;
        MinWidth = 640;
        WindowStartupLocation = WindowStartupLocation.CenterScreen;
        Background = new SolidColorBrush(Color.Parse("#F3F6F4"));
        _code.Text = _sessionCode.Insert(3, " ");
        Content = Build();
        Opened += (_, _) =>
        {
            ExcludeFromCapture();
            RestoreToday();
            _ = Task.Run(ReadTailscale);
            new Thread(BeepLoop) { IsBackground = true, Name = "WorkLink alarm" }.Start();
        };
        Closing += (_, eventArgs) =>
        {
            if (_server is not null)
            {
                eventArgs.Cancel = true;
                _status.Text = "Click Stop sharing before you close this window. The employee can close their window after that.";
            }
        };
    }

    private Control Build()
    {
        var start = new Button { Content = "Start sharing", MinHeight = 48, HorizontalAlignment = HorizontalAlignment.Left, FontSize = 16 };
        var stop = new Button { Content = "Stop sharing", MinHeight = 48, HorizontalAlignment = HorizontalAlignment.Left, FontSize = 16 };
        var reset = new Button { Content = "Reset timer", MinHeight = 48, HorizontalAlignment = HorizontalAlignment.Left, FontSize = 16 };
        start.Click += (_, _) => StartSharing();
        stop.Click += (_, _) => StopSharing();
        reset.Click += (_, _) =>
        {
            _clock.Reset();
            Save();
            _status.Text = "The timer is back at zero. The employee login is unchanged.";
        };
        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        row.Children.Add(start);
        row.Children.Add(stop);
        row.Children.Add(reset);
        var page = new StackPanel { Margin = new Avalonia.Thickness(28), Spacing = 12 };
        page.Children.Add(new TextBlock { Text = "WorkLink", FontSize = 28, FontWeight = FontWeight.SemiBold });
        page.Children.Add(new TextBlock
        {
            Text = "Leave this window open. It stays off the picture the employee sees. The timer in the corner is on your screen and on the employee screen. It counts only while the employee is connected. Word, Excel, and PowerPoint stay available.",
            TextWrapping = TextWrapping.Wrap,
            FontSize = 16
        });
        page.Children.Add(new TextBlock { Text = "Code for the employee", FontSize = 16 });
        page.Children.Add(_code);
        page.Children.Add(new TextBlock { Text = "Address the employee types", FontSize = 16 });
        page.Children.Add(_address);
        page.Children.Add(row);
        page.Children.Add(_status);
        return new ScrollViewer { Content = page };
    }

    private void StartSharing()
    {
        if (_server is not null)
        {
            _status.Text = "Sharing is already on.";
            return;
        }
        try
        {
            AllowPort();
            _clock.StartSharing(DateTime.UtcNow);
            var server = new LinkServer(_clock, _sessionCode);
            server.Start();
            _server = server;
            _timer ??= new TimerWindow();
            _timer.AllowClose = false;
            _timer.Show();
            _tick ??= new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(400) };
            _tick.Tick -= OnTick;
            _tick.Tick += OnTick;
            _tick.Start();
            _status.Text = "Sharing is on. The alarm sounds until the employee connects. At the end of the day, click Stop sharing.";
        }
        catch (Exception ex)
        {
            _status.Text = ex.Message;
        }
    }

    private void StopSharing()
    {
        _clock.StopSharing(DateTime.UtcNow);
        Save();
        _server?.Dispose();
        _server = null;
        _alarming = 0;
        if (_timer is not null)
        {
            _timer.AllowClose = true;
            _timer.ShowSnapshot(_clock.Read(DateTime.UtcNow, 0));
        }
        _status.Text = "Sharing is off. The employee can close their window. You can close this window.";
    }

    private void OnTick(object? sender, EventArgs eventArgs) => Refresh();

    private void Refresh()
    {
        var now = DateTime.UtcNow;
        var idle = RemoteDesktop.InputIdleSeconds();
        _clock.Advance(now, idle);
        var snapshot = _clock.Read(now, idle);
        _timer?.ShowSnapshot(snapshot);
        _alarming = snapshot.Sharing && !snapshot.Connected ? 1 : 0;
        if (now - _savedAt > TimeSpan.FromSeconds(5))
        {
            Save();
        }
    }

    private void BeepLoop()
    {
        while (!_stopBeep.IsCancellationRequested)
        {
            if (_alarming == 1)
            {
                WorkPilot.Windows.SystemBeep.Tone();
            }
            Thread.Sleep(1600);
        }
    }

    private void RestoreToday()
    {
        try
        {
            var path = DayPath();
            if (!File.Exists(path))
            {
                return;
            }
            var saved = JsonSerializer.Deserialize<DayFile>(File.ReadAllText(path));
            if (saved is null || saved.Date != DateTime.Now.ToString("yyyy-MM-dd"))
            {
                return;
            }
            _clock.Restore(saved.ActiveMs, saved.IdleMs);
        }
        catch
        {
            // A missing day file starts the timer at zero.
        }
    }

    private void Save()
    {
        try
        {
            var (active, idle) = _clock.Banks();
            var folder = Path.GetDirectoryName(DayPath())!;
            Directory.CreateDirectory(folder);
            File.WriteAllText(DayPath(), JsonSerializer.Serialize(new DayFile(DateTime.Now.ToString("yyyy-MM-dd"), active, idle)));
            _savedAt = DateTime.UtcNow;
        }
        catch
        {
            // The timer still runs if the day file cannot be saved.
        }
    }

    private static string DayPath() =>
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "WorkLink", "today.json");

    private void ReadTailscale()
    {
        var address = "";
        try
        {
            var process = Process.Start(new ProcessStartInfo("tailscale", "ip -4")
            {
                RedirectStandardOutput = true,
                UseShellExecute = false,
                CreateNoWindow = true
            });
            if (process is not null && process.WaitForExit(2000))
            {
                address = process.StandardOutput.ReadToEnd()
                    .Split('\n', StringSplitOptions.RemoveEmptyEntries)
                    .Select(line => line.Trim())
                    .FirstOrDefault(line => line.StartsWith("100.", StringComparison.Ordinal)) ?? "";
            }
        }
        catch
        {
            address = "";
        }
        var text = address.Length > 0
            ? address
            : "Open Tailscale on this computer and copy the address that starts with 100.";
        Dispatcher.UIThread.Post(() => _address.Text = text);
    }

    private static void AllowPort()
    {
        Run("netsh", "http", "add", "urlacl", "url=http://+:8788/", "user=Everyone");
        Run("netsh", "advfirewall", "firewall", "add", "rule", "name=WorkLink", "dir=in", "action=allow", "protocol=TCP", "localport=8788", "profile=any");
        _ = typeof(TcpListener);
    }

    private static void Run(string file, params string[] args)
    {
        try
        {
            var process = Process.Start(new ProcessStartInfo(file, string.Join(" ", args.Select(Quote)))
            {
                UseShellExecute = false,
                CreateNoWindow = true
            });
            process?.WaitForExit(8000);
        }
        catch
        {
            // The port rule may already exist.
        }
    }

    private static string Quote(string value) => value.Contains(' ') ? "\"" + value + "\"" : value;

    private void ExcludeFromCapture()
    {
        try
        {
            var handle = TryGetPlatformHandle()?.Handle ?? IntPtr.Zero;
            if (handle != IntPtr.Zero)
            {
                _ = SetWindowDisplayAffinity(handle, 0x11);
                RemoteDesktop.SetOwnerPanel(handle);
            }
        }
        catch
        {
            // The owner window is still usable if Windows cannot hide it from the picture.
        }
    }

    [System.Runtime.InteropServices.DllImport("user32.dll")]
    private static extern bool SetWindowDisplayAffinity(IntPtr hwnd, uint affinity);

    private sealed record DayFile(string Date, long ActiveMs, long IdleMs);
}

public class TimerWindow : Window
{
    private readonly TextBlock _state = new() { FontSize = 18, FontWeight = FontWeight.SemiBold, Foreground = Brushes.White };
    private readonly TextBlock _detail = new() { FontSize = 16, Foreground = Brushes.White };

    public bool AllowClose { get; set; }

    public TimerWindow()
    {
        Title = "Timer";
        SizeToContent = SizeToContent.WidthAndHeight;
        CanResize = false;
        Topmost = true;
        ShowInTaskbar = false;
        SystemDecorations = SystemDecorations.None;
        Background = new SolidColorBrush(Color.Parse("#16382C"));
        var root = new StackPanel { Margin = new Avalonia.Thickness(14, 10), Spacing = 2 };
        root.Children.Add(_state);
        root.Children.Add(_detail);
        Content = root;
        Closing += (_, eventArgs) =>
        {
            if (!AllowClose)
            {
                eventArgs.Cancel = true;
            }
        };
        Opened += (_, _) => Place();
        ShowSnapshot(new TimerSnapshot(false, false, 0, 0, 0));
    }

    public void ShowSnapshot(TimerSnapshot snapshot)
    {
        if (!snapshot.Sharing)
        {
            _state.Text = "Sharing is off";
            _detail.Text = "Connected " + Clock(snapshot.ConnectedSeconds);
            Background = new SolidColorBrush(Color.Parse("#16382C"));
            return;
        }
        if (!snapshot.Connected)
        {
            _state.Text = "Not connected";
            _detail.Text = "Connected " + Clock(snapshot.ConnectedSeconds) + "\nThe alarm stays on until the employee connects.";
            Background = new SolidColorBrush(Color.Parse("#8E1B1B"));
            return;
        }
        var working = snapshot.IdleNowSeconds < LinkClock.IdleAfterSeconds;
        _state.Text = working ? "Working" : "Not working";
        _detail.Text = "Connected " + Clock(snapshot.ConnectedSeconds)
            + "\nActive " + Clock(snapshot.ActiveSeconds)
            + "    Idle " + Clock(snapshot.IdleSeconds);
        Background = new SolidColorBrush(Color.Parse(working ? "#0F6B4C" : "#8E1B1B"));
    }

    private void Place()
    {
        var area = Screens.Primary?.WorkingArea;
        if (area is null)
        {
            return;
        }
        Position = new Avalonia.PixelPoint(area.Value.X + area.Value.Width - (int)Bounds.Width - 16, area.Value.Y + 16);
    }

    public static string Clock(int seconds)
    {
        var time = TimeSpan.FromSeconds(Math.Max(0, seconds));
        return $"{(int)time.TotalHours:00}:{time.Minutes:00}:{time.Seconds:00}";
    }
}
