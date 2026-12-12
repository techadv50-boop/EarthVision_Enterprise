using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using Avalonia.Controls;
using Avalonia.Layout;
using Avalonia.Media;
using Avalonia.Threading;

namespace WorkLink;

public class EmployeeDeskWindow : Window
{
    private static readonly JsonSerializerOptions Json = new()
    {
        PropertyNameCaseInsensitive = true
    };

    private readonly HttpClient _http = new() { Timeout = TimeSpan.FromSeconds(4) };
    private readonly TextBlock _state = new() { FontSize = 22, FontWeight = FontWeight.SemiBold, Foreground = Brushes.White };
    private readonly TextBlock _detail = new() { FontSize = 16, Foreground = Brushes.White, TextWrapping = TextWrapping.Wrap };
    private readonly TextBox _password = new() { PasswordChar = '●', FontSize = 16 };
    private readonly CancellationTokenSource _stop = new();
    private TcpListener? _listener;
    private int _alarming;
    private bool _armed;

    public EmployeeDeskWindow()
    {
        Title = "WorkLink";
        Width = 460;
        SizeToContent = SizeToContent.Height;
        CanResize = false;
        Topmost = true;
        ShowInTaskbar = true;
        SystemDecorations = SystemDecorations.None;
        Background = new SolidColorBrush(Color.Parse("#8E1B1B"));
        WindowStartupLocation = WindowStartupLocation.Manual;
        var end = new Button { Content = "End session", MinHeight = 36, HorizontalAlignment = HorizontalAlignment.Left };
        end.Click += async (_, _) => await End();
        var root = new StackPanel { Margin = new Avalonia.Thickness(14, 10), Spacing = 6 };
        root.Children.Add(_state);
        root.Children.Add(_detail);
        root.Children.Add(new TextBlock
        {
            Text = "Administrator password",
            FontSize = 14,
            Foreground = Brushes.White
        });
        root.Children.Add(_password);
        root.Children.Add(end);
        Content = root;
        Closing += (_, eventArgs) =>
        {
            if (_armed)
            {
                eventArgs.Cancel = true;
            }
        };
        PropertyChanged += (_, eventArgs) =>
        {
            if (_armed && eventArgs.Property == WindowStateProperty && WindowState == WindowState.Minimized)
            {
                WindowState = WindowState.Normal;
            }
        };
        Opened += (_, _) =>
        {
            Place();
            Listen();
            _ = Task.Run(Poll);
            _ = Task.Run(Publish);
            _ = Task.Run(Beep);
        };
        Closed += (_, _) =>
        {
            _stop.Cancel();
            _listener?.Stop();
        };
    }

    private async Task Poll()
    {
        while (!_stop.IsCancellationRequested)
        {
            try
            {
                var body = await _http.GetStringAsync("http://127.0.0.1:8788/timer");
                var view = JsonSerializer.Deserialize<GuardView>(body, Json);
                if (view is not null)
                {
                    await Dispatcher.UIThread.InvokeAsync(() => Show(view));
                }
            }
            catch
            {
                await Dispatcher.UIThread.InvokeAsync(() =>
                {
                    _state.Text = _armed ? "Reconnecting" : "Monitor is starting";
                    if (!_armed)
                    {
                        _detail.Text = "If this stays here, sign out and sign in again.";
                    }
                });
            }
            await Task.Delay(1000);
        }
    }

    private void Show(GuardView view)
    {
        _armed = view.Armed;
        var programs = view.Programs.Length == 0 ? "none" : string.Join(", ", view.Programs);
        if (!view.Armed)
        {
            _alarming = 0;
            _state.Text = "Monitoring is off";
            _detail.Text = "The administrator has not started a session. Listed programs can be used.";
            Background = new SolidColorBrush(Color.Parse("#16382C"));
            SystemDecorations = SystemDecorations.Full;
            return;
        }
        SystemDecorations = SystemDecorations.None;
        Topmost = true;
        if (view.ProgramsStopped)
        {
            _alarming = 1;
            _state.Text = "Not connected";
            _detail.Text = "Connected " + TimerWindow.Clock(view.ActiveSeconds + view.IdleSeconds)
                + "\nThese programs are stopped until the administrator connects:\n" + programs
                + "\nWork window " + view.Hours + " h. Only the administrator can end this.";
            Background = new SolidColorBrush(Color.Parse("#8E1B1B"));
            return;
        }
        _alarming = 0;
        _state.Text = "Connected";
        _detail.Text = "Connected " + TimerWindow.Clock(view.ActiveSeconds + view.IdleSeconds)
            + "\nPrograms in this session:\n" + programs
            + "\nWork window " + view.Hours + " h. Only the administrator can end this.";
        Background = new SolidColorBrush(Color.Parse("#0F6B4C"));
    }

    private async Task Publish()
    {
        while (!_stop.IsCancellationRequested)
        {
            try
            {
                if (_armed && File.Exists(WorkPaths.LocalToken))
                {
                    var frame = RemoteDesktop.Capture();
                    if (frame is not null)
                    {
                        using var request = new HttpRequestMessage(HttpMethod.Post, "http://127.0.0.1:8788/publish");
                        request.Headers.TryAddWithoutValidation("X-WorkLink-Local", File.ReadAllText(WorkPaths.LocalToken).Trim());
                        request.Content = new ByteArrayContent(frame.Value.Jpeg);
                        using var response = await _http.SendAsync(request);
                    }
                }
            }
            catch
            {
                // The next picture is sent on the following pass.
            }
            await Task.Delay(300);
        }
    }

    private async Task End()
    {
        try
        {
            using var body = new StringContent(JsonSerializer.Serialize(new { password = _password.Text ?? "" }), Encoding.UTF8, "application/json");
            using var response = await _http.PostAsync("http://127.0.0.1:8788/end", body);
            _detail.Text = response.IsSuccessStatusCode
                ? "The session has ended. The listed programs can be used."
                : "That password did not end the session.";
            if (response.IsSuccessStatusCode)
            {
                _password.Text = "";
            }
        }
        catch
        {
            _detail.Text = "The monitor could not be reached.";
        }
    }

    private void Listen()
    {
        try
        {
            _listener = new TcpListener(System.Net.IPAddress.Loopback, WorkPaths.DeskPort);
            _listener.Start();
            _ = Task.Run(Accept);
        }
        catch
        {
            // The guard starts this window again if the port is closed.
        }
    }

    private void Accept()
    {
        while (_listener is not null && !_stop.IsCancellationRequested)
        {
            try
            {
                using var client = _listener.AcceptTcpClient();
            }
            catch
            {
                return;
            }
        }
    }

    private void Beep()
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

    private void Place()
    {
        var area = Screens.Primary?.WorkingArea;
        if (area is null)
        {
            return;
        }
        Position = new Avalonia.PixelPoint(area.Value.X + area.Value.Width - (int)Bounds.Width - 16, area.Value.Y + 16);
    }
}
