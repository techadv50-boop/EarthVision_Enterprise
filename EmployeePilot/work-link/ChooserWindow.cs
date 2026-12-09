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
        var host = new Button { Content = "This is my computer", MinHeight = 52, FontSize = 18, HorizontalAlignment = HorizontalAlignment.Stretch };
        var view = new Button { Content = "I am the employee", MinHeight = 52, FontSize = 18, HorizontalAlignment = HorizontalAlignment.Stretch };
        host.Click += (_, _) => Open(AppMode.Host);
        view.Click += (_, _) => Open(AppMode.View);
        var page = new StackPanel { Margin = new Avalonia.Thickness(28), Spacing = 14 };
        page.Children.Add(new TextBlock { Text = "WorkLink", FontSize = 28, FontWeight = FontWeight.SemiBold });
        page.Children.Add(new TextBlock
        {
            Text = "The employee works on this computer through a small picture, so a slow connection stays usable. The timer runs on both screens only while the employee is connected. If the connection drops, both screens alarm. The employee cannot turn that alarm off.",
            TextWrapping = TextWrapping.Wrap,
            FontSize = 16
        });
        page.Children.Add(host);
        page.Children.Add(view);
        page.Children.Add(new TextBlock
        {
            Text = "Open this program on your computer and choose This is my computer. The employee opens the same program and chooses I am the employee. Do not use Remote Desktop for this session.",
            TextWrapping = TextWrapping.Wrap,
            FontSize = 16
        });
        return page;
    }

    private void Open(AppMode mode)
    {
        if (mode == AppMode.Host && !Program.IsAdmin())
        {
            Program.Relaunch("--host");
            Close();
            return;
        }
        if (Application.Current?.ApplicationLifetime is not IClassicDesktopStyleApplicationLifetime desktop)
        {
            return;
        }
        Window next = mode == AppMode.Host ? new HostWindow() : new ViewerWindow();
        desktop.MainWindow = next;
        next.Show();
        Close();
    }
}
