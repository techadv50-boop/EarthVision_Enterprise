namespace WorkLink.Tests;

public class SessionPolicyTests
{
    [Fact]
    public void ListedProgramsStopOnlyWhileArmedAndDisconnected()
    {
        var policy = SessionPolicy.Create("work-pass", "123456", 8, new[] { "WINWORD.EXE", "chrome", "AcroRd32.exe", "Mendeley.exe" });
        Assert.True(policy.MustStop("WINWORD", connected: false));
        Assert.True(policy.MustStop("chrome.exe", connected: false));
        Assert.True(policy.MustStop("AcroRd32", connected: false));
        Assert.True(policy.MustStop("Mendeley", connected: false));
        Assert.False(policy.MustStop("notepad", connected: false));
        Assert.False(policy.MustStop("WINWORD", connected: true));
    }

    [Fact]
    public void EndingRequiresTheAdministratorPassword()
    {
        var policy = SessionPolicy.Create("work-pass", "123456", 7, new[] { "EXCEL.EXE" });
        Assert.False(policy.TryEnd("wrong"));
        Assert.True(policy.MustStop("EXCEL", connected: false));
        Assert.True(policy.TryEnd("work-pass"));
        Assert.False(policy.Armed);
        Assert.False(policy.MustStop("EXCEL", connected: false));
    }

    [Fact]
    public void ARestartKeepsTheSessionArmed()
    {
        var folder = Path.Combine(Path.GetTempPath(), "worklink-test-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(folder);
        try
        {
            var path = Path.Combine(folder, "session.json");
            var policy = SessionPolicy.Create("work-pass", "654321", 6, new[] { "POWERPNT.EXE", "explorer.exe" });
            SessionStore.Save(path, policy, 5_000, 1_000, "2026-12-12");
            var loaded = SessionStore.Load(path, out var active, out var idle, out var date);
            Assert.True(loaded.Armed);
            Assert.Equal(6, loaded.Hours);
            Assert.Equal("654321", loaded.Code);
            Assert.Equal(5_000, active);
            Assert.Equal(1_000, idle);
            Assert.Equal("2026-12-12", date);
            Assert.True(loaded.MustStop("POWERPNT", connected: false));
            Assert.False(loaded.MustStop("explorer", connected: false));
            Assert.False(loaded.TryEnd("nope"));
            Assert.True(loaded.Armed);
            Assert.True(loaded.TryArm("work-pass"));
        }
        finally
        {
            Directory.Delete(folder, true);
        }
    }

    [Fact]
    public void TheEmployeeCannotCloseWhileTheSessionIsOn()
    {
        Assert.False(SessionPolicy.EmployeeMayClose(sessionArmed: true));
        Assert.True(SessionPolicy.EmployeeMayClose(sessionArmed: false));
        var policy = SessionPolicy.Create("work-pass", "123456", 8, new[] { "WINWORD.EXE" });
        Assert.False(SessionPolicy.EmployeeMayClose(policy.Armed));
        Assert.True(policy.MustStop("WINWORD", connected: false));
        Assert.False(policy.MustStop("WINWORD", connected: true));
        Assert.False(SessionPolicy.EmployeeMayClose(policy.Armed));
    }

    [Fact]
    public void ThePasswordIsSetFromTheAdministratorComputer()
    {
        var policy = SessionPolicy.Prepare("229909", 8, new[] { "WINWORD.EXE" });
        Assert.False(policy.HasPassword);
        Assert.False(policy.Armed);
        Assert.False(policy.MustStop("WINWORD", connected: false));
        Assert.False(policy.TryEnd("secret-pass"));
        Assert.True(policy.TrySetPassword("secret-pass"));
        Assert.True(policy.HasPassword);
        Assert.True(policy.Armed);
        Assert.False(policy.TrySetPassword("another-pass"));
        Assert.True(policy.MustStop("WINWORD", connected: false));
        Assert.True(policy.TryEnd("secret-pass"));
        Assert.False(policy.Armed);
    }

    [Fact]
    public void TheWorkWindowMustBeSixToEightHours()
    {
        Assert.Throws<InvalidOperationException>(() => SessionPolicy.Create("work-pass", "123456", 5, new[] { "WINWORD.EXE" }));
        Assert.Throws<InvalidOperationException>(() => SessionPolicy.Create("work-pass", "123456", 9, new[] { "WINWORD.EXE" }));
    }
}
