; Packs a finished app image into a per-user installer. Run it through scripts\build-installer.ps1, which checks the
; inputs and hands them over; nothing is picked up from the working directory.
; The data directory belongs to the app: this script never creates, reads, migrates or removes it.

#ifndef AppVersion
  #error Pass /DAppVersion. scripts\build-installer.ps1 does this.
#endif
#ifndef ImageDir
  #error Pass /DImageDir. scripts\build-installer.ps1 does this.
#endif
#ifndef StageDir
  #error Pass /DStageDir. scripts\build-installer.ps1 does this.
#endif

; scripts\test-installer.ps1 overrides the next five: its runs stay apart from a real install, and it can make the
; process query fail. Never change the real AppGuid: it is how Windows and later installers recognise the installed app.
#ifndef AppGuid
  #define AppGuid "A4E73DBE-917A-4832-8CE6-0A9F0753A3CF"
#endif
#ifndef LibraryParent
  #define LibraryParent "{localappdata}"
#endif
#ifndef AppDisplayName
  #define AppDisplayName "Amairo"
#endif
#ifndef LegacyDisplayName
  #define LegacyDisplayName "插画档案"
#endif
; The Evergreen Runtime's client ID, from Microsoft's distribution guide.
#ifndef WebView2Key
  #define WebView2Key "Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
#endif
#ifndef ProcessClass
  #define ProcessClass "Win32_Process"
#endif

#define AppIdKey "{" + AppGuid + "}"
; Every release puts it on its shortcuts (see [Icons]); RemoveLegacyShortcuts tells the product's own shortcuts by it.
#define AppUserModelID "IllustrationArchive"

[Setup]
AppId={#"{" + AppIdKey}
AppName={#AppDisplayName}
AppVersion={#AppVersion}
AppPublisher=yuutara
VersionInfoVersion={#AppVersion}
UninstallDisplayName={#AppDisplayName}
UninstallDisplayIcon={app}\IllustrationArchive.exe
SetupIconFile=..\icon\app.ico
OutputBaseFilename=IllustrationArchive-Setup-{#AppVersion}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
ShowLanguageDialog=no
SetupLogging=yes
; Per-user: %LOCALAPPDATA%\Programs, registered under HKCU, no elevation offered.
PrivilegesRequired=lowest
DefaultDirName={autopf}\IllustrationArchive
DisableProgramGroupPage=yes
ArchitecturesAllowed=x64os
ArchitecturesInstallIn64BitMode=x64os
MinVersion=10.0
; The app has no window Setup could close and no named mutex: PrepareToInstall and InitializeUninstall below stop
; while it runs, and nothing is forced closed or left to replace at the next restart.
CloseApplications=no
RestartApplications=no
; The CDS archive remembers each jar's UTC timestamp, so a local-time conversion would invalidate it.
TimeStampsInUTC=yes

[Languages]
Name: "chinesesimplified"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"

[CustomMessages]
AppRunning=Amairo 正在运行。%n%n请在通知区域（托盘）的图标上右键选择“退出”，窗口和图标都消失后再重试。
AppStateUnknown=无法确认 Amairo 是否正在运行，为避免损坏程序文件，已停止操作。%n%n请确认它已退出后重试；仍然失败时，请重新启动电脑后再试。
OlderThanInstalled=当前已安装 %1，不能用较低的版本 %2 覆盖。%n%n如需回退，请先卸载当前版本。图库数据不会被删除，但旧版程序可能打不开已升级的图库。
InstalledVersionUnknown=无法识别已安装的版本（%1）。%n%n请先卸载现有版本，再运行安装程序。图库数据不会被删除。
DirOverlapsData=不能安装到这个位置，它与图库数据目录重叠：%n%n%1%n%n请选择其他文件夹。
WebView2Needed=Amairo 的窗口需要 Microsoft Edge WebView2 运行环境，这台电脑还没有安装。%n%n接下来会联网从微软下载并安装。是否继续？
WebView2Declined=没有安装 Microsoft Edge WebView2 运行环境，Amairo 的程序文件未作改动。
WebView2Installing=正在下载并安装 Microsoft Edge WebView2 运行环境…
WebView2Failed=Microsoft Edge WebView2 运行环境没有装好（代码 %1），Amairo 的程序文件未作改动。%n%n这一步需要联网，请检查网络后重试。
FilesNotReplaced=有 %1 个程序文件没有写入成功，安装没有完成。%n%n第一个是：%2%n%n请确认 Amairo 已退出，然后重新运行安装程序。图库数据不受影响。
StaleFilesLeft=有 %1 个旧版程序文件没能删除。它们不影响使用，卸载时会一并清理。
FinishedFailedHeading=安装没有完成
FinishedFailedText=部分程序文件没有写入成功。请确认 Amairo 已退出，然后重新运行安装程序。图库数据不受影响。

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[Files]
; ignoreversion: the jars carry one fixed timestamp and the runtime's files can keep their version between builds, so
; Setup's "keep the newer file" comparison must not decide.
Source: "{#ImageDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
; Unpacked on demand, see EnsureWebView2 and RecordInstalledFiles.
Source: "{#StageDir}\MicrosoftEdgeWebview2Setup.exe"; Flags: dontcopy
Source: "{#StageDir}\install-manifest.txt"; Flags: dontcopy

[Icons]
; The ID is the one DesktopLauncher gives its window, so a pinned shortcut and the running app share a taskbar button.
; ShouldWriteShortcut leaves a shortcut of the same name alone unless an earlier install of this folder made it.
Name: "{autoprograms}\{#AppDisplayName}"; Filename: "{app}\IllustrationArchive.exe"; AppUserModelID: "{#AppUserModelID}"; Check: ShouldWriteShortcut('{autoprograms}')
Name: "{autodesktop}\{#AppDisplayName}"; Filename: "{app}\IllustrationArchive.exe"; AppUserModelID: "{#AppUserModelID}"; Tasks: desktopicon; Check: ShouldWriteShortcut('{autodesktop}')

; Releases before 1.0 created shortcuts under the old display name. RemoveLegacyShortcuts in [Code] removes them on
; upgrade, never by name alone: the user may own a shortcut with that name.

[Run]
Filename: "{app}\IllustrationArchive.exe"; Description: "{cm:LaunchProgram,{#AppDisplayName}}"; Flags: nowait postinstall skipifsilent unchecked; Check: FilesInstalled

[UninstallDelete]
; Written by the [Code] below, so the uninstall log does not know it.
Type: files; Name: "{app}\install-manifest.txt"

[Code]
const
  ProcessName = 'IllustrationArchive.exe';
  ManifestName = 'install-manifest.txt';
  BootstrapperName = 'MicrosoftEdgeWebview2Setup.exe';
  UninstallKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\{#AppIdKey}_is1';
  { A manifest line is a SHA-256 in hex, two spaces, and a path relative to the install folder. }
  ManifestDigestLength = 64;
  ManifestPathStart = 67;
  FilesNotInstalledExitCode = 9;

var
  { Stays False until every installed file has been checked, so no path can end in a false success. }
  InstallVerified: Boolean;
  { Where the registration found at start says the earlier install is, or empty when there was none to trust. Read
    before Setup rewrites that registration. }
  PreviousAppDir: String;

function IsSilent: Boolean;
begin
  if IsUninstaller then
    Result := UninstallSilent
  else
    Result := WizardSilent;
end;

{ Returns False when it cannot tell, which must never read as "not running". This looks at the process, so a window
  hidden in the tray counts the same as a visible one, and the same app in another folder does not count. }
function FindRunningApp(const ExePath: String; var Running: Boolean): Boolean;
var
  Locator, Service, Processes, Process, Path: Variant;
  I: Integer;
  Value: String;
begin
  Result := False;
  Running := False;
  try
    Locator := CreateOleObject('WbemScripting.SWbemLocator');
    Service := Locator.ConnectServer('.', 'root\CIMV2');
    Processes := Service.ExecQuery('SELECT ExecutablePath FROM {#ProcessClass} WHERE Name = ''' + ProcessName + '''');
    for I := 0 to Processes.Count - 1 do begin
      Process := Processes.ItemIndex(I);
      Path := Process.ExecutablePath;
      { Windows hides the path of another user's process; that one could be running from this folder. }
      if VarIsNull(Path) then
        Exit;
      Value := Path;
      if Value = '' then
        Exit;
      if CompareText(Value, ExePath) = 0 then
        Running := True;
    end;
    Result := True;
  except
    Log('Could not list processes: ' + GetExceptionMessage);
  end;
end;

{ Returns what stops the operation, or an empty string once nothing does. }
function WaitForAppExit(const InstallDir: String): String;
var
  Running: Boolean;
begin
  repeat
    if not FindRunningApp(AddBackslash(InstallDir) + ProcessName, Running) then
      Result := CustomMessage('AppStateUnknown')
    else if Running then
      Result := CustomMessage('AppRunning')
    else
      Result := '';
  until (Result = '') or IsSilent or (MsgBox(Result, mbError, MB_RETRYCANCEL) <> IDRETRY);
end;

{ Installs are recognised by HKCU alone because this installer never installs for all users.
  StrToVersion compares each part as a number, so 1.10 is newer than 1.9. }
function InitializeSetup: Boolean;
var
  Installed, Location: String;
  InstalledVersion, ThisVersion: Int64;
begin
  Result := True;
  if not RegQueryStringValue(HKCU, UninstallKey, 'DisplayVersion', Installed) then
    Exit;
  if not (StrToVersion(Installed, InstalledVersion) and StrToVersion('{#AppVersion}', ThisVersion)) then begin
    SuppressibleMsgBox(FmtMessage(CustomMessage('InstalledVersionUnknown'), [Installed]), mbCriticalError, MB_OK, IDOK);
    Result := False;
  end else if ComparePackedVersion(ThisVersion, InstalledVersion) < 0 then begin
    SuppressibleMsgBox(FmtMessage(CustomMessage('OlderThanInstalled'), [Installed, '{#AppVersion}']), mbCriticalError, MB_OK, IDOK);
    Result := False;
  end else if RegQueryStringValue(HKCU, UninstallKey, 'InstallLocation', Location) then
    PreviousAppDir := Trim(Location);
end;

function PathAttributes(Name: String): LongWord;
  external 'GetFileAttributesW@kernel32.dll stdcall';
function OpenPath(Name: String; Access, Share: LongWord; Security: NativeUInt;
  Creation, Flags: LongWord; Template: THandle): THandle;
  external 'CreateFileW@kernel32.dll stdcall';
function FinalPath(Handle: THandle; Buffer: String; Size, Flags: LongWord): LongWord;
  external 'GetFinalPathNameByHandleW@kernel32.dll stdcall';
function ClosePath(Handle: THandle): Boolean;
  external 'CloseHandle@kernel32.dll stdcall';

{ Open with zero access and backup semantics so directories need no read access to their contents. }
function RealPath(const Name: String): String;
var
  Handle: THandle;
  Size, Error: LongWord;
  Parent, Base: String;
begin
  Result := '';
  Handle := OpenPath(Name, 0, 7, 0, 3, $02000000, 0);
  if Handle = THandle(-1) then begin
    Error := DLLGetLastError;
    if (Error <> 2) and (Error <> 3) then Exit;
    Parent := ExtractFileDir(Name);
    if (Parent = '') or (Parent = Name) then Exit;
    Base := RealPath(Parent);
    if Base <> '' then Result := AddBackslash(Base) + ExtractFileName(Name);
    Exit;
  end;
  try
    SetLength(Base, 32768);
    Size := FinalPath(Handle, Base, Length(Base), 0);
    if (Size = 0) or (Size >= LongWord(Length(Base))) then Exit;
    SetLength(Base, Size);
    if CompareText(Copy(Base, 1, 8), '\\?\UNC\') = 0 then
      Result := '\\' + Copy(Base, 9, Length(Base))
    else if Copy(Base, 1, 4) = '\\?\' then
      Result := Copy(Base, 5, Length(Base))
    else Result := Base;
  finally
    ClosePath(Handle);
  end;
end;

function DirKey(const Dir: String): String;
begin
  Result := AnsiLowerCase(AddBackslash(ExpandFileName(Dir)));
end;

{ The folders DesktopServer.defaultHome() can resolve to. Equal, inside or around one of them all count: the app's
  files and the library must be able to go away independently of each other. }
function OverlappingDataDir(const InstallDir: String): String;
var
  DataDirs: array[0..2] of String;
  I: Integer;
  Target, Data: String;
begin
  Result := '';
  DataDirs[0] := ExpandConstant('{#LibraryParent}\IllustrationArchive');
  DataDirs[1] := ExpandConstant('{#LibraryParent}\IllustrationArchivePoC');
  DataDirs[2] := GetEnv('ILLUSTRATION_ARCHIVE_DESKTOP_HOME');
  Target := RealPath(ExpandFileName(InstallDir));
  if Target = '' then begin
    Result := InstallDir;
    Exit;
  end;
  Target := DirKey(Target);
  for I := 0 to 2 do begin
    if DataDirs[I] = '' then
      Continue;
    Data := DirKey(DataDirs[I]);
    if (Pos(Data, DirKey(InstallDir)) = 1) or (Pos(DirKey(InstallDir), Data) = 1) then begin
      Result := DataDirs[I];
      Exit;
    end;
    Data := RealPath(ExpandFileName(DataDirs[I]));
    if Data = '' then begin
      Result := DataDirs[I];
      Exit;
    end;
    Data := DirKey(Data);
    if (Pos(Data, Target) = 1) or (Pos(Target, Data) = 1) then begin
      Result := DataDirs[I];
      Exit;
    end;
  end;
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  Data: String;
begin
  Result := True;
  if (CurPageID = wpSelectDir) and not WizardSilent then begin
    Data := OverlappingDataDir(WizardDirValue);
    if Data <> '' then begin
      MsgBox(FmtMessage(CustomMessage('DirOverlapsData'), [Data]), mbError, MB_OK);
      Result := False;
    end;
  end;
end;

{ An installed Edge browser does not count, and neither does a pv of 0.0.0.0, which Microsoft's guide says to treat as
  not installed. Machine-wide runtimes register in the 32-bit view even on 64-bit Windows. }
function RuntimeRegisteredIn(const RootKey: Integer): Boolean;
var
  Value: String;
  Version: Int64;
begin
  Result := RegQueryStringValue(RootKey, '{#WebView2Key}', 'pv', Value)
    and StrToVersion(Value, Version) and (Version <> 0);
end;

function HasWebView2: Boolean;
begin
  Result := RuntimeRegisteredIn(HKLM32) or RuntimeRegisteredIn(HKCU);
end;

{ Runs before any app file changes, so a failure leaves an existing install exactly as it was. The registry decides the
  outcome, not the exit code: the system-wide updater may finish the job for the bootstrapper. }
function EnsureWebView2: String;
var
  Bootstrapper: String;
  Code: Integer;
begin
  Result := '';
  if HasWebView2 then
    Exit;
  if not WizardSilent and (MsgBox(CustomMessage('WebView2Needed'), mbConfirmation, MB_OKCANCEL) <> IDOK) then begin
    Result := CustomMessage('WebView2Declined');
    Exit;
  end;
  WizardForm.PreparingLabel.Caption := CustomMessage('WebView2Installing');
  WizardForm.PreparingLabel.Visible := True;
  ExtractTemporaryFile(BootstrapperName);
  Bootstrapper := ExpandConstant('{tmp}\') + BootstrapperName;
  repeat
    Exec(Bootstrapper, '/silent /install', '', SW_HIDE, ewWaitUntilTerminated, Code);
    Log('WebView2 bootstrapper finished with code ' + IntToStr(Code));
    if HasWebView2 then begin
      Result := '';
      Exit;
    end;
    Result := FmtMessage(CustomMessage('WebView2Failed'), [IntToStr(Code)]);
  until WizardSilent or (MsgBox(Result, mbError, MB_RETRYCANCEL) <> IDRETRY);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  InstallDir, Data: String;
begin
  InstallDir := ExpandConstant('{app}');
  Data := OverlappingDataDir(InstallDir);
  if Data <> '' then begin
    Result := FmtMessage(CustomMessage('DirOverlapsData'), [Data]);
    Exit;
  end;
  Result := WaitForAppExit(InstallDir);
  if Result = '' then
    Result := EnsureWebView2;
  { Installing the runtime can take minutes, plenty of time to open the app again. }
  if Result = '' then
    Result := WaitForAppExit(InstallDir);
end;

function ManifestPath(const Line: String): String;
begin
  Result := Copy(Line, ManifestPathStart, Length(Line));
end;

{ Setup's dialog for a file it cannot replace offers to skip it and then still reports success, so what decides is the
  bytes that landed. Exceptions from this event are not fatal to Setup, which is why the outcome is a value. }
function CheckInstalledFiles(const InstallDir: String; var Manifest: TArrayOfString; var FirstBad: String): Integer;
var
  I: Integer;
  Digest: String;
begin
  Result := 0;
  for I := 0 to GetArrayLength(Manifest) - 1 do begin
    try
      Digest := GetSHA256OfFile(InstallDir + ManifestPath(Manifest[I]));
    except
      Digest := '';
    end;
    if CompareText(Digest, Copy(Manifest[I], 1, ManifestDigestLength)) <> 0 then begin
      if Result = 0 then
        FirstBad := ManifestPath(Manifest[I]);
      Log('Not installed as built: ' + ManifestPath(Manifest[I]));
      Result := Result + 1;
    end;
  end;
end;

{ The manifest in the install folder is the user's to edit, so a line reaching outside that folder is ignored. }
function IsInsideInstallDir(const Path: String): Boolean;
begin
  Result := (Path <> '') and (Path[1] <> '\') and (Path[1] <> '/') and (Pos(':', Path) = 0) and (Pos('..', Path) = 0);
end;

function SafeStalePath(const InstallDir, Candidate: String): Boolean;
var
  Root, Item, Parent, Actual, ActualRoot: String;
  Attr: LongWord;
begin
  Result := False;
  Root := RemoveBackslashUnlessRoot(ExpandFileName(InstallDir));
  Item := ExpandFileName(Candidate);
  if Pos(DirKey(Root), DirKey(Item)) <> 1 then Exit;
  if CompareText(Item, Root) = 0 then Exit;
  ActualRoot := RealPath(Root);
  Actual := RealPath(Item);
  if (ActualRoot = '') or (Actual = '') then Exit;
  if (Pos(DirKey(ActualRoot), DirKey(Actual)) <> 1) or (DirKey(ActualRoot) = DirKey(Actual)) then Exit;
  while True do begin
    Attr := PathAttributes(Item);
    if (Attr = $FFFFFFFF) or ((Attr and $0400) <> 0) then Exit;
    if CompareText(Item, Root) = 0 then Break;
    Parent := ExtractFileDir(Item);
    if Parent = Item then Exit;
    Item := Parent;
  end;
  Result := True;
end;

{ Only files an earlier installer recorded go, never a folder's whole contents. The uninstall log keeps these entries
  too, so a file that cannot be deleted now still goes on uninstall. }
procedure RemoveStaleFiles(const InstallDir: String; var Previous, Current: TArrayOfString);
var
  Keep: TStringList;
  I, Left: Integer;
  Path, Dir: String;
begin
  Left := 0;
  Keep := TStringList.Create;
  try
    for I := 0 to GetArrayLength(Current) - 1 do
      Keep.Add(ManifestPath(Current[I]));
    for I := 0 to GetArrayLength(Previous) - 1 do begin
      Path := ManifestPath(Previous[I]);
      if (Keep.IndexOf(Path) >= 0) or not IsInsideInstallDir(Path) or not FileExists(InstallDir + Path) then
        Continue;
      if not SafeStalePath(InstallDir, InstallDir + Path) then begin
        Log('Skipped unsafe old file: ' + Path);
        Continue;
      end;
      if DeleteFile(InstallDir + Path) then begin
        Log('Removed old file: ' + Path);
        Dir := ExtractFileDir(InstallDir + Path);
        while CompareText(AddBackslash(Dir), InstallDir) <> 0 do begin
          if not SafeStalePath(InstallDir, Dir) then begin
            Log('Skipped unsafe old directory: ' + Dir);
            Break;
          end;
          if not RemoveDir(Dir) then Break;
          Dir := ExtractFileDir(Dir);
        end;
      end else begin
        Log('Could not remove old file: ' + Path);
        Left := Left + 1;
      end;
    end;
  finally
    Keep.Free;
  end;
  if Left > 0 then
    SuppressibleMsgBox(FmtMessage(CustomMessage('StaleFilesLeft'), [IntToStr(Left)]), mbInformation, MB_OK, IDOK);
end;

{ The manifest in the install folder describes the last install that fully landed. A failed upgrade leaves the older
  one in place, so running the installer again still knows which old files to remove. }
function RecordInstalledFiles: Boolean;
var
  InstallDir, Built, Recorded, FirstBad: String;
  Current, Previous: TArrayOfString;
  BadCount: Integer;
begin
  InstallDir := AddBackslash(ExpandConstant('{app}'));
  Recorded := InstallDir + ManifestName;
  ExtractTemporaryFile(ManifestName);
  Built := ExpandConstant('{tmp}\') + ManifestName;
  Result := LoadStringsFromFile(Built, Current) and (GetArrayLength(Current) > 0);
  if not Result then begin
    Log('The embedded manifest could not be read.');
    Exit;
  end;
  BadCount := CheckInstalledFiles(InstallDir, Current, FirstBad);
  if BadCount > 0 then begin
    SuppressibleMsgBox(FmtMessage(CustomMessage('FilesNotReplaced'), [IntToStr(BadCount), FirstBad]), mbCriticalError, MB_OK, IDOK);
    Result := False;
    Exit;
  end;
  if FileExists(Recorded) and LoadStringsFromFile(Recorded, Previous) then
    RemoveStaleFiles(InstallDir, Previous, Current);
  Result := CopyFile(Built, Recorded, False);
end;

{ Only a full path on a drive or a share: anything else would be read against Setup's working folder. }
function IsAbsolutePath(const Path: String): Boolean;
begin
  Result := ((Length(Path) >= 3) and (Path[2] = ':') and (Path[3] = '\')) or (Copy(Path, 1, 2) = '\\');
end;

{ Compares where both paths really lead, so case, short names and links in between do not decide. False whenever
  either one cannot be resolved. }
function SamePath(const Left, Right: String): Boolean;
var
  A, B: String;
begin
  Result := False;
  if not (IsAbsolutePath(Left) and IsAbsolutePath(Right)) then Exit;
  A := RealPath(RemoveBackslashUnlessRoot(ExpandFileName(Left)));
  B := RealPath(RemoveBackslashUnlessRoot(ExpandFileName(Right)));
  Result := (A <> '') and (B <> '') and (AnsiLowerCase(A) = AnsiLowerCase(B));
end;

{ Both objects are used through late-bound IDispatch, so nothing here depends on Setup being 32 or 64 bit.
  CreateShortcut only loads the file; nothing is written unless Save is called. A file it cannot read comes back with
  an empty target. The AppUserModelID is the shell property the shortcut stores, read through the folder item;
  a shortcut without one gives an empty value. Any failure, from either object, leaves Result False. }
function ReadShortcut(const Link: String; var Target, Arguments, Hotkey, AppId: String): Boolean;
var
  Shell, Shortcut, Folder, Item, Value: Variant;
begin
  Result := False;
  Target := '';
  Arguments := '';
  Hotkey := '';
  AppId := '';
  try
    Shell := CreateOleObject('WScript.Shell');
    Shortcut := Shell.CreateShortcut(Link);
    Target := Shortcut.TargetPath;
    Arguments := Shortcut.Arguments;
    Hotkey := Shortcut.Hotkey;
    Hotkey := Trim(Hotkey);
    Shell := CreateOleObject('Shell.Application');
    Folder := Shell.NameSpace(ExtractFileDir(Link));
    Item := Folder.ParseName(ExtractFileName(Link));
    Value := Item.ExtendedProperty('System.AppUserModel.ID');
    if not (VarIsNull(Value) or VarIsEmpty(Value)) then
      AppId := Value;
    Result := Target <> '';
  except
    Log('Could not read shortcut ' + Link + ': ' + GetExceptionMessage);
  end;
end;

{ Returns why Link is not a shortcut this installer makes for AppExe, as an installer leaves it, or an empty string when
  it is one. A shortcut the user made has no AppUserModelID; a hotkey is always the user's. }
function NotProductShortcut(const Link, AppExe: String): String;
var
  Target, Arguments, Hotkey, AppId: String;
begin
  if not FileExists(Link) then
    Result := Link + ' does not exist'
  else if not ReadShortcut(Link, Target, Arguments, Hotkey, AppId) then
    Result := Link + ' could not be read'
  else if not SamePath(Target, AppExe) then
    Result := Link + ' opens ' + Target
  else if Trim(Arguments) <> '' then
    Result := Link + ' passes arguments'
  else if AppId <> '{#AppUserModelID}' then
    Result := Link + ' has the AppUserModelID "' + AppId + '"'
  else if (Hotkey <> '') and (Hotkey <> '0') then
    Result := Link + ' has the hotkey ' + Hotkey
  else
    Result := '';
end;

{ Returns why this is not an upgrade or reinstall of the install registered at start, in its own folder, or an empty
  string when it is one. Only such an install can have made a shortcut that opens AppExe. }
function NotUpgradeInPlace(const AppDir, AppExe: String): String;
begin
  if PreviousAppDir = '' then
    Result := 'no earlier install was registered'
  else if not SamePath(PreviousAppDir, AppDir) then
    Result := 'the earlier install was registered at ' + PreviousAppDir
  else if not FileExists(AppExe) then
    Result := AppExe + ' is missing'
  else
    Result := '';
end;

{ Check for [Icons]. Setup would overwrite a file of the same name and record it for uninstall, so a shortcut is
  written only where nothing stands, or over the untouched one an earlier install of this folder made. Anything else
  is the user's and stays as it is, outside the uninstall log. }
function ShouldWriteShortcut(const Folder: String): Boolean;
var
  AppDir, AppExe, Link, Reason: String;
begin
  AppDir := ExpandConstant('{app}');
  AppExe := AddBackslash(AppDir) + ProcessName;
  Link := AddBackslash(ExpandConstant(Folder)) + '{#AppDisplayName}.lnk';
  if DirExists(Link) then
    Reason := 'it is a folder'
  else if not FileExists(Link) then
    Reason := ''
  else begin
    Reason := NotUpgradeInPlace(AppDir, AppExe);
    if Reason = '' then
      Reason := NotProductShortcut(Link, AppExe);
  end;
  Result := Reason = '';
  if not Result then
    Log('Kept ' + Link + ': ' + Reason + '.');
end;

{ Returns why OldLink must stay, or an empty string once it is provably the shortcut an earlier release made for this
  install and an untouched one from this install stands in its place. On the desktop, only an install that makes the
  desktop icon replaces anything. }
function WhyKeepLegacyShortcut(const OldLink, NewLink, AppDir, AppExe: String; OnDesktop: Boolean): String;
begin
  if OnDesktop and not WizardIsTaskSelected('desktopicon') then
    Result := 'no desktop icon was asked for'
  else begin
    Result := NotUpgradeInPlace(AppDir, AppExe);
    if Result = '' then begin
      Result := NotProductShortcut(NewLink, AppExe);
      if Result <> '' then
        Result := 'no replacement, ' + Result
      else
        Result := NotProductShortcut(OldLink, AppExe);
    end;
  end;
end;

{ Releases before 1.0 named their shortcuts after the old display name. The same name may be the user's own, so
  anything WhyKeepLegacyShortcut cannot confirm stays. }
procedure RemoveLegacyShortcuts;
var
  Folders: array[0..1] of String;
  I: Integer;
  AppDir, AppExe, OldLink, NewLink, Reason: String;
begin
  AppDir := ExpandConstant('{app}');
  AppExe := AddBackslash(AppDir) + ProcessName;
  Folders[0] := ExpandConstant('{autoprograms}');
  Folders[1] := ExpandConstant('{autodesktop}');
  for I := 0 to 1 do begin
    OldLink := AddBackslash(Folders[I]) + '{#LegacyDisplayName}.lnk';
    NewLink := AddBackslash(Folders[I]) + '{#AppDisplayName}.lnk';
    if not FileExists(OldLink) then
      Continue;
    Reason := WhyKeepLegacyShortcut(OldLink, NewLink, AppDir, AppExe, I = 1);
    if Reason <> '' then
      Log('Kept ' + OldLink + ': ' + Reason + '.')
    else if DeleteFile(OldLink) then
      Log('Removed old shortcut: ' + OldLink)
    else
      Log('Could not remove old shortcut: ' + OldLink);
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then begin
    InstallVerified := RecordInstalledFiles;
    { After the shortcuts of this install exist; an install that did not land leaves the old ones alone. }
    if InstallVerified then
      RemoveLegacyShortcuts;
  end;
end;

function FilesInstalled: Boolean;
begin
  Result := InstallVerified;
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  if (CurPageID = wpFinished) and not InstallVerified then begin
    WizardForm.FinishedHeadingLabel.Caption := CustomMessage('FinishedFailedHeading');
    WizardForm.FinishedLabel.Caption := CustomMessage('FinishedFailedText');
  end;
end;

{ Only called once Setup itself believes everything went well. }
function GetCustomSetupExitCode: Integer;
begin
  Result := 0;
  if not InstallVerified then
    Result := FilesNotInstalledExitCode;
end;

function InitializeUninstall: Boolean;
var
  Problem: String;
begin
  Problem := WaitForAppExit(ExpandConstant('{app}'));
  Result := Problem = '';
  if not Result then
    Log('Uninstall stopped: ' + Problem);
end;
