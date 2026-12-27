#ifndef SourceDir
  #define SourceDir "..\\release\\installer-payload"
#endif
#ifndef OutputDir
  #define OutputDir "..\\release"
#endif

#define ProductName "ProjectFlow"
#define ProductVersion GetFileVersion(SourceDir + "\\Runtime\\node.exe")
#define ProductPublisher "ProjectFlow"
#define ProductDescription "ProjectFlow Delivery Management System"

[Setup]
AppId={{B7D2F6B4-7B41-4A63-A44A-8D3E5B26C2C1}
AppName={#ProductName}
AppVersion={#ProductVersion}
AppPublisher={#ProductPublisher}
AppPublisherURL=https://ai-hobbiest.github.io/ProjectFlow/
DefaultDirName={autopf}\\ProjectFlow
DefaultGroupName=ProjectFlow
DisableProgramGroupPage=yes
OutputDir={#OutputDir}
OutputBaseFilename=ProjectFlow-Setup
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
PrivilegesRequired=admin
ArchitecturesInstallIn64BitMode=x64
UninstallDisplayName=ProjectFlow — Delivery Management System
Uninstallable=yes
CloseApplications=yes
RestartApplications=no
SetupLogging=yes
WizardResizable=yes
WizardSizePercent=110

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "Create a desktop shortcut"; GroupDescription: "Additional shortcuts:"; Flags: checkedonce

[Dirs]
Name: "{localappdata}\\ProjectFlow"; Flags: uninsneveruninstall
Name: "{localappdata}\\ProjectFlow\\Owner"; Flags: uninsneveruninstall
Name: "{localappdata}\\ProjectFlow\\data"; Flags: uninsneveruninstall

[Files]
Source: "{#SourceDir}\\App\\*"; DestDir: "{app}\\App"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#SourceDir}\\Runtime\\node.exe"; DestDir: "{app}\\Runtime"; Flags: ignoreversion
Source: "{#SourceDir}\\Start-ProjectFlow.cmd"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#SourceDir}\\ProjectFlow-FirstRun.cmd"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#SourceDir}\\VERSION.txt"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{group}\\ProjectFlow"; Filename: "{cmd}"; Parameters: "/c """"{app}\\ProjectFlow-FirstRun.cmd"""""; WorkingDir: "{app}"; IconFilename: "{sys}\\imageres.dll"; IconIndex: 15
Name: "{autodesktop}\\ProjectFlow"; Filename: "{cmd}"; Parameters: "/c """"{app}\\ProjectFlow-FirstRun.cmd"""""; WorkingDir: "{app}"; Tasks: desktopicon; IconFilename: "{sys}\\imageres.dll"; IconIndex: 15

[Run]
Filename: "{app}\\ProjectFlow-FirstRun.cmd"; Description: "Launch ProjectFlow"; Flags: postinstall nowait skipifsilent

[UninstallDelete]
; User data, Owner keys and SQLite databases are deliberately retained.
