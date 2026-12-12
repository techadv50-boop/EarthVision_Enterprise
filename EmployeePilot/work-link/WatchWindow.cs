using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using Avalonia.Controls;
using Avalonia.Layout;
using Avalonia.Media;
using Avalonia.Media.Imaging;
using Avalonia.Threading;

namespace WorkLink;

public class WatchWindow : Window
{
    private static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true
    };

    private readonly HttpClient _http = new() { Timeout = TimeSpan.FromSeconds(10) };
    private readonly TextBox _address = new() { Watermark = "100.x.x.x", FontSize = 16 };
    private readonly TextBox _code = new() { Watermark = "6 digit code", FontSize = 16 };
    private readonly TextBox _password = new() { PasswordChar = '●', Watermark = "Administrator password", FontSize = 16 };
    private readonly TextBox _confirm = new() { PasswordChar = '●', Watermark = "Type the password again", FontSize = 16 };
    private readonly TextBlock _status = new() { FontSize = 16, Foreground = Brushes.White, TextWrapping = TextWrapping.Wrap };
    private readonly Image _screen = new() { Stretch = Stretch.Uniform };
    private readonly CancellationTokenSource _stop = new();
    private string _base = "";
    private string _token = "";

    public WatchWindow()
    {
        Title = "WorkLink";
        Width = 1100;
        Height = 720;
        Background = Brushes.Black;
        WindowStartupLocation = WindowStartupLocation.CenterScreen;
        var connect = new Button { Content = "Connect", MinHeight = 40 };
        var start = new Button { Content = "Start session", MinHeight = 40 };
        var end = new Button { Content = "End session", MinHeight = 40 };
        connect.Click += async (_, _) => await Connect();
        start.Click += async (_, _) => await Send("start");
        end.Click += async (_, _) => await Send("end");
        var buttons = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        buttons.Children.Add(connect);
        buttons.Children.Add(start);
        buttons.Children.Add(end);
        var bar = new StackPanel { Spacing = 8, Margin = new Avalonia.Thickness(12) };
        bar.Children.Add(new TextBlock { Text = "Employee address", Foreground = Brushes.White, FontSize = 14 });
        bar.Children.Add(_address);
        bar.Children.Add(new TextBlock { Text = "Code", Foreground = Brushes.White, FontSize = 14 });
        bar.Children.Add(_code);
        bar.Children.Add(new TextBlock { Text = "Your password. Type it only on this computer. The employee never sees it.", Foreground = Brushes.White, FontSize = 14 });
        bar.Children.Add(_password);
        bar.Children.Add(new TextBlock { Text = "Type the password again", Foreground = Brushes.White, FontSize = 14 });
        bar.Children.Add(_confirm);
        bar.Children.Add(buttons);
        bar.Children.Add(_status);
        var side = new Border
        {
            Width = 320,
            Background = new SolidColorBrush(Color.Parse("#16382C")),
            Child = new ScrollViewer { Content = bar }
        };
        var root = new Grid();
        root.ColumnDefinitions.Add(new ColumnDefinition(GridLength.Auto));
        root.ColumnDefinitions.Add(new ColumnDefinition(GridLength.Star));
        root.Children.Add(side);
        var picture = new Border { Child = _screen, Background = Brushes.Black };
        Grid.SetColumn(picture, 1);
        root.Children.Add(picture);
        Content = root;
        Opened += (_, _) =>
        {
            _ = Task.Run(TimerLoop);
            _ = Task.Run(FrameLoop);
        };
        Closed += (_, _) => _stop.Cancel();
        _status.Text = "Type the employee address, the code from the employee screen, and your password. Click Start session. The employee computer has no password box.";
    }

    private async Task Connect()
    {
        var address = (_address.Text ?? "").Trim();
        var code = new string((_code.Text ?? "").Where(char.IsDigit).ToArray());
        if (address.Length == 0 || code.Length != 6)
        {
            _status.Text = "Type the employee 100. address and the 6 digit code.";
            return;
        }
        _base = Normalize(address);
        try
        {
            using var body = new StringContent(JsonSerializer.Serialize(new { code }, Json), Encoding.UTF8, "application/json");
            using var response = await _http.PostAsync(_base + "join", body);
            var text = await response.Content.ReadAsStringAsync();
            if (!response.IsSuccessStatusCode)
            {
                _token = "";
                _status.Text = text.Length == 0 ? "Could not connect." : text;
                return;
            }
            var joined = JsonSerializer.Deserialize<JoinBody>(text, Json);
            _token = joined?.Token ?? "";
            _status.Text = _token.Length == 0 ? "The employee computer did not start the session." : "Connected. The timer counts only while this stays up.";
        }
        catch
        {
            _token = "";
            _status.Text = "Cannot reach that computer. Check Tailscale and the 100. address.";
        }
    }

    private async Task Send(string action)
    {
        if (_base.Length == 0)
        {
            var address = (_address.Text ?? "").Trim();
            if (address.Length == 0)
            {
                _status.Text = "Type the employee address first.";
                return;
            }
            _base = Normalize(address);
        }
        var code = new string((_code.Text ?? "").Where(char.IsDigit).ToArray());
        if (action == "start" && code.Length != 6)
        {
            _status.Text = "Type the 6 digit code from the employee screen.";
            return;
        }
        if (action == "start" && (_password.Text ?? "") != (_confirm.Text ?? ""))
        {
            _status.Text = "Type the same password in both boxes. Use at least 4 characters.";
            return;
        }
        try
        {
            using var body = new StringContent(JsonSerializer.Serialize(new { password = _password.Text ?? "", code }, Json), Encoding.UTF8, "application/json");
            using var response = await _http.PostAsync(_base + action, body);
            var reply = await response.Content.ReadAsStringAsync();
            _status.Text = response.IsSuccessStatusCode
                ? (action == "end" ? "Session ended. The employee can use the listed programs." : "Session started with your password. The employee cannot see it. Click Connect.")
                : (reply.Length == 0 ? "The password was not accepted." : reply);
            if (response.IsSuccessStatusCode && action == "end")
            {
                _password.Text = "";
                _confirm.Text = "";
                _token = "";
            }
        }
        catch
        {
            _status.Text = "Cannot reach the employee computer.";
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
                    }
                    else if (response.IsSuccessStatusCode)
                    {
                        var view = JsonSerializer.Deserialize<GuardView>(await response.Content.ReadAsStringAsync(), Json);
                        if (view is not null)
                        {
                            var text = (view.Connected ? "Connected " : "Not connected ")
                                + TimerWindow.Clock(view.ActiveSeconds + view.IdleSeconds)
                                + "\n" + (view.ProgramsStopped ? "Listed programs are stopped on the employee computer." : "Listed programs can run.");
                            await Dispatcher.UIThread.InvokeAsync(() => _status.Text = text);
                        }
                    }
                }
                catch
                {
                    await Dispatcher.UIThread.InvokeAsync(() => _status.Text = "Not connected.");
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
            if (_token.Length > 0)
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
                    // The timer line reports the dropped connection.
                }
            }
            var wait = 250 - (int)(DateTime.UtcNow - started).TotalMilliseconds;
            if (wait > 0)
            {
                await Task.Delay(wait);
            }
        }
    }

    private void ShowFrame(byte[] jpeg)
    {
        try
        {
            using var stream = new MemoryStream(jpeg);
            var bitmap = new Bitmap(stream);
            var previous = _screen.Source;
            _screen.Source = bitmap;
            (previous as IDisposable)?.Dispose();
        }
        catch
        {
            // The next picture replaces a bad frame.
        }
    }

    private static string Normalize(string raw)
    {
        var text = raw.Trim();
        if (text.StartsWith("http://", StringComparison.OrdinalIgnoreCase))
        {
            text = text[7..];
        }
        text = text.TrimEnd('/');
        if (!text.Contains(':'))
        {
            text += ":8788";
        }
        return "http://" + text + "/";
    }

    private sealed record JoinBody(string? Token);
}
