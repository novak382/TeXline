Unicode true
RequestExecutionLevel user
ManifestDPIAware true
SetCompressor /SOLID lzma
SetCompressorDictSize 32
SetDatablockOptimize on
Name "TeXline"
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\Programs\TeXline"
BrandingText "TeXline  ${VERSION}"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "TeXline"
VIAddVersionKey "CompanyName" "Jieyang Hu"
VIAddVersionKey "FileDescription" "TeXline for Windows"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "Copyright © 2026 Jieyang Hu"

!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "WinVer.nsh"
!include "x64.nsh"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\TeXline"
!define MUI_ICON "${APPICON}"
!define MUI_UNICON "${APPICON}"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\TeXline.exe"
!define MUI_FINISHPAGE_RUN_NOTCHECKED
!define MUI_FINISHPAGE_TEXT "$(Finished)"
!define MUI_PAGE_HEADER_TEXT "$(InstallTitle)"
!define MUI_PAGE_HEADER_SUBTEXT "$(InstallHint)"
!insertmacro MUI_PAGE_LICENSE "${PAYLOAD}\LICENSE"
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "SimpChinese"

LangString InstallTitle ${LANG_ENGLISH} "TeXline for Windows"
LangString InstallTitle ${LANG_SIMPCHINESE} "安装 TeXline"
LangString InstallHint ${LANG_ENGLISH} "For your account only · Includes Quick Connect"
LangString InstallHint ${LANG_SIMPCHINESE} "仅为当前用户安装 · 已包含快捷联动"
LangString Finished ${LANG_ENGLISH} "Open TeXline from the Start menu.$\r$\n$\r$\nTo typeset locally, install TeX Live or MiKTeX."
LangString Finished ${LANG_SIMPCHINESE} "从开始菜单打开 TeXline$\r$\n$\r$\n本地排版需要 TeX Live 或 MiKTeX"
LangString Busy ${LANG_ENGLISH} "Please close TeXline and try again."
LangString Busy ${LANG_SIMPCHINESE} "请先关闭 TeXline，再试一次"
LangString Invalid ${LANG_ENGLISH} "Setup cannot safely update this folder. Your files have been left in place."
LangString Invalid ${LANG_SIMPCHINESE} "无法安全更新此目录，已保留原有文件"
LangString Platform ${LANG_ENGLISH} "TeXline requires Windows 10 or later on a 64-bit PC."
LangString Platform ${LANG_SIMPCHINESE} "TeXline 需要 64 位 Windows 10 或更高版本"

!macro fail message code
  MessageBox MB_OK|MB_ICONSTOP "$(${message})" /SD IDOK
  SetErrorLevel ${code}
  Abort
!macroend

!macro preflight
  SetShellVarContext current
  SetRegView 64
  ${IfNot} ${RunningX64}
  ${OrIfNot} ${AtLeastWin10}
    !insertmacro fail Platform 10
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\TeXline.exe"
    ${IfNot} ${FileExists} "$INSTDIR\.texline-installed"
      !insertmacro fail Invalid 11
    ${EndIf}
    ClearErrors
    FileOpen $0 "$INSTDIR\TeXline.exe" a
    ${If} ${Errors}
      !insertmacro fail Busy 12
    ${EndIf}
    FileClose $0
  ${EndIf}
!macroend

Function .onInit
  !insertmacro preflight
  ${IfNot} ${FileExists} "$INSTDIR\.texline-installed"
  ${AndIf} ${FileExists} "$INSTDIR\*.*"
    !insertmacro fail Invalid 11
  ${EndIf}
FunctionEnd

Function un.onInit
  !insertmacro preflight
  ${IfNot} ${FileExists} "$INSTDIR\.texline-installed"
    !insertmacro fail Invalid 11
  ${EndIf}
FunctionEnd

Function removeLegacyCompanion
  ; Only migrate known payload files in a marked install. Never recurse or
  ; traverse a redirected parent, and leave all other user files in place.
  System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR\runtime") i.r0'
  IntOp $0 $0 & 0x400
  ${If} $0 == 0
  ${AndIf} ${FileExists} "$INSTDIR\runtime\node.exe"
    Delete "$INSTDIR\runtime\node.exe"
    Delete "$INSTDIR\runtime\LICENSE"
    RMDir "$INSTDIR\runtime"
  ${EndIf}
  System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR\apple") i.r0'
  IntOp $0 $0 & 0x400
  ${If} $0 == 0
    System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR\apple\companion") i.r0'
    IntOp $0 $0 & 0x400
    ${If} $0 == 0
      Delete "$INSTDIR\apple\companion\server.mjs"
      Delete "$INSTDIR\apple\companion\windows.mjs"
      RMDir "$INSTDIR\apple\companion"
      RMDir "$INSTDIR\apple"
    ${EndIf}
  ${EndIf}
  ClearErrors
FunctionEnd

Section "TeXline"
  SetOutPath "$INSTDIR"
  ${If} ${FileExists} "$INSTDIR\.texline-installed"
  ${AndIf} ${FileExists} "$INSTDIR\TeXline.exe"
    Call removeLegacyCompanion
  ${EndIf}
  SetOverwrite on
  File /r "${PAYLOAD}\*.*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  ; A redirected silent install is isolated from the interactive user's shell.
  ${If} "$INSTDIR" == "$LOCALAPPDATA\Programs\TeXline"
    CreateShortcut "$SMPROGRAMS\TeXline.lnk" "$INSTDIR\TeXline.exe"
    WriteRegStr HKCU "${KEY}" "DisplayName" "TeXline"
    WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VERSION}"
    WriteRegStr HKCU "${KEY}" "Publisher" "Jieyang Hu"
    WriteRegStr HKCU "${KEY}" "URLInfoAbout" "https://texline.dev/"
    WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\TeXline.exe,0"
    WriteRegStr HKCU "${KEY}" "InstallLocation" "$INSTDIR"
    WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
    WriteRegStr HKCU "${KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
    WriteRegDWORD HKCU "${KEY}" "EstimatedSize" ${SIZE_KB}
    WriteRegDWORD HKCU "${KEY}" "NoModify" 1
    WriteRegDWORD HKCU "${KEY}" "NoRepair" 1
  ${EndIf}
SectionEnd

Section "Uninstall"
  ReadRegStr $0 HKCU "${KEY}" "InstallLocation"
  ${If} $0 == $INSTDIR
    Delete "$SMPROGRAMS\TeXline.lnk"
    DeleteRegKey HKCU "${KEY}"
  ${EndIf}
  ; Delete only the exact files included in this build. Never recurse through user data.
  !include "${REMOVE_FILES}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
