using Avalonia;
using Avalonia.Controls;
using Avalonia.Controls.ApplicationLifetimes;
using Avalonia.Layout;
using Avalonia.Media;

namespace WorkLink;

public class ChooserWindow : Window
{
    public ChooserWindow()
    {
        Title = "WorkLink";
        Width = 720;
        Height = 520;
        MinWidth = 640;
        WindowStartupLocation = WindowStartupLocation.CenterScreen;
        Background = new SolidColorBrush(Color.Parse("#F3F6F4"));
        Content = Build();
    }

    private Control Build()
    {
        var setup = new Button { Content = "Set up this employee computer", MinHeight = 52, FontSize = 18, HorizontalAlignment = HorizontalAlignment.Stretch };
        var watch = new Button { Content = "Watch the employee", MinHeight = 52, FontSize = 18, HorizontalAlignment = HorizontalAlignment.Stretch };
        setup.Click += (_, _) => Open(AppMode.Setup);
        watch.Click += (_, _) => Open(AppMode.Watch);
        var page = new StackPanel { Margin = new Avalonia.Thickness(28), Spacing = 14 };
        page.Children.Add(new TextBlock { Text = "WorkLink", FontSize = 28, FontWeight = FontWeight.SemiBold });
        page.Children.Add(new TextBlock
        {
            Text = "The employee works on their own computer. You choose Word, Excel, PDF, Chrome, Mendeley, or any other program. Those programs run only while your screen is connected. If the connection drops, they stop. The employee cannot close the monitor or delete it. Only your password ends the session. The timer counts only while the connection is up.",
            TextWrapping = TextWrapping.Wrap,
            FontSize = 16
        });
        page.Children.Add(setup);
        page.Children.Add(watch);
        page.Children.Add(new TextBlock
        {
            Text = "On the employee computer, choose Set up this employee computer and approve the administrator prompt. On your computer, choose Watch the employee. Tailscale must be connected on both. The employee account must not be an administrator.",
            TextWrapping = TextWrapping.Wrap,
            FontSize = 16
        });
        return page;
    }

    private void Open(AppMode mode)
    {
        if (mode == AppMode.Setup && !Program.IsAdmin())
        {
            Program.Relaunch("--setup");
            Close();
            return;
        }
        if (Application.Current?.ApplicationLifetime is not IClassicDesktopStyleApplicationLifetime desktop)
        {
            return;
        }
        Window next = mode == AppMode.Setup ? new SetupWindow() : new WatchWindow();
        desktop.MainWindow = next;
        next.Show();
        Close();
    }
}
