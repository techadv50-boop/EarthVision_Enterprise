using System.Net.Sockets;

namespace WorkLink;

public static class GuardApp
{
    public static void Run()
    {
        using var mutex = new Mutex(true, @"Global\WorkLink.Guard", out var created);
        if (!created)
        {
            return;
        }
        Directory.CreateDirectory(WorkPaths.Root);
        var localToken = File.Exists(WorkPaths.LocalToken)
            ? File.ReadAllText(WorkPaths.LocalToken).Trim()
            : Guid.NewGuid().ToString("N");
        if (localToken.Length < 8)
        {
            localToken = Guid.NewGuid().ToString("N");
        }
        File.WriteAllText(WorkPaths.LocalToken, localToken);
        var policy = SessionStore.Load(WorkPaths.Session, out var activeMs, out var idleMs, out var date);
        var clock = new LinkClock();
        if (date == DateTime.Now.ToString("yyyy-MM-dd"))
        {
            clock.Restore(activeMs, idleMs);
        }
        if (policy.Armed)
        {
            clock.StartSharing(DateTime.UtcNow);
        }
        using var server = new GuardServer(policy, clock, localToken);
        try
        {
            server.Start();
        }
        catch (Exception ex)
        {
            TryLog(ex.Message);
            return;
        }
        var saved = DateTime.MinValue;
        var revived = DateTime.MinValue;
        while (true)
        {
            var now = DateTime.UtcNow;
            clock.Advance(now, 0);
            var view = server.View(0);
            if (view.ProgramsStopped)
            {
                ProgramStop.StopListed(policy, connected: false);
            }
            if (view.Armed && now - revived > TimeSpan.FromSeconds(15) && !DeskIsOpen())
            {
                Installer.RunTask(WorkPaths.DeskTask);
                revived = now;
            }
            if (now - saved > TimeSpan.FromSeconds(5))
            {
                try
                {
                    server.Save();
                    saved = now;
                }
                catch
                {
                    // The session file is saved on the next pass.
                }
            }
            Thread.Sleep(1000);
        }
    }

    private static bool DeskIsOpen()
    {
        try
        {
            using var client = new TcpClient();
            var connect = client.ConnectAsync("127.0.0.1", WorkPaths.DeskPort);
            return connect.Wait(400) && client.Connected;
        }
        catch
        {
            return false;
        }
    }

    private static void TryLog(string message)
    {
        try
        {
            File.AppendAllText(Path.Combine(WorkPaths.Root, "guard.log"), DateTime.Now.ToString("s") + " " + message + Environment.NewLine);
        }
        catch
        {
            // The guard cannot start until the port is free.
        }
    }
}
