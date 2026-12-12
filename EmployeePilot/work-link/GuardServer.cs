using System.Net;
using System.Text;
using System.Text.Json;

namespace WorkLink;

public sealed class GuardView
{
    public bool Armed { get; set; }
    public bool Sharing { get; set; }
    public bool Connected { get; set; }
    public bool ProgramsStopped { get; set; }
    public int ActiveSeconds { get; set; }
    public int IdleSeconds { get; set; }
    public int IdleNowSeconds { get; set; }
    public int Hours { get; set; }
    public string[] Programs { get; set; } = Array.Empty<string>();
    public string Code { get; set; } = "";
}

public sealed class GuardServer : IDisposable
{
    private static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true
    };

    private readonly SessionPolicy _policy;
    private readonly LinkClock _clock;
    private readonly string _localToken;
    private readonly object _frameGate = new();
    private readonly object _tokenGate = new();
    private HttpListener? _listener;
    private byte[]? _frame;
    private string _watchToken = "";

    public GuardServer(SessionPolicy policy, LinkClock clock, string localToken)
    {
        _policy = policy;
        _clock = clock;
        _localToken = localToken;
    }

    public void Start()
    {
        var listener = new HttpListener();
        listener.Prefixes.Add($"http://+:{LinkServer.Port}/");
        listener.Start();
        _listener = listener;
        var thread = new Thread(() => Listen(listener))
        {
            IsBackground = true,
            Name = "WorkLink guard"
        };
        thread.Start();
    }

    public void Save()
    {
        var (active, idle) = _clock.Banks();
        SessionStore.Save(WorkPaths.Session, _policy, active, idle, DateTime.Now.ToString("yyyy-MM-dd"));
    }

    public GuardView View(int idleNow)
    {
        var now = DateTime.UtcNow;
        var snapshot = _clock.Read(now, idleNow);
        var armed = _policy.Armed;
        var connected = armed && snapshot.Connected;
        return new GuardView
        {
            Armed = armed,
            Sharing = armed,
            Connected = connected,
            ProgramsStopped = armed && !connected,
            ActiveSeconds = snapshot.ActiveSeconds,
            IdleSeconds = snapshot.IdleSeconds,
            IdleNowSeconds = connected ? snapshot.IdleNowSeconds : 0,
            Hours = _policy.Hours,
            Programs = _policy.Programs.ToArray(),
            Code = _policy.Code
        };
    }

    public void Dispose()
    {
        try
        {
            _listener?.Stop();
            _listener?.Close();
        }
        catch
        {
            // The listen thread ends when the listener stops.
        }
    }

    private void Listen(HttpListener listener)
    {
        while (listener.IsListening)
        {
            HttpListenerContext context;
            try
            {
                context = listener.GetContext();
            }
            catch
            {
                return;
            }
            ThreadPool.QueueUserWorkItem(_ => Serve(context));
        }
    }

    private void Serve(HttpListenerContext context)
    {
        try
        {
            var path = context.Request.Url?.AbsolutePath ?? "/";
            var local = IsLocal(context);
            if (path.Equals("/publish", StringComparison.OrdinalIgnoreCase) && context.Request.HttpMethod == "POST")
            {
                Publish(context, local);
                return;
            }
            if (path.Equals("/join", StringComparison.OrdinalIgnoreCase) && context.Request.HttpMethod == "POST")
            {
                Join(context);
                return;
            }
            if (path.Equals("/end", StringComparison.OrdinalIgnoreCase) && context.Request.HttpMethod == "POST")
            {
                End(context);
                return;
            }
            if (path.Equals("/start", StringComparison.OrdinalIgnoreCase) && context.Request.HttpMethod == "POST")
            {
                StartSession(context);
                return;
            }
            if (path.Equals("/timer", StringComparison.OrdinalIgnoreCase) && (local || Authorized(context)))
            {
                if (!local)
                {
                    _clock.Beat(DateTime.UtcNow);
                }
                WriteJson(context, View(0));
                return;
            }
            if (path.Equals("/frame.jpg", StringComparison.OrdinalIgnoreCase) && Authorized(context))
            {
                _clock.Beat(DateTime.UtcNow);
                byte[]? frame;
                lock (_frameGate)
                {
                    frame = _frame;
                }
                if (frame is null)
                {
                    context.Response.StatusCode = 503;
                    context.Response.Close();
                    return;
                }
                context.Response.ContentType = "image/jpeg";
                context.Response.Headers["Cache-Control"] = "no-store";
                context.Response.ContentLength64 = frame.Length;
                context.Response.OutputStream.Write(frame, 0, frame.Length);
                context.Response.Close();
                return;
            }
            context.Response.StatusCode = 404;
            context.Response.Close();
        }
        catch
        {
            try
            {
                context.Response.Abort();
            }
            catch
            {
                // The next request replaces this one.
            }
        }
    }

    private void Publish(HttpListenerContext context, bool local)
    {
        var header = context.Request.Headers["X-WorkLink-Local"] ?? "";
        if (!local || !string.Equals(header, _localToken, StringComparison.Ordinal))
        {
            context.Response.StatusCode = 401;
            context.Response.Close();
            return;
        }
        using var memory = new MemoryStream();
        context.Request.InputStream.CopyTo(memory);
        if (memory.Length is > 0 and < 2_000_000)
        {
            lock (_frameGate)
            {
                _frame = memory.ToArray();
            }
        }
        context.Response.StatusCode = 204;
        context.Response.Close();
    }

    private void Join(HttpListenerContext context)
    {
        var body = Read<JoinMessage>(context);
        var entered = new string((body?.Code ?? "").Where(char.IsDigit).ToArray());
        if (!_policy.Armed)
        {
            context.Response.StatusCode = 409;
            WriteText(context, "The monitoring session has not been started.");
            return;
        }
        if (!Same(entered, _policy.Code))
        {
            Thread.Sleep(1000);
            context.Response.StatusCode = 403;
            context.Response.Close();
            return;
        }
        var token = Guid.NewGuid().ToString("N");
        lock (_tokenGate)
        {
            _watchToken = token;
        }
        _clock.Beat(DateTime.UtcNow);
        WriteJson(context, new JoinResult(token));
    }

    private void End(HttpListenerContext context)
    {
        var body = Read<PasswordMessage>(context);
        if (!_policy.TryEnd(body?.Password ?? ""))
        {
            Thread.Sleep(1000);
            context.Response.StatusCode = 403;
            context.Response.Close();
            return;
        }
        _clock.StopSharing(DateTime.UtcNow);
        Save();
        context.Response.StatusCode = 204;
        context.Response.Close();
    }

    private void StartSession(HttpListenerContext context)
    {
        var body = Read<PasswordMessage>(context);
        if (!_policy.HasPassword)
        {
            if (IsLocal(context))
            {
                context.Response.StatusCode = 403;
                WriteText(context, "Type the password on the administrator computer.");
                return;
            }
            var entered = new string((body?.Code ?? "").Where(char.IsDigit).ToArray());
            if (!Same(entered, _policy.Code) || !_policy.TrySetPassword(body?.Password ?? ""))
            {
                Thread.Sleep(1000);
                context.Response.StatusCode = 403;
                context.Response.Close();
                return;
            }
            _clock.StartSharing(DateTime.UtcNow);
            Save();
            context.Response.StatusCode = 204;
            context.Response.Close();
            return;
        }
        var was = _policy.Armed;
        if (!_policy.TryArm(body?.Password ?? ""))
        {
            Thread.Sleep(1000);
            context.Response.StatusCode = 403;
            context.Response.Close();
            return;
        }
        if (!was)
        {
            _clock.StartSharing(DateTime.UtcNow);
        }
        Save();
        context.Response.StatusCode = 204;
        context.Response.Close();
    }

    private bool Authorized(HttpListenerContext context)
    {
        var header = context.Request.Headers["Authorization"] ?? "";
        const string prefix = "Bearer ";
        if (!header.StartsWith(prefix, StringComparison.Ordinal))
        {
            return false;
        }
        var token = header[prefix.Length..].Trim();
        lock (_tokenGate)
        {
            return token.Length > 0 && token == _watchToken;
        }
    }

    private static bool IsLocal(HttpListenerContext context)
    {
        var address = context.Request.RemoteEndPoint?.Address;
        return address is not null && IPAddress.IsLoopback(address);
    }

    private static bool Same(string entered, string expected)
    {
        if (entered.Length != expected.Length)
        {
            return false;
        }
        var diff = 0;
        for (var i = 0; i < entered.Length; i++)
        {
            diff |= entered[i] ^ expected[i];
        }
        return diff == 0;
    }

    private static T? Read<T>(HttpListenerContext context)
    {
        using var reader = new StreamReader(context.Request.InputStream, context.Request.ContentEncoding);
        try
        {
            return JsonSerializer.Deserialize<T>(reader.ReadToEnd(), Json);
        }
        catch (JsonException)
        {
            return default;
        }
    }

    private static void WriteJson(HttpListenerContext context, object body)
    {
        var bytes = JsonSerializer.SerializeToUtf8Bytes(body, Json);
        context.Response.ContentType = "application/json";
        context.Response.ContentLength64 = bytes.Length;
        context.Response.OutputStream.Write(bytes, 0, bytes.Length);
        context.Response.Close();
    }

    private static void WriteText(HttpListenerContext context, string message)
    {
        var bytes = Encoding.UTF8.GetBytes(message);
        context.Response.ContentType = "text/plain";
        context.Response.ContentLength64 = bytes.Length;
        context.Response.OutputStream.Write(bytes, 0, bytes.Length);
        context.Response.Close();
    }

    private sealed record JoinMessage(string? Code);
    private sealed record JoinResult(string Token);
    private sealed record PasswordMessage(string? Password, string? Code);
}
