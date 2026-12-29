[Setup]
; Keep the existing Inno identity and its previous install directory during upgrades.
AppId=FineListener.WindowsGPU
AppName=FineListener
AppVersion={#AppVersion}
DefaultDirName={localappdata}\Programs\FineListener
DisableProgramGroupPage=yes
AllowNoIcons=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64os
MinVersion=10.0.18362
OutputBaseFilename=FineListener-Setup
SetupIconFile=..\assets\icon.ico
UninstallDisplayIcon={app}\Finelistener.exe
Compression=lzma2/fast
SolidCompression=yes

[Files]
Source: "{#AppFiles}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[InstallDelete]
Type: files; Name: "{userprograms}\FineListener GPU.lnk"; Check: not WizardNoIcons

[Icons]
Name: "{userprograms}\FineListener"; Filename: "{app}\Finelistener.exe"
