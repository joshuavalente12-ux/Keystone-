; Keystone Launcher installer (per-user: no administrator rights needed).
; Built on any OS with makensis:  makensis -DVERSION=1.1.0 installer/installer.nsi
;
; Runs straight through like Steam's: progress bar, then the launcher opens. When it was
; downloaded from a game's Install button its name carries the game ("...game-83.exe"), and
; the launcher opens on that game and installs and starts it.
Unicode true
SetCompressor /SOLID lzma
!include "MUI2.nsh"
!include "WordFunc.nsh"

!ifndef VERSION
  !define VERSION "1.0.0"
!endif
!define APPNAME "Keystone Launcher"
!define EXENAME "Keystone Launcher.exe"
!define UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\KeystoneLauncher"

Name "${APPNAME}"
Caption "Installing ${APPNAME}"
OutFile "..\dist\KeystoneLauncher-Setup-${VERSION}.exe"
InstallDir "$LOCALAPPDATA\Programs\${APPNAME}"
RequestExecutionLevel user
BrandingText "Keystone Arcade"
ShowInstDetails nevershow
AutoCloseWindow true
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "${APPNAME}"
VIAddVersionKey "FileDescription" "${APPNAME} installer"
VIAddVersionKey "CompanyName" "Keystone Arcade"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "Keystone Arcade"

!define MUI_ICON "..\build\icon.ico"
!define MUI_UNICON "..\build\icon.ico"
!define MUI_INSTFILESPAGE_COLORS "FFFFFF 0B0D1A"
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Var GameId

Section "Install"
  ; Close a running copy so its files can be replaced on update.
  nsExec::Exec 'taskkill /f /im "${EXENAME}"'
  SetOutPath "$INSTDIR"
  File /r "..\dist\win-unpacked\*.*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortCut "$DESKTOP\${APPNAME}.lnk" "$INSTDIR\${EXENAME}"
  CreateShortCut "$SMPROGRAMS\${APPNAME}.lnk" "$INSTDIR\${EXENAME}"
  ; keystone:// links from the website open the launcher (like steam:// links).
  WriteRegStr HKCU "Software\Classes\keystone" "" "URL:Keystone Launcher"
  WriteRegStr HKCU "Software\Classes\keystone" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\keystone\DefaultIcon" "" '"$INSTDIR\${EXENAME}",0'
  WriteRegStr HKCU "Software\Classes\keystone\shell\open\command" "" '"$INSTDIR\${EXENAME}" "%1"'
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayName" "${APPNAME}"
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINSTKEY}" "Publisher" "Keystone Arcade"
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayIcon" "$INSTDIR\${EXENAME}"
  WriteRegStr HKCU "${UNINSTKEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${UNINSTKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTKEY}" "NoRepair" 1
SectionEnd

; Downloaded from a game's Install button? Its file name holds "game-<id>" (the browser may
; add " (1)" to it, which is fine): open the launcher on that game.
Function .onInstSuccess
  ClearErrors
  ${WordFind} "$EXEFILE" "game-" "+1}" $0
  IfErrors plain
  IntOp $GameId $0 + 0
  IntCmp $GameId 0 plain plain
  Exec '"$INSTDIR\${EXENAME}" --game=$GameId'
  Return
  plain:
  Exec '"$INSTDIR\${EXENAME}"'
FunctionEnd

Section "Uninstall"
  nsExec::Exec 'taskkill /f /im "${EXENAME}"'
  Delete "$DESKTOP\${APPNAME}.lnk"
  Delete "$SMPROGRAMS\${APPNAME}.lnk"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "Software\Classes\keystone"
  DeleteRegKey HKCU "${UNINSTKEY}"
  ; Installed games and Godot engines stay in %APPDATA%\keystone-launcher unless removed by hand.
SectionEnd
