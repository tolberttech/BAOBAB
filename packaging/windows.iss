; Built by scripts/package.mjs, which passes Version, Stage and Out. It installs for one person, without administrator rights.
[Setup]
AppId={{6B0E7C52-3A0B-4F0E-9C5E-8D1B5A7E4C21}
AppName=Baobab Studio
AppVersion={#Version}
AppPublisher=Baobab Studio
AppPublisherURL=https://github.com/tolberttech/BAOBAB
DefaultDirName={localappdata}\Programs\Baobab Studio
DefaultGroupName=Baobab Studio
DisableProgramGroupPage=yes
DisableDirPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.17763
OutputDir={#Out}
OutputBaseFilename=BaobabStudio-{#Version}-windows-x64
SetupIconFile=icon.ico
UninstallDisplayIcon={app}\Baobab Studio.exe
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
CloseApplications=no

[Languages]
Name: "en"; MessagesFile: "compiler:Default.isl"
Name: "fr"; MessagesFile: "compiler:Languages\French.isl"
Name: "pt"; MessagesFile: "compiler:Languages\Portuguese.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"

[InstallDelete]
; Files of the version before must not stay beside the new ones.
Type: filesandordirs; Name: "{app}\app"
Type: filesandordirs; Name: "{app}\node"

[Files]
Source: "{#Stage}\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion

[Icons]
Name: "{group}\Baobab Studio"; Filename: "{app}\Baobab Studio.exe"
Name: "{userdesktop}\Baobab Studio"; Filename: "{app}\Baobab Studio.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\Baobab Studio.exe"; Description: "{cm:LaunchProgram,Baobab Studio}"; Flags: nowait postinstall skipifsilent

[UninstallRun]
Filename: "{app}\Baobab Studio.exe"; Parameters: "--quit"; RunOnceId: "Quit"; Flags: runhidden

[Code]
function PrepareToInstall(var NeedsRestart: Boolean): String;
var Code: Integer;
begin
  Result := '';
  if FileExists(ExpandConstant('{app}\Baobab Studio.exe')) then
    Exec(ExpandConstant('{app}\Baobab Studio.exe'), '--quit', '', SW_HIDE, ewWaitUntilTerminated, Code);
end;
