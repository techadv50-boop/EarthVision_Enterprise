using Avalonia;
using Avalonia.Controls.ApplicationLifetimes;
using Avalonia.Styling;
using Avalonia.Themes.Fluent;

namespace WorkLink;

public class LinkApp : Application
{
    public override void Initialize()
    {
        Styles.Add(new FluentTheme());
        RequestedThemeVariant = ThemeVariant.Light;
    }

    public override void OnFrameworkInitializationCompleted()
    {
        if (ApplicationLifetime is IClassicDesktopStyleApplicationLifetime desktop)
        {
            desktop.MainWindow = Program.Mode switch
            {
                AppMode.Setup => new SetupWindow(),
                AppMode.Desk => new EmployeeDeskWindow(),
                AppMode.Watch => new WatchWindow(),
                AppMode.Host => new HostWindow(),
                AppMode.View => new ViewerWindow(),
                _ => new ChooserWindow()
            };
        }
        base.OnFrameworkInitializationCompleted();
    }
}
