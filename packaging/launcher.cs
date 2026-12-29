// The small Windows program behind the icon. It starts Baobab Studio without a black window.
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
[assembly: AssemblyTitle("Baobab Studio")]
[assembly: AssemblyProduct("Baobab Studio")]
static class Launcher {
  [STAThread]
  static int Main(string[] args) {
    string here = AppDomain.CurrentDomain.BaseDirectory;
    bool quit = args.Length > 0 && args[0] == "--quit";
    ProcessStartInfo start = new ProcessStartInfo(Path.Combine(here, @"node\node.exe"),
      "--disable-warning=ExperimentalWarning \"" + Path.Combine(here, @"app\apps\server\src\desktop.ts") + "\"" + (quit ? " --quit" : ""));
    start.UseShellExecute = false;
    start.CreateNoWindow = true;
    using (Process process = Process.Start(start)) {
      if (!quit) return 0;
      process.WaitForExit(20000);
      return 0;
    }
  }
}
