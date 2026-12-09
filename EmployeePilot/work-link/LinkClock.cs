namespace WorkLink;

public readonly record struct TimerSnapshot(bool Sharing, bool Connected, int ActiveSeconds, int IdleSeconds, int IdleNowSeconds)
{
    public int ConnectedSeconds => ActiveSeconds + IdleSeconds;
}

public sealed class LinkClock
{
    public static readonly TimeSpan DropAfter = TimeSpan.FromSeconds(8);
    public const int IdleAfterSeconds = 30;

    private readonly object _gate = new();
    private bool _sharing;
    private bool _hasBeat;
    private DateTime _connectedUntil;
    private DateTime _linkFrom;
    private DateTime _cursor;
    private long _activeMs;
    private long _idleMs;

    public void Restore(long activeMs, long idleMs)
    {
        lock (_gate)
        {
            _activeMs = Math.Max(0, activeMs);
            _idleMs = Math.Max(0, idleMs);
        }
    }

    public void StartSharing(DateTime utc)
    {
        lock (_gate)
        {
            _sharing = true;
            _hasBeat = false;
            _connectedUntil = default;
            _linkFrom = default;
            _cursor = utc;
        }
    }

    public void StopSharing(DateTime utc)
    {
        lock (_gate)
        {
            CountUntil(utc, 0);
            _sharing = false;
            _hasBeat = false;
        }
    }

    public void Reset()
    {
        lock (_gate)
        {
            _activeMs = 0;
            _idleMs = 0;
        }
    }

    public void Beat(DateTime utc)
    {
        lock (_gate)
        {
            if (!_hasBeat || utc > _connectedUntil)
            {
                _linkFrom = utc;
            }
            _hasBeat = true;
            _connectedUntil = utc + DropAfter;
        }
    }

    public void Advance(DateTime utc, int inputIdleSeconds)
    {
        lock (_gate)
        {
            CountUntil(utc, inputIdleSeconds);
        }
    }

    public (long ActiveMs, long IdleMs) Banks()
    {
        lock (_gate)
        {
            return (_activeMs, _idleMs);
        }
    }

    public TimerSnapshot Read(DateTime utc, int inputIdleSeconds)
    {
        lock (_gate)
        {
            var connected = IsConnected(utc);
            return new TimerSnapshot(
                _sharing,
                connected,
                (int)(_activeMs / 1000),
                (int)(_idleMs / 1000),
                connected ? Math.Max(0, inputIdleSeconds) : 0);
        }
    }

    private void CountUntil(DateTime utc, int inputIdleSeconds)
    {
        if (!_sharing)
        {
            _cursor = utc;
            return;
        }
        if (_cursor == default)
        {
            _cursor = utc;
        }
        var from = _cursor;
        _cursor = utc;
        if (utc <= from || !_hasBeat)
        {
            return;
        }
        var overlapStart = from > _linkFrom ? from : _linkFrom;
        var overlapEnd = utc < _connectedUntil ? utc : _connectedUntil;
        if (overlapEnd <= overlapStart)
        {
            return;
        }
        var slice = (long)(overlapEnd - overlapStart).TotalMilliseconds;
        if (inputIdleSeconds >= IdleAfterSeconds)
        {
            _idleMs += slice;
        }
        else
        {
            _activeMs += slice;
        }
    }

    private bool IsConnected(DateTime utc) =>
        _sharing && _hasBeat && utc <= _connectedUntil;
}
