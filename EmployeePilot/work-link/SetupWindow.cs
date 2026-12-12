using System.Diagnostics;
using Avalonia.Controls;
using Avalonia.Layout;
using Avalonia.Media;
using Avalonia.Threading;

namespace WorkLink;

public class SetupWindow : Window
{
    private readonly TextBox _password = new() { PasswordChar = '●', FontSize = 16 };
    private readonly TextBox _confirm = new() { PasswordChar = '●', FontSize = 16 };
    private readonly TextBox _login = new() { Text = "employee1", FontSize = 16 };
    private readonly TextBox _hours = new() { Text = "8", FontSize = 16 };
    private readonly TextBox _extra = new() { Watermark = "Another program, for example notepad.exe", FontSize = 16 };
    private readonly TextBox _log = new() { IsReadOnly = true, AcceptsReturn = true, TextWrapping = TextWrapping.Wrap, Height = 160, FontSize = 15 };
    private readonly string _code = Random.Shared.Next(0, 1_000_000).ToString("D6");
    private readonly List<CheckBox> _boxes = new();
    private readonly List<string> _added = new();

    public SetupWindow()
    {
        Title = "WorkLink setup";
        Width = 760;
        Height = 720;
        MinWidth = 640;
        WindowStartupLocation = WindowStartupLocation.CenterScreen;
        Background = new SolidColorBrush(Color.Parse("#F3F6F4"));
        Content = new ScrollViewer { Content = Build() };
        Opened += (_, _) => _ = Task.Run(ReadTailscale);
    }

    private Control Build()
    {
        var page = new StackPanel { Margin = new Avalonia.Thickness(28), Spacing = 10 };
        page.Children.Add(new TextBlock { Text = "Set up this employee computer", FontSize = 28, FontWeight = FontWeight.SemiBold });
        page.Children.Add(new TextBlock
        {
            Text = "The employee works on this computer. The programs you tick run only while your computer is connected to this one. If the connection drops, those programs stop. The employee cannot close this monitor, and cannot delete it. Only the administrator password ends the session. The employee Windows account must not be an administrator.",
            TextWrapping = TextWrapping.Wrap,
            FontSize = 16
        });
        page.Children.Add(new TextBlock { Text = "Connection code  " + _code.Insert(3, " "), FontSize = 22, FontWeight = FontWeight.SemiBold });
        page.Children.Add(new TextBlock { Text = "Write this code down. You type it on your computer to watch this screen.", TextWrapping = TextWrapping.Wrap, FontSize = 16 });
        page.Children.Add(Label("Address of this computer"));
        page.Children.Add(new TextBlock { Name = "Address", Text = "Reading the Tailscale address...", FontSize = 18, TextWrapping = TextWrapping.Wrap });
        page.Children.Add(Label("Administrator password"));
        page.Children.Add(_password);
        page.Children.Add(Label("Confirm password"));
        page.Children.Add(_confirm);
        page.Children.Add(Label("Employee Windows login"));
        page.Children.Add(_login);
        page.Children.Add(Label("Work window in hours (6 to 8). The session still ends only when you enter the password."));
        page.Children.Add(_hours);
        page.Children.Add(Label("Programs that stop when the connection drops"));
        foreach (var program in SessionPolicy.Suggested)
        {
            var box = new CheckBox
            {
                Content = program.Label + " (" + program.Name + ")",
                IsChecked = program.Name is not "msedge.exe",
                FontSize = 16,
                Tag = program.Name
            };
            _boxes.Add(box);
            page.Children.Add(box);
        }
        var add = new Button { Content = "Add program", MinHeight = 36, HorizontalAlignment = HorizontalAlignment.Left };
        add.Click += (_, _) =>
        {
            var name = (_extra.Text ?? "").Trim();
            if (name.Length == 0 || _added.Contains(name, StringComparer.OrdinalIgnoreCase))
            {
                return;
            }
            _added.Add(name);
            var box = new CheckBox { Content = name, IsChecked = true, FontSize = 16, Tag = name };
            _boxes.Add(box);
            page.Children.Add(box);
            _extra.Text = "";
        };
        page.Children.Add(_extra);
        page.Children.Add(add);
        var start = new Button { Content = "Start monitoring session", MinHeight = 48, HorizontalAlignment = HorizontalAlignment.Left, FontSize = 16 };
        start.Click += async (_, _) =>
        {
            start.IsEnabled = false;
            try
            {
                await Task.Run(Install);
            }
            catch (Exception ex)
            {
                Append(ex.Message);
            }
            finally
            {
                start.IsEnabled = true;
            }
        };
        page.Children.Add(start);
        page.Children.Add(_log);
        return page;
    }

    private void Install()
    {
        if ((_password.Text ?? "") != (_confirm.Text ?? ""))
        {
            throw new InvalidOperationException("The passwords did not match.");
        }
        if (!int.TryParse(_hours.Text, out var hours))
        {
            throw new InvalidOperationException("Enter the work window as 6, 7, or 8.");
        }
        var programs = new List<string>();
        Dispatcher.UIThread.Invoke(() =>
        {
            foreach (var box in _boxes)
            {
                if (box.IsChecked == true && box.Tag is string name)
                {
                    programs.Add(name);
                }
            }
        });
        var policy = SessionPolicy.Create(_password.Text ?? "", _code, hours, programs);
        Installer.Install(_login.Text ?? "", policy, Append);
        Append("On your computer, open WorkLink and choose Watch the employee.");
        Append("Address: the 100. address above. Code: " + _code + ".");
    }

    private void Append(string line)
    {
        Dispatcher.UIThread.Post(() =>
        {
            _log.Text = string.IsNullOrEmpty(_log.Text) ? line : _log.Text + Environment.NewLine + line;
            _log.CaretIndex = _log.Text?.Length ?? 0;
        });
    }

    private void ReadTailscale()
    {
        var address = "Open Tailscale on this computer and copy the address that starts with 100.";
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
                var found = process.StandardOutput.ReadToEnd()
                    .Split('\n', StringSplitOptions.RemoveEmptyEntries)
                    .Select(line => line.Trim())
                    .FirstOrDefault(line => line.StartsWith("100.", StringComparison.Ordinal));
                if (!string.IsNullOrWhiteSpace(found))
                {
                    address = found;
                }
            }
        }
        catch
        {
            // Tailscale may not be on the PATH yet.
        }
        Dispatcher.UIThread.Post(() =>
        {
            if (Content is ScrollViewer viewer && viewer.Content is StackPanel page)
            {
                foreach (var child in page.Children)
                {
                    if (child is TextBlock block && block.Name == "Address")
                    {
                        block.Text = address;
                    }
                }
            }
        });
    }

    private static TextBlock Label(string text) => new() { Text = text, FontSize = 16, TextWrapping = TextWrapping.Wrap };
}
