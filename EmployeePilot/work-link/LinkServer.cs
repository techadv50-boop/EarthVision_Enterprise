using System.Net;
using System.Text;
using System.Text.Json;

namespace WorkLink;

public sealed class LinkServer : IDisposable
{
    public const int Port = 8788;

    private static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true
    };

    private readonly LinkClock _clock;
    private readonly string _code;
    private readonly object _gate = new();
    private HttpListener? _listener;
    private string _token = "";

    public LinkServer(LinkClock clock, string code)
    {
        _clock = clock;
        _code = code;
    }

    public void Start()
    {
        var listener = new HttpListener();
        listener.Prefixes.Add($"http://+:{Port}/");
        listener.Start();
        _listener = listener;
        var thread = new Thread(() => Listen(listener))
        {
            IsBackground = true,
            Name = "WorkLink"
        };
        thread.Start();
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
            if (path.Equals("/join", StringComparison.OrdinalIgnoreCase) && context.Request.HttpMethod == "POST")
            {
                Join(context);
                return;
            }
            if (!Authorized(context))
            {
                context.Response.StatusCode = 401;
                context.Response.Close();
                return;
            }
            var now = DateTime.UtcNow;
            _clock.Beat(now);
            if (path.Equals("/timer", StringComparison.OrdinalIgnoreCase))
            {
                WriteJson(context, _clock.Read(now, RemoteDesktop.InputIdleSeconds()));
                return;
            }
            if (path.Equals("/frame.jpg", StringComparison.OrdinalIgnoreCase))
            {
                var frame = RemoteDesktop.Capture();
                if (frame is null)
                {
                    context.Response.StatusCode = 503;
                    context.Response.Close();
                    return;
                }
                context.Response.ContentType = "image/jpeg";
                context.Response.Headers["Cache-Control"] = "no-store";
                context.Response.ContentLength64 = frame.Value.Jpeg.Length;
                context.Response.OutputStream.Write(frame.Value.Jpeg, 0, frame.Value.Jpeg.Length);
                context.Response.Close();
                return;
            }
            if (path.Equals("/input", StringComparison.OrdinalIgnoreCase) && context.Request.HttpMethod == "POST")
            {
                using var reader = new StreamReader(context.Request.InputStream, context.Request.ContentEncoding);
                var body = reader.ReadToEnd();
                var input = JsonSerializer.Deserialize<InputMessage>(body, Json);
                if (input is not null && _clock.Read(now, 0).Sharing)
                {
                    RemoteDesktop.ApplyInput(input.Kind, input.X, input.Y, input.Button, input.Delta, input.Vk, input.Down);
                }
                context.Response.StatusCode = 204;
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
                // The employee program requests the next picture.
            }
        }
    }

    private void Join(HttpListenerContext context)
    {
        using var reader = new StreamReader(context.Request.InputStream, context.Request.ContentEncoding);
        var body = reader.ReadToEnd();
        JoinMessage? join = null;
        try
        {
            join = JsonSerializer.Deserialize<JoinMessage>(body, Json);
        }
        catch (JsonException)
        {
            join = null;
        }
        var entered = new string((join?.Code ?? "").Where(char.IsDigit).ToArray());
        if (!SameCode(entered, _code))
        {
            Thread.Sleep(1000);
            context.Response.StatusCode = 403;
            context.Response.Close();
            return;
        }
        var token = Guid.NewGuid().ToString("N");
        lock (_gate)
        {
            _token = token;
        }
        WriteJson(context, new JoinResult(token));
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
        lock (_gate)
        {
            return token.Length > 0 && token == _token;
        }
    }

    private static bool SameCode(string entered, string expected)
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

    private static void WriteJson(HttpListenerContext context, object body)
    {
        var bytes = JsonSerializer.SerializeToUtf8Bytes(body, Json);
        context.Response.ContentType = "application/json";
        context.Response.ContentLength64 = bytes.Length;
        context.Response.OutputStream.Write(bytes, 0, bytes.Length);
        context.Response.Close();
    }

    private sealed record JoinMessage(string? Code);
    private sealed record JoinResult(string Token);
    private sealed record InputMessage(string Kind, double X, double Y, string? Button, int Delta, int Vk, bool Down);
}
