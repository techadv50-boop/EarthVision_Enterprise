namespace WorkLink;

public static class WorkPaths
{
    public static string Root => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "WorkLink");
    public static string Exe => Path.Combine(Root, "WorkLink.exe");
    public static string Session => Path.Combine(Root, "session.json");
    public static string LocalToken => Path.Combine(Root, "local.token");
    public const string GuardTask = "WorkLink Guard";
    public const string DeskTask = "WorkLink Desk";
    public const int DeskPort = 8789;
}
