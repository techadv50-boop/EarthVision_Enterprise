using System.Text.Json;

namespace WorkLink;

public static class SetupInstall
{
    private static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true
    };

    public static string WriteRequest(string login, string code, int hours, IReadOnlyList<string> programs)
    {
        var path = Path.Combine(Path.GetTempPath(), "worklink-setup-" + Guid.NewGuid().ToString("N") + ".json");
        File.WriteAllText(path, JsonSerializer.Serialize(new SetupRequest(login, code, hours, programs.ToArray()), Json));
        return path;
    }

    public static void Run(string path)
    {
        var result = path + ".result";
        var lines = new List<string>();
        try
        {
            var body = JsonSerializer.Deserialize<SetupRequest>(File.ReadAllText(path), Json);
            if (body is null || body.Programs is null)
            {
                lines.Add("The setup file could not be read.");
                return;
            }
            var policy = SessionPolicy.Prepare(body.Code, body.Hours, body.Programs);
            Installer.Install(body.Login, policy, lines.Add);
        }
        catch (Exception ex)
        {
            lines.Add(ex.Message);
        }
        finally
        {
            try
            {
                File.WriteAllText(result, string.Join(Environment.NewLine, lines) + Environment.NewLine);
            }
            catch
            {
                // The setup window reports a missing result.
            }
            try
            {
                File.Delete(path);
            }
            catch
            {
                // The request file is removed on the next setup.
            }
        }
    }
}

public sealed record SetupRequest(string Login, string Code, int Hours, string[] Programs);
