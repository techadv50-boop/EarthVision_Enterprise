using System.Diagnostics;
using System.Security;

namespace WorkLink;

public static class Installer
{
    public static void Install(string employeeLogin, SessionPolicy policy, Action<string> log)
    {
        if (!OperatingSystem.IsWindows())
        {
            throw new InvalidOperationException("This setup runs on the employee Windows computer.");
        }
        if (string.IsNullOrWhiteSpace(employeeLogin))
        {
            throw new InvalidOperationException("Enter the employee Windows login.");
        }
        Directory.CreateDirectory(WorkPaths.Root);
        var source = Environment.ProcessPath;
        if (string.IsNullOrWhiteSpace(source))
        {
            throw new InvalidOperationException("WorkLink could not find its own program file.");
        }
        StopRunningCopies();
        if (!string.Equals(Path.GetFullPath(source), Path.GetFullPath(WorkPaths.Exe), StringComparison.OrdinalIgnoreCase))
        {
            CopyProgram(source, log);
        }
        SessionStore.Save(WorkPaths.Session, policy, 0, 0, DateTime.Now.ToString("yyyy-MM-dd"));
        File.WriteAllText(WorkPaths.LocalToken, Guid.NewGuid().ToString("N"));
        LockFolder(log);
        AllowPort(log);
        WriteTask(WorkPaths.GuardTask, GuardXml(WorkPaths.Exe));
        WriteTask(WorkPaths.DeskTask, DeskXml(WorkPaths.Exe, employeeLogin.Trim()));
        log("The monitor starts at startup and again when " + employeeLogin.Trim() + " signs in.");
        RunTask(WorkPaths.GuardTask);
        RunTask(WorkPaths.DeskTask);
        log("The monitor is installed. Your password is not on this computer.");
        log("On your computer, open Watch the employee, type your password, and click Start session.");
        log("The employee account must not be an administrator. An administrator can always remove a Windows program.");
    }

    public static void RunTask(string name)
    {
        Run(Tool("schtasks.exe"), "/Run", "/TN", name);
    }

    private static void StopRunningCopies()
    {
        Run(Tool("schtasks.exe"), "/End", "/TN", WorkPaths.GuardTask);
        Run(Tool("schtasks.exe"), "/End", "/TN", WorkPaths.DeskTask);
        foreach (var process in Process.GetProcessesByName("WorkLink"))
        {
            try
            {
                if (process.Id != Environment.ProcessId)
                {
                    process.Kill(entireProcessTree: true);
                }
            }
            catch
            {
                // A copy that already exited can be replaced.
            }
            finally
            {
                process.Dispose();
            }
        }
        Thread.Sleep(800);
    }

    private static void CopyProgram(string source, Action<string> log)
    {
        for (var attempt = 0; attempt < 4; attempt++)
        {
            OpenFolder();
            StopRunningCopies();
            try
            {
                if (File.Exists(WorkPaths.Exe))
                {
                    var previous = Path.Combine(WorkPaths.Root, "WorkLink." + Environment.TickCount64 + ".old");
                    File.Move(WorkPaths.Exe, previous);
                }
                File.Copy(source, WorkPaths.Exe, true);
                log("Copied the program to " + WorkPaths.Exe);
                return;
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                // The file is still open. The next pass closes it and tries again.
            }
        }
        throw new InvalidOperationException("Access to the path '" + WorkPaths.Exe + "' is denied.");
    }

    private static void OpenFolder()
    {
        Run(Tool("takeown.exe"), "/F", WorkPaths.Root, "/A", "/R", "/D", "Y");
        Run(Tool("icacls.exe"), WorkPaths.Root, "/reset", "/T");
        Run(Tool("icacls.exe"), WorkPaths.Root, "/grant", "Administrators:(OI)(CI)F", "/T");
    }

    private static void LockFolder(Action<string> log)
    {
        var icacls = Tool("icacls.exe");
        Run(icacls, WorkPaths.Root, "/inheritance:r");
        Run(icacls, WorkPaths.Root, "/grant:r", "SYSTEM:(OI)(CI)F");
        Run(icacls, WorkPaths.Root, "/grant:r", "Administrators:(OI)(CI)F");
        Run(icacls, WorkPaths.Root, "/grant:r", "Users:(OI)(CI)RX");
        Run(icacls, WorkPaths.Root, "/grant", "SYSTEM:(OI)(CI)F", "/T");
        Run(icacls, WorkPaths.Root, "/grant", "Administrators:(OI)(CI)F", "/T");
        Run(icacls, WorkPaths.Root, "/grant", "Users:(OI)(CI)RX", "/T");
        log("The employee can run the monitor. The employee cannot delete it or change the session.");
    }

    private static void AllowPort(Action<string> log)
    {
        Run(Tool("netsh.exe"), "http", "add", "urlacl", "url=http://+:8788/", "user=Everyone");
        Run(Tool("netsh.exe"), "advfirewall", "firewall", "add", "rule", "name=WorkLink", "dir=in", "action=allow", "protocol=TCP", "localport=8788", "profile=any");
        log("The watch connection uses port 8788 on Tailscale. Do not open that port on the router.");
    }

    private static void WriteTask(string name, string xml)
    {
        var path = Path.Combine(WorkPaths.Root, name.Replace(' ', '-') + ".xml");
        File.WriteAllText(path, xml, System.Text.Encoding.Unicode);
        var result = Run(Tool("schtasks.exe"), "/Create", "/TN", name, "/XML", path, "/F");
        if (result != 0)
        {
            throw new InvalidOperationException("Windows could not create the task " + name + ".");
        }
    }

    private static string GuardXml(string exe) => TaskXml(
        "S-1-5-18",
        null,
        "HighestAvailable",
        exe,
        "--guard",
        "<BootTrigger><Enabled>true</Enabled></BootTrigger>",
        "PT0S");

    private static string DeskXml(string exe, string login) => TaskXml(
        Environment.MachineName + "\\" + login,
        "InteractiveToken",
        "LeastPrivilege",
        exe,
        "--desk",
        "<LogonTrigger><Enabled>true</Enabled><Delay>PT15S</Delay></LogonTrigger>",
        "PT0S");

    private static string TaskXml(string userId, string? logonType, string runLevel, string command, string arguments, string triggers, string limit)
    {
        var logon = logonType is null ? "" : "<LogonType>" + logonType + "</LogonType>";
        return $"""
<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <Triggers>
    {triggers}
  </Triggers>
  <Principals>
    <Principal>
      <UserId>{SecurityElement.Escape(userId)}</UserId>
      {logon}
      <RunLevel>{runLevel}</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <ExecutionTimeLimit>{limit}</ExecutionTimeLimit>
    <RestartOnFailure><Interval>PT1M</Interval><Count>999</Count></RestartOnFailure>
  </Settings>
  <Actions>
    <Exec>
      <Command>{SecurityElement.Escape(command)}</Command>
      <Arguments>{SecurityElement.Escape(arguments)}</Arguments>
    </Exec>
  </Actions>
</Task>
""";
    }

    private static int Run(string file, params string[] args)
    {
        try
        {
            var process = Process.Start(new ProcessStartInfo(file, string.Join(" ", args.Select(Quote)))
            {
                UseShellExecute = false,
                CreateNoWindow = true
            });
            if (process is null)
            {
                return 1;
            }
            process.WaitForExit(30000);
            return process.ExitCode;
        }
        catch
        {
            return 1;
        }
    }

    private static string Tool(string name) => Path.Combine(Environment.SystemDirectory, name);

    private static string Quote(string value) => value.Contains(' ') ? "\"" + value + "\"" : value;
}
