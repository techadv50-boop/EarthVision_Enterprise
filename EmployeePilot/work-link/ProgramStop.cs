using System.Diagnostics;

namespace WorkLink;

public static class ProgramStop
{
    public static IReadOnlyList<string> StopListed(SessionPolicy policy, bool connected)
    {
        var stopped = new List<string>();
        if (!OperatingSystem.IsWindows())
        {
            return stopped;
        }
        foreach (var process in Process.GetProcesses())
        {
            try
            {
                var name = process.ProcessName;
                if (!policy.MustStop(name, connected) || process.Id == Environment.ProcessId)
                {
                    continue;
                }
                process.Kill(entireProcessTree: true);
                stopped.Add(name);
            }
            catch
            {
                // A protected Windows process stays running.
            }
            finally
            {
                process.Dispose();
            }
        }
        return stopped;
    }
}
