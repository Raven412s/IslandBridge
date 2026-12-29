!include "MUI2.nsh"

Name "IslandBridge"
OutFile "target\release\bundle\nsis\IslandBridge_0.1.0_x64-setup.exe"
InstallDir "$LOCALAPPDATA\Programs\IslandBridge"
InstallDirRegKey HKCU "Software\IslandBridge" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma
Unicode true

!define MUI_ICON "icons\icon.ico"
!define MUI_UNICON "icons\icon.ico"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\islandbridge.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Launch IslandBridge"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "English"

Section "IslandBridge" SecMain
  SetOutPath "$INSTDIR"
  File "target\release\islandbridge.exe"
  File /oname=icon.ico "icons\icon.ico"

  WriteRegStr HKCU "Software\IslandBridge" "InstallDir" "$INSTDIR"
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  CreateDirectory "$SMPROGRAMS\IslandBridge"
  CreateShortcut "$SMPROGRAMS\IslandBridge\IslandBridge.lnk" "$INSTDIR\islandbridge.exe" "" "$INSTDIR\icon.ico" 0
  CreateShortcut "$SMPROGRAMS\IslandBridge\Uninstall IslandBridge.lnk" "$INSTDIR\Uninstall.exe" "" "$INSTDIR\icon.ico" 0
  CreateShortcut "$DESKTOP\IslandBridge.lnk" "$INSTDIR\islandbridge.exe" "" "$INSTDIR\icon.ico" 0

  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\IslandBridge" "DisplayName" "IslandBridge"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\IslandBridge" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\IslandBridge" "DisplayIcon" "$INSTDIR\icon.ico"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\IslandBridge" "Publisher" "IslandBridge"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\IslandBridge" "DisplayVersion" "0.1.0"
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\IslandBridge" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\IslandBridge" "NoRepair" 1
SectionEnd

Section "Uninstall"
  Delete "$DESKTOP\IslandBridge.lnk"
  Delete "$SMPROGRAMS\IslandBridge\IslandBridge.lnk"
  Delete "$SMPROGRAMS\IslandBridge\Uninstall IslandBridge.lnk"
  RMDir "$SMPROGRAMS\IslandBridge"

  Delete "$INSTDIR\islandbridge.exe"
  Delete "$INSTDIR\icon.ico"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"

  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\IslandBridge"
  DeleteRegKey HKCU "Software\IslandBridge"
SectionEnd
