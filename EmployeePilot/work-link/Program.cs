using System.Diagnostics;
using System.Security.Principal;
using Avalonia;

namespace WorkLink;

public static class Program
{
    [STAThread]
    public static void Main(string[] args)
    {
        try
        {
            if (Has(args, "--guard"))
            {
                GuardApp.Run();
                return;
            }
            var setupFile = ValueAfter(args, "--setup-install");
            if (setupFile is not null)
            {
                if (!IsAdmin())
                {
                    Relaunch("--setup-install \"" + setupFile + "\"");
                    return;
                }
                SetupInstall.Run(setupFile);
                return;
            }
            if (Has(args, "--host") && !IsAdmin())
            {
                Relaunch("--host");
                return;
            }
            Mode = Has(args, "--setup") ? AppMode.Setup
                : Has(args, "--desk") ? AppMode.Desk
                : Has(args, "--watch") ? AppMode.Watch
                : Has(args, "--host") ? AppMode.Host
                : Has(args, "--view") ? AppMode.View
                : SessionIsArmed() ? AppMode.Desk
                : AppMode.Choose;
            BuildAvaloniaApp().StartWithClassicDesktopLifetime(args);
        }
        catch (Exception ex)
        {
            TryShow(ex.Message);
        }
    }

    public static AppMode Mode { get; private set; } = AppMode.Choose;

    public static AppBuilder BuildAvaloniaApp() =>
        AppBuilder.Configure<LinkApp>()
            .UsePlatformDetect()
            .WithInterFont()
            .LogToTrace();

    private static bool SessionIsArmed()
    {
        try
        {
            if (!File.Exists(WorkPaths.Session))
            {
                return false;
            }
            return SessionStore.Load(WorkPaths.Session, out _, out _, out _).Armed;
        }
        catch
        {
            return false;
        }
    }

    public static bool IsAdmin()
    {
        if (!OperatingSystem.IsWindows())
        {
            return false;
        }
        using var identity = WindowsIdentity.GetCurrent();
        return new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator);
    }

    public static void Relaunch(string arguments)
    {
        var exe = Environment.ProcessPath;
        if (string.IsNullOrWhiteSpace(exe))
        {
            TryShow("WorkLink could not find its own program file.");
            return;
        }
        try
        {
            Process.Start(new ProcessStartInfo(exe)
            {
                UseShellExecute = true,
                Verb = "runas",
                Arguments = arguments
            });
        }
        catch
        {
            TryShow("Administrator approval is required on this computer so the employee can connect.");
        }
    }

    private static void TryShow(string message)
    {
        try
        {
            if (OperatingSystem.IsWindows())
            {
                Process.Start(new ProcessStartInfo("cmd.exe", "/c echo " + message + " & pause")
                {
                    UseShellExecute = true
                });
            }
        }
        catch
        {
            // The window could not be shown.
        }
    }

    private static bool Has(string[] args, string flag) =>
        args.Any(arg => string.Equals(arg, flag, StringComparison.OrdinalIgnoreCase));

    private static string? ValueAfter(string[] args, string flag)
    {
        for (var i = 0; i < args.Length; i++)
        {
            if (string.Equals(args[i], flag, StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
            {
                return args[i + 1].Trim('"');
            }
        }
        return null;
    }
}

public enum AppMode
{
    Choose,
    Host,
    View,
    Setup,
    Desk,
    Watch
}
