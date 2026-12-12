using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using Avalonia.Controls;
using Avalonia.Input;
using Avalonia.Layout;
using Avalonia.Media;
using Avalonia.Media.Imaging;
using Avalonia.Threading;

namespace WorkLink;

public class ViewerWindow : Window
{
    private static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true
    };

    private readonly HttpClient _http = new() { Timeout = TimeSpan.FromSeconds(10) };
    private readonly TextBox _address = new() { Watermark = "100.x.x.x", FontSize = 18 };
    private readonly TextBox _code = new() { Watermark = "Code from your computer", FontSize = 18 };
    private readonly TextBlock _alarm = new() { Text = "Not connected", FontSize = 28, FontWeight = FontWeight.SemiBold, Foreground = Brushes.White };
    private readonly TextBlock _clock = new() { FontSize = 18, Foreground = Brushes.White, TextWrapping = TextWrapping.Wrap };
    private readonly TextBlock _note = new() { Text = "Enter the address and the code. This alarm stays on until the connection is up. It cannot be turned off.", FontSize = 16, Foreground = Brushes.White, TextWrapping = TextWrapping.Wrap };
    private readonly Image _screen = new() { Stretch = Stretch.Uniform };
    private readonly Border _screenHost;
    private readonly Border _alarmPanel;
    private readonly Border _bar;
    private readonly CancellationTokenSource _stop = new();
    private string _base = "";
    private string _token = "";
    private bool _allowClose;
    private int _alarming = 1;
    private readonly TextBlock _frozen = new() { FontSize = 18, Foreground = Brushes.White, TextWrapping = TextWrapping.Wrap };

    public ViewerWindow()
    {
        Title = "WorkLink";
        Width = 1100;
        Height = 720;
        MinWidth = 800;
        MinHeight = 500;
        Topmost = true;
        Background = Brushes.Black;
        WindowStartupLocation = WindowStartupLocation.CenterScreen;
        _bar = new Border
        {
            Background = new SolidColorBrush(Color.Parse("#16382C")),
            Padding = new Avalonia.Thickness(16, 8),
            VerticalAlignment = VerticalAlignment.Top,
            IsHitTestVisible = false,
            Child = _clock
        };
        _screenHost = new Border { Child = _screen, Background = Brushes.Black, IsVisible = false };
        _screenHost.PointerMoved += (_, eventArgs) => SendPointer("move", eventArgs);
        _screenHost.PointerPressed += (_, eventArgs) => SendPointer("down", eventArgs);
        _screenHost.PointerReleased += (_, eventArgs) => SendPointer("up", eventArgs);
        _screenHost.PointerWheelChanged += (_, eventArgs) =>
        {
            var point = PointOnScreen(eventArgs);
            if (point is null)
            {
                return;
            }
            var delta = Math.Abs(eventArgs.Delta.Y) < 10 ? (int)Math.Round(eventArgs.Delta.Y * 120) : (int)Math.Round(eventArgs.Delta.Y);
            _ = PostInput(new InputBody("wheel", point.Value.X, point.Value.Y, "", delta, 0, false));
        };
        var connect = new Button { Content = "Connect", MinHeight = 48, FontSize = 18, HorizontalAlignment = HorizontalAlignment.Left };
        connect.Click += (_, _) => _ = Connect();
        var form = new StackPanel { Margin = new Avalonia.Thickness(28), Spacing = 12 };
        form.Children.Add(_alarm);
        form.Children.Add(_frozen);
        form.Children.Add(_note);
        form.Children.Add(new TextBlock { Text = "Address", FontSize = 16, Foreground = Brushes.White });
        form.Children.Add(_address);
        form.Children.Add(new TextBlock { Text = "Code", FontSize = 16, Foreground = Brushes.White });
        form.Children.Add(_code);
        form.Children.Add(connect);
        _alarmPanel = new Border
        {
            Background = new SolidColorBrush(Color.Parse("#8E1B1B")),
            Child = form
        };
        var root = new Grid();
        root.Children.Add(_screenHost);
        root.Children.Add(_bar);
        root.Children.Add(_alarmPanel);
        Content = root;
        KeyDown += (_, eventArgs) => ForwardKey(eventArgs, down: true);
        KeyUp += (_, eventArgs) => ForwardKey(eventArgs, down: false);
        Closing += (_, eventArgs) =>
        {
            if (!_allowClose)
            {
                eventArgs.Cancel = true;
            }
        };
        PropertyChanged += (_, eventArgs) =>
        {
            if (eventArgs.Property == WindowStateProperty && WindowState == WindowState.Minimized && !_allowClose)
            {
                WindowState = WindowState.Maximized;
            }
        };
        Opened += (_, _) =>
        {
            WindowState = WindowState.Maximized;
            SystemDecorations = SystemDecorations.None;
            _ = Task.Run(TimerLoop);
            _ = Task.Run(FrameLoop);
            _ = Task.Run(BeepLoop);
            var nudge = new DispatcherTimer { Interval = TimeSpan.FromSeconds(2) };
            nudge.Tick += (_, _) =>
            {
                if (_alarming == 1 && _token.Length == 0 && !_allowClose)
                {
                    Topmost = true;
                    Activate();
                }
            };
            nudge.Start();
        };
        Closed += (_, _) => _stop.Cancel();
    }

    private async Task Connect()
    {
        var address = (_address.Text ?? "").Trim();
        var code = new string((_code.Text ?? "").Where(char.IsDigit).ToArray());
        if (address.Length == 0 || code.Length != 6)
        {
            _note.Text = "Type the 100. address and the 6 digit code from the other computer.";
            return;
        }
        _base = Normalize(address);
        _note.Text = "Connecting...";
        try
        {
            using var body = new StringContent(JsonSerializer.Serialize(new { code }, Json), Encoding.UTF8, "application/json");
            using var response = await _http.PostAsync(_base + "join", body);
            if (!response.IsSuccessStatusCode)
            {
                _note.Text = "The code was not accepted. Check the code on the other computer.";
                return;
            }
            var joined = JsonSerializer.Deserialize<JoinBody>(await response.Content.ReadAsStringAsync(), Json);
            _token = joined?.Token ?? "";
            if (_token.Length == 0)
            {
                _note.Text = "The other computer did not start the session.";
                return;
            }
            _note.Text = "Connected. The alarm returns if this connection drops.";
        }
        catch
        {
            _note.Text = "Cannot reach that computer. Check Tailscale and the 100. address.";
        }
    }

    private async Task TimerLoop()
    {
        while (!_stop.IsCancellationRequested)
        {
            if (_token.Length > 0)
            {
                try
                {
                    using var request = new HttpRequestMessage(HttpMethod.Get, _base + "timer");
                    request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _token);
                    using var response = await _http.SendAsync(request);
                    if (response.StatusCode == HttpStatusCode.Unauthorized)
                    {
                        _token = "";
                        await Dispatcher.UIThread.InvokeAsync(() => ShowAlarm("The code changed. Enter it again."));
                    }
                    else if (response.IsSuccessStatusCode)
                    {
                        var snapshot = JsonSerializer.Deserialize<TimerSnapshot>(await response.Content.ReadAsStringAsync(), Json);
                        await Dispatcher.UIThread.InvokeAsync(() => ApplyTimer(snapshot));
                    }
                    else
                    {
                        await Dispatcher.UIThread.InvokeAsync(() => ShowAlarm("Not connected."));
                    }
                }
                catch
                {
                    await Dispatcher.UIThread.InvokeAsync(() => ShowAlarm("Not connected."));
                }
            }
            await Task.Delay(1000);
        }
    }

    private async Task FrameLoop()
    {
        while (!_stop.IsCancellationRequested)
        {
            var started = DateTime.UtcNow;
            if (_token.Length > 0 && _allowClose == false)
            {
                try
                {
                    using var request = new HttpRequestMessage(HttpMethod.Get, _base + "frame.jpg");
                    request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _token);
                    using var response = await _http.SendAsync(request);
                    if (response.IsSuccessStatusCode)
                    {
                        var bytes = await response.Content.ReadAsByteArrayAsync();
                        await Dispatcher.UIThread.InvokeAsync(() => ShowFrame(bytes));
                    }
                }
                catch
                {
                    // The timer loop raises the alarm when the connection is down.
                }
            }
            var wait = 250 - (int)(DateTime.UtcNow - started).TotalMilliseconds;
            if (wait > 0)
            {
                await Task.Delay(wait);
            }
        }
    }

    private void ApplyTimer(TimerSnapshot snapshot)
    {
        _clock.Text = "Connected " + TimerWindow.Clock(snapshot.ConnectedSeconds)
            + "\nActive " + TimerWindow.Clock(snapshot.ActiveSeconds)
            + "    Idle " + TimerWindow.Clock(snapshot.IdleSeconds);
        _frozen.Text = _clock.Text;
        if (!snapshot.Sharing)
        {
            _allowClose = true;
            _alarming = 0;
            _alarm.Text = "Session ended";
            _note.Text = "The other computer stopped sharing. You can close this window.";
            _alarmPanel.IsVisible = true;
            _screenHost.IsVisible = false;
            _bar.IsVisible = false;
            SystemDecorations = SystemDecorations.Full;
            Topmost = false;
            return;
        }
        if (!snapshot.Connected)
        {
            ShowAlarm("Not connected.");
            return;
        }
        _alarmPanel.IsVisible = false;
        _screenHost.IsVisible = true;
        _bar.IsVisible = true;
        SystemDecorations = SystemDecorations.Full;
        var idle = snapshot.IdleNowSeconds >= LinkClock.IdleAfterSeconds;
        _alarming = idle ? 1 : 0;
        _bar.Background = new SolidColorBrush(Color.Parse(idle ? "#8E1B1B" : "#0F6B4C"));
        if (idle)
        {
            _clock.Text = "Not working\n" + _clock.Text;
        }
    }

    private void ShowAlarm(string message)
    {
        _alarming = 1;
        _alarm.Text = message;
        _alarmPanel.IsVisible = true;
        _bar.IsVisible = false;
        _screenHost.IsVisible = false;
        WindowState = WindowState.Maximized;
        SystemDecorations = SystemDecorations.None;
        Topmost = true;
    }

    private void ShowFrame(byte[] jpeg)
    {
        if (_token.Length == 0)
        {
            return;
        }
        try
        {
            using var stream = new MemoryStream(jpeg);
            var bitmap = new Bitmap(stream);
            var previous = _screen.Source;
            _screen.Source = bitmap;
            (previous as IDisposable)?.Dispose();
            _screenHost.IsVisible = true;
            _bar.IsVisible = !_alarmPanel.IsVisible;
        }
        catch
        {
            // The next picture replaces a bad frame.
        }
    }

    private void SendPointer(string kind, PointerEventArgs eventArgs)
    {
        var point = PointOnScreen(eventArgs);
        if (point is null || _token.Length == 0)
        {
            return;
        }
        var button = "left";
        if (eventArgs is PointerPressedEventArgs pressed)
        {
            var props = pressed.GetCurrentPoint(_screenHost).Properties;
            button = props.IsRightButtonPressed ? "right" : props.IsMiddleButtonPressed ? "middle" : "left";
        }
        else if (eventArgs is PointerReleasedEventArgs released)
        {
            var props = released.GetCurrentPoint(_screenHost).Properties;
            button = props.PointerUpdateKind.ToString().Contains("Right", StringComparison.Ordinal) ? "right"
                : props.PointerUpdateKind.ToString().Contains("Middle", StringComparison.Ordinal) ? "middle"
                : "left";
        }
        _ = PostInput(new InputBody(kind, point.Value.X, point.Value.Y, button, 0, 0, false));
    }

    private (double X, double Y)? PointOnScreen(PointerEventArgs eventArgs)
    {
        if (_screen.Source is not Bitmap bitmap)
        {
            return null;
        }
        var view = eventArgs.GetPosition(_screenHost);
        var width = _screenHost.Bounds.Width;
        var height = _screenHost.Bounds.Height;
        if (width < 2 || height < 2)
        {
            return null;
        }
        var scale = Math.Min(width / bitmap.PixelSize.Width, height / bitmap.PixelSize.Height);
        var drawnW = bitmap.PixelSize.Width * scale;
        var drawnH = bitmap.PixelSize.Height * scale;
        var ox = (width - drawnW) / 2;
        var oy = (height - drawnH) / 2;
        var x = (view.X - ox) / drawnW;
        var y = (view.Y - oy) / drawnH;
        if (x < 0 || y < 0 || x > 1 || y > 1)
        {
            return null;
        }
        return (x, y);
    }

    private void ForwardKey(KeyEventArgs eventArgs, bool down)
    {
        if (_token.Length == 0 || _alarmPanel.IsVisible)
        {
            return;
        }
        var vk = KeyMap.ToVirtualKey(eventArgs.Key);
        if (vk == 0)
        {
            return;
        }
        eventArgs.Handled = true;
        _ = PostInput(new InputBody(down ? "keydown" : "keyup", 0, 0, "", 0, vk, down));
    }

    private async Task PostInput(InputBody body)
    {
        if (_token.Length == 0)
        {
            return;
        }
        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, _base + "input");
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", _token);
            request.Content = new StringContent(JsonSerializer.Serialize(body, Json), Encoding.UTF8, "application/json");
            using var response = await _http.SendAsync(request);
        }
        catch
        {
            // The timer loop raises the alarm when the connection is down.
        }
    }

    private void BeepLoop()
    {
        while (!_stop.IsCancellationRequested)
        {
            if (_alarming == 1)
            {
                WorkPilot.Windows.SystemBeep.Tone();
            }
            Thread.Sleep(1600);
        }
    }

    private static string Normalize(string raw)
    {
        var text = raw.Trim();
        if (text.StartsWith("http://", StringComparison.OrdinalIgnoreCase))
        {
            text = text[7..];
        }
        if (text.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
        {
            text = text[8..];
        }
        text = text.TrimEnd('/');
        if (!text.Contains(':'))
        {
            text += ":8788";
        }
        return "http://" + text + "/";
    }

    private sealed record JoinBody(string? Token);
    private sealed record InputBody(string Kind, double X, double Y, string Button, int Delta, int Vk, bool Down);
}
