using System.Diagnostics;
using Avalonia.Controls;
using Avalonia.Layout;
using Avalonia.Media;
using Avalonia.Threading;

namespace WorkLink;

public class SetupWindow : Window
{
    private readonly TextBox _login = new() { Text = string.IsNullOrWhiteSpace(Environment.UserName) ? "employee1" : Environment.UserName, FontSize = 16 };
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
        Height = 640;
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
        var start = new Button
        {
            Content = "Start monitoring session",
            MinHeight = 56,
            HorizontalAlignment = HorizontalAlignment.Stretch,
            HorizontalContentAlignment = HorizontalAlignment.Center,
            FontSize = 18
        };
        start.Click += async (_, _) =>
        {
            start.IsEnabled = false;
            try
            {
                if (!int.TryParse(_hours.Text, out var hours))
                {
                    Append("Enter the work window as 6, 7, or 8.");
                    return;
                }
                var login = _login.Text ?? "";
                var programs = new List<string>();
                foreach (var box in _boxes)
                {
                    if (box.IsChecked == true && box.Tag is string name)
                    {
                        programs.Add(name);
                    }
                }
                await Task.Run(() => Install(login, hours, programs));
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
        page.Children.Add(new TextBlock
        {
            Text = "The employee works on this computer. There is no password on this screen. The administrator types the password on the administrator computer. The programs you tick run only while that computer is connected. If the connection drops, those programs stop. The employee cannot close this monitor.",
            TextWrapping = TextWrapping.Wrap,
            FontSize = 16
        });
        page.Children.Add(new TextBlock { Text = "Connection code  " + _code.Insert(3, " "), FontSize = 22, FontWeight = FontWeight.SemiBold });
        page.Children.Add(new TextBlock { Text = "Write this code down. You type it on your computer to watch this screen.", TextWrapping = TextWrapping.Wrap, FontSize = 16 });
        page.Children.Add(Label("Address of this computer"));
        page.Children.Add(new TextBlock { Name = "Address", Text = "Reading the Tailscale address...", FontSize = 18, TextWrapping = TextWrapping.Wrap });
        page.Children.Add(Label("Employee Windows login"));
        page.Children.Add(_login);
        page.Children.Add(Label("Work window in hours (6 to 8). The session ends only when the administrator enters the password on the administrator computer."));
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
        page.Children.Add(_log);
        return page;
    }

    private void Install(string login, int hours, List<string> programs)
    {
        if (Program.IsAdmin())
        {
            var policy = SessionPolicy.Prepare(_code, hours, programs);
            Installer.Install(login, policy, Append);
            Append("No password was saved here. On your computer, open Watch the employee, type your password, and click Start session.");
            Append("Address: the 100. address above. Code: " + _code + ".");
            return;
        }
        var path = SetupInstall.WriteRequest(login, _code, hours, programs);
        Program.Relaunch("--setup-install \"" + path + "\"");
        Append("Windows is asking for approval. The person at this computer clicks Yes. There is no password to type.");
        var result = path + ".result";
        for (var i = 0; i < 120 && !File.Exists(result); i++)
        {
            Thread.Sleep(500);
        }
        if (!File.Exists(result))
        {
            Append("The Windows approval was not completed. Click Start monitoring session again.");
            return;
        }
        var text = File.ReadAllText(result);
        try
        {
            File.Delete(result);
        }
        catch
        {
            // The result has already been shown.
        }
        foreach (var line in text.Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries))
        {
            Append(line);
        }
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
