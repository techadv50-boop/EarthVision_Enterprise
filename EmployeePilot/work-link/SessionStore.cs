using System.Text.Json;

namespace WorkLink;

public static class SessionStore
{
    private static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
        WriteIndented = true
    };

    public static void Save(string path, SessionPolicy policy, long activeMs, long idleMs, string date)
    {
        var folder = Path.GetDirectoryName(path);
        if (!string.IsNullOrWhiteSpace(folder))
        {
            Directory.CreateDirectory(folder);
        }
        var stored = policy.Export();
        var file = new SessionFile(stored.Armed, stored.Hours, stored.Code, stored.PasswordHash, stored.PasswordSalt, stored.Programs, activeMs, idleMs, date);
        var temp = path + ".tmp";
        File.WriteAllText(temp, JsonSerializer.Serialize(file, Json));
        File.Move(temp, path, true);
    }

    public static SessionPolicy Load(string path, out long activeMs, out long idleMs, out string date)
    {
        activeMs = 0;
        idleMs = 0;
        date = "";
        if (!File.Exists(path))
        {
            return SessionPolicy.Unset();
        }
        try
        {
            var file = JsonSerializer.Deserialize<SessionFile>(File.ReadAllText(path), Json);
            if (file is null)
            {
                return SessionPolicy.Unset();
            }
            activeMs = Math.Max(0, file.ActiveMs);
            idleMs = Math.Max(0, file.IdleMs);
            date = file.Date ?? "";
            return SessionPolicy.FromStored(new StoredSession(file.Armed, file.Hours, file.Code ?? "", file.PasswordHash ?? "", file.PasswordSalt ?? "", file.Programs ?? Array.Empty<string>()));
        }
        catch (JsonException)
        {
            return SessionPolicy.Unset();
        }
    }

    private sealed record SessionFile(
        bool Armed,
        int Hours,
        string? Code,
        string? PasswordHash,
        string? PasswordSalt,
        string[]? Programs,
        long ActiveMs,
        long IdleMs,
        string? Date);
}
