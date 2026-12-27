[Setup]
AppId=FineListener.WindowsGPU
AppName=FineListener GPU
AppVersion={#AppVersion}
DefaultDirName={localappdata}\Programs\FineListener GPU
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64os
MinVersion=10.0.18362
OutputBaseFilename=FineListener-GPU-Setup
SetupIconFile=..\assets\icon.ico
UninstallDisplayIcon={app}\Finelistener.exe
Compression=lzma2/fast
SolidCompression=yes

[Files]
Source: "{#AppFiles}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{userprograms}\FineListener GPU"; Filename: "{app}\Finelistener.exe"
