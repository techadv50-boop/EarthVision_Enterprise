using System.Security.Cryptography;

namespace WorkLink;

public sealed class SessionPolicy
{
    public const int MinHours = 6;
    public const int MaxHours = 8;

    private static readonly HashSet<string> NeverStop = new(StringComparer.OrdinalIgnoreCase)
    {
        "csrss", "dwm", "explorer", "fontdrvhost", "idle", "lsass", "services",
        "sihost", "smss", "svchost", "system", "wininit", "winlogon", "worklink"
    };

    private readonly object _gate = new();
    private bool _armed;
    private int _hours = MaxHours;
    private string _code = "";
    private string _hash = "";
    private string _salt = "";
    private List<string> _programs = new();

    public static IReadOnlyList<(string Name, string Label)> Suggested { get; } = new (string, string)[]
    {
        ("WINWORD.EXE", "Word"),
        ("EXCEL.EXE", "Excel"),
        ("POWERPNT.EXE", "PowerPoint"),
        ("chrome.exe", "Chrome"),
        ("msedge.exe", "Edge"),
        ("AcroRd32.exe", "Adobe Reader"),
        ("Acrobat.exe", "Adobe Acrobat"),
        ("Mendeley.exe", "Mendeley"),
        ("MendeleyDesktop.exe", "Mendeley Desktop")
    };

    public static SessionPolicy Unset() => new();

    public static SessionPolicy Create(string password, string code, int hours, IReadOnlyList<string> programs)
    {
        if (string.IsNullOrWhiteSpace(password) || password.Trim().Length < 4)
        {
            throw new InvalidOperationException("Use an administrator password of at least 4 characters.");
        }
        if (hours is < MinHours or > MaxHours)
        {
            throw new InvalidOperationException("The work window must be from 6 to 8 hours.");
        }
        var kept = Clean(programs);
        if (kept.Count == 0)
        {
            throw new InvalidOperationException("Choose at least one program.");
        }
        var salt = RandomNumberGenerator.GetBytes(16);
        var policy = new SessionPolicy
        {
            _armed = true,
            _hours = hours,
            _code = Digits(code),
            _salt = Convert.ToBase64String(salt),
            _hash = Hash(password.Trim(), salt),
            _programs = kept
        };
        if (policy._code.Length != 6)
        {
            throw new InvalidOperationException("The connection code must be 6 digits.");
        }
        return policy;
    }

    public static SessionPolicy Prepare(string code, int hours, IReadOnlyList<string> programs)
    {
        if (hours is < MinHours or > MaxHours)
        {
            throw new InvalidOperationException("The work window must be from 6 to 8 hours.");
        }
        var kept = Clean(programs);
        if (kept.Count == 0)
        {
            throw new InvalidOperationException("Choose at least one program.");
        }
        var policy = new SessionPolicy
        {
            _armed = false,
            _hours = hours,
            _code = Digits(code),
            _programs = kept
        };
        if (policy._code.Length != 6)
        {
            throw new InvalidOperationException("The connection code must be 6 digits.");
        }
        return policy;
    }

    public static SessionPolicy FromStored(StoredSession stored)
    {
        return new SessionPolicy
        {
            _armed = stored.Armed,
            _hours = stored.Hours is < MinHours or > MaxHours ? MaxHours : stored.Hours,
            _code = Digits(stored.Code),
            _hash = stored.PasswordHash ?? "",
            _salt = stored.PasswordSalt ?? "",
            _programs = Clean(stored.Programs ?? Array.Empty<string>())
        };
    }

    public bool Armed
    {
        get { lock (_gate) return _armed; }
    }

    public int Hours
    {
        get { lock (_gate) return _hours; }
    }

    public string Code
    {
        get { lock (_gate) return _code; }
    }

    public IReadOnlyList<string> Programs
    {
        get { lock (_gate) return _programs.ToArray(); }
    }

    public static bool EmployeeMayClose(bool sessionArmed) => !sessionArmed;

    public bool MustStop(string processName, bool connected)
    {
        lock (_gate)
        {
            if (!_armed || connected)
            {
                return false;
            }
            var key = Key(processName);
            if (key.Length == 0 || NeverStop.Contains(key))
            {
                return false;
            }
            return _programs.Any(program => Key(program) == key);
        }
    }

    public bool Matches(string password)
    {
        lock (_gate)
        {
            return MatchesLocked(password);
        }
    }

    public bool HasPassword
    {
        get { lock (_gate) return _hash.Length > 0 && _salt.Length > 0; }
    }

    public bool TrySetPassword(string password)
    {
        lock (_gate)
        {
            if (_hash.Length > 0 || _salt.Length > 0 || _programs.Count == 0)
            {
                return false;
            }
            if (string.IsNullOrWhiteSpace(password) || password.Trim().Length < 4)
            {
                return false;
            }
            var salt = RandomNumberGenerator.GetBytes(16);
            _salt = Convert.ToBase64String(salt);
            _hash = Hash(password.Trim(), salt);
            _armed = true;
            return true;
        }
    }

    public bool TryArm(string password)
    {
        lock (_gate)
        {
            if (!MatchesLocked(password) || _programs.Count == 0)
            {
                return false;
            }
            _armed = true;
            return true;
        }
    }

    public bool TryEnd(string password)
    {
        lock (_gate)
        {
            if (!MatchesLocked(password))
            {
                return false;
            }
            _armed = false;
            return true;
        }
    }

    public StoredSession Export()
    {
        lock (_gate)
        {
            return new StoredSession(_armed, _hours, _code, _hash, _salt, _programs.ToArray());
        }
    }

    private bool MatchesLocked(string password)
    {
        if (_hash.Length == 0 || _salt.Length == 0 || string.IsNullOrWhiteSpace(password))
        {
            return false;
        }
        try
        {
            var salt = Convert.FromBase64String(_salt);
            var actual = Convert.FromBase64String(_hash);
            var check = Convert.FromBase64String(Hash(password.Trim(), salt));
            return CryptographicOperations.FixedTimeEquals(actual, check);
        }
        catch (FormatException)
        {
            return false;
        }
    }

    private static List<string> Clean(IReadOnlyList<string> programs)
    {
        var kept = new List<string>();
        foreach (var program in programs)
        {
            var key = Key(program);
            if (key.Length == 0 || NeverStop.Contains(key))
            {
                continue;
            }
            var file = key + ".exe";
            if (!kept.Contains(file, StringComparer.OrdinalIgnoreCase))
            {
                kept.Add(file);
            }
        }
        return kept;
    }

    public static string Key(string name)
    {
        var file = Path.GetFileName(name.Trim());
        if (file.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
        {
            file = file[..^4];
        }
        return file;
    }

    private static string Digits(string? code) => new((code ?? "").Where(char.IsDigit).ToArray());

    private static string Hash(string password, byte[] salt) =>
        Convert.ToBase64String(Rfc2898DeriveBytes.Pbkdf2(password, salt, 100_000, HashAlgorithmName.SHA256, 32));
}

public sealed record StoredSession(bool Armed, int Hours, string Code, string PasswordHash, string PasswordSalt, string[] Programs);
