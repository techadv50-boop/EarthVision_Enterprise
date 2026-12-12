using Avalonia.Input;

namespace WorkLink.Tests;

public class LinkClockTests
{
    private static readonly DateTime Start = new(2026, 12, 9, 8, 0, 0, DateTimeKind.Utc);

    [Fact]
    public void TimeDoesNotCountBeforeTheEmployeeConnects()
    {
        var clock = new LinkClock();
        clock.StartSharing(Start);
        clock.Advance(Start.AddMinutes(2), 0);
        var snapshot = clock.Read(Start.AddMinutes(2), 0);
        Assert.True(snapshot.Sharing);
        Assert.False(snapshot.Connected);
        Assert.Equal(0, snapshot.ConnectedSeconds);
    }

    [Fact]
    public void TimeCountsOnlyWhileTheConnectionIsUp()
    {
        var clock = new LinkClock();
        clock.StartSharing(Start);
        clock.Beat(Start);
        clock.Advance(Start.AddSeconds(5), 0);
        clock.Beat(Start.AddSeconds(5));
        clock.Advance(Start.AddSeconds(40), 0);
        var snapshot = clock.Read(Start.AddSeconds(40), 0);
        Assert.False(snapshot.Connected);
        Assert.Equal(13, snapshot.ActiveSeconds);
        Assert.Equal(0, snapshot.IdleSeconds);
    }

    [Fact]
    public void IdleTimeCountsOnlyAfterThirtySecondsAndOnlyWhileConnected()
    {
        var clock = new LinkClock();
        clock.StartSharing(Start);
        clock.Beat(Start);
        clock.Advance(Start.AddSeconds(6), 0);
        clock.Beat(Start.AddSeconds(6));
        clock.Advance(Start.AddSeconds(10), 29);
        clock.Beat(Start.AddSeconds(10));
        clock.Advance(Start.AddSeconds(16), 30);
        var snapshot = clock.Read(Start.AddSeconds(16), 30);
        Assert.True(snapshot.Connected);
        Assert.Equal(10, snapshot.ActiveSeconds);
        Assert.Equal(6, snapshot.IdleSeconds);
        Assert.Equal(30, snapshot.IdleNowSeconds);
    }

    [Fact]
    public void StoppingSharingFreezesTheTimer()
    {
        var clock = new LinkClock();
        clock.StartSharing(Start);
        clock.Beat(Start);
        clock.Advance(Start.AddSeconds(4), 0);
        clock.StopSharing(Start.AddSeconds(4));
        clock.Advance(Start.AddMinutes(10), 0);
        var snapshot = clock.Read(Start.AddMinutes(10), 99);
        Assert.False(snapshot.Sharing);
        Assert.False(snapshot.Connected);
        Assert.Equal(4, snapshot.ConnectedSeconds);
        Assert.Equal(0, snapshot.IdleNowSeconds);
    }

    [Fact]
    public void ALaterConnectionAddsToTheSameTimer()
    {
        var clock = new LinkClock();
        clock.Restore(4_000, 1_000);
        clock.StartSharing(Start);
        clock.Beat(Start);
        clock.Advance(Start.AddSeconds(2), 0);
        var snapshot = clock.Read(Start.AddSeconds(2), 0);
        Assert.Equal(6, snapshot.ActiveSeconds);
        Assert.Equal(1, snapshot.IdleSeconds);
    }

    [Fact]
    public void LetterKeysMatchWindowsVirtualKeys()
    {
        Assert.Equal(0x41, KeyMap.ToVirtualKey(Key.A));
        Assert.Equal(0x5A, KeyMap.ToVirtualKey(Key.Z));
        Assert.Equal(0x30, KeyMap.ToVirtualKey(Key.D0));
        Assert.Equal(0x39, KeyMap.ToVirtualKey(Key.D9));
        Assert.Equal(0x70, KeyMap.ToVirtualKey(Key.F1));
        Assert.Equal(0x7B, KeyMap.ToVirtualKey(Key.F12));
        Assert.Equal(0x0D, KeyMap.ToVirtualKey(Key.Enter));
    }
}
