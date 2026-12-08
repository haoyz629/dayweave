; Current product names use Dayweave. Old literals below are upgrade-only identifiers.
; Tauri includes this file before defining its own constants.
SetFont "Microsoft YaHei UI" 9
Caption "$(DayweaveSetupCaption)"
UninstallCaption "$(DayweaveUninstallCaption)"
!define MUI_CUSTOMFUNCTION_GUIINIT DayweaveOnGuiInit
!define MUI_CUSTOMFUNCTION_UNGUIINIT un.DayweaveOnGuiInit
!define MUI_CUSTOMFUNCTION_ABORT DayweaveOnAbort

LangString DayweaveSetupCaption 2052 "今序 · Dayweave 安装"
LangString DayweaveSetupCaption 1033 "Dayweave Setup"
LangString DayweaveUninstallCaption 2052 "今序 · Dayweave 卸载"
LangString DayweaveUninstallCaption 1033 "Dayweave Uninstall"
LangString DayweaveSetupTitle 2052 "安装设置"
LangString DayweaveSetupTitle 1033 "Install Options"
LangString DayweaveSetupSubtitle 2052 "选择安装位置与快捷方式（默认当前用户，无需管理员权限）。"
LangString DayweaveSetupSubtitle 1033 "Choose the install folder and shortcuts (per-user, no admin required)."
LangString DayweaveSetupLead 2052 "选择安装目录；本地任务数据独立保存，覆盖升级不会清除已有数据。"
LangString DayweaveSetupLead 1033 "Dayweave will be installed to the folder below. Your local tasks and history are stored separately and will not be removed when upgrading."
LangString DayweaveUpgradeTitle 2052 "升级设置"
LangString DayweaveUpgradeTitle 1033 "Upgrade Options"
LangString DayweaveUpgradeSubtitle 2052 "检测到已安装版本，将直接覆盖升级（保留数据与设置）。"
LangString DayweaveUpgradeSubtitle 1033 "An existing version was detected and will be upgraded in place."
LangString DayweaveUpgradeLeadPrefix 2052 "已检测到 今序 · Dayweave "
LangString DayweaveUpgradeLeadPrefix 1033 "Dayweave "
LangString DayweaveUpgradeLeadMid 2052 "，将直接升级至 "
LangString DayweaveUpgradeLeadMid 1033 " is installed and will be upgraded to "
LangString DayweaveUpgradeLeadSuffix 2052 "；本地任务数据、历史记录与开机自启设置均会保留。"
LangString DayweaveUpgradeLeadSuffix 1033 " in place. Local tasks, history, and startup settings will be preserved."
LangString DayweaveUpgradeBtn 2052 "升级(&U)"
LangString DayweaveUpgradeBtn 1033 "&Upgrade"
LangString DayweaveMaintTitle 2052 "维护 今序 · Dayweave"
LangString DayweaveMaintTitle 1033 "Maintain Dayweave"
LangString DayweaveMaintSubtitle 2052 "当前电脑已安装相同版本，请选择要执行的操作。"
LangString DayweaveMaintSubtitle 1033 "This version is already installed. Choose how to proceed."
LangString DayweaveMaintLeadPrefix 2052 "本机已安装 今序 · Dayweave "
LangString DayweaveMaintLeadPrefix 1033 "Dayweave "
LangString DayweaveMaintLeadSuffix 2052 "。您可以直接覆盖修复安装，或卸载当前版本。"
LangString DayweaveMaintLeadSuffix 1033 " is already installed. You can reinstall to repair files, or uninstall it."
LangString DayweaveMaintReinstall 2052 "重新安装 / 修复 今序 · Dayweave（保留本地数据与设置）"
LangString DayweaveMaintReinstall 1033 "Reinstall / repair Dayweave (keep local data and settings)"
LangString DayweaveMaintUninstall 2052 "卸载当前版本（可选是否删除本地数据）"
LangString DayweaveMaintUninstall 1033 "Uninstall current version (option to keep or remove local data)"
LangString DayweaveDowngradeTitle 2052 "版本降级确认"
LangString DayweaveDowngradeTitle 1033 "Downgrade Confirmation"
LangString DayweaveDowngradeSubtitle 2052 "本机已安装更新版本，降级前需要先卸载当前版本。"
LangString DayweaveDowngradeSubtitle 1033 "A newer version is installed. Uninstall it before downgrading."
LangString DayweaveDowngradeLeadPrefix 2052 "本机已安装更新版本（"
LangString DayweaveDowngradeLeadPrefix 1033 "A newer version ("
LangString DayweaveDowngradeLeadMid 2052 "），当前安装包为 "
LangString DayweaveDowngradeLeadMid 1033 ") is installed; this installer is "
LangString DayweaveDowngradeLeadSuffix 2052 "。如需降级，将先卸载当前版本（不勾选删除数据即可保留任务记录）。"
LangString DayweaveDowngradeLeadSuffix 1033 ". To downgrade, uninstall the current version first (your task data is kept unless selected)."
LangString DayweaveDowngradeUninstall 2052 "先卸载当前版本，再安装此版本"
LangString DayweaveDowngradeUninstall 1033 "Uninstall current version before installing this version"
LangString DayweaveDowngradeKeep 2052 "不卸载，直接覆盖安装"
LangString DayweaveDowngradeKeep 1033 "Install directly without uninstalling"
LangString DayweaveUninstallTitle 2052 "卸载 今序 · Dayweave"
LangString DayweaveUninstallTitle 1033 "Uninstall Dayweave"
LangString DayweaveUninstallSubtitle 2052 "从本机卸载 今序 · Dayweave。"
LangString DayweaveUninstallSubtitle 1033 "Remove Dayweave from this computer."
LangString DayweaveUninstallLead 2052 "此向导将从本机卸载 今序 · Dayweave。点击“卸载”开始，默认保留本地任务数据。"
LangString DayweaveUninstallLead 1033 "This wizard will uninstall Dayweave from your computer. Click Uninstall to proceed; your local task data is kept by default."
LangString DayweaveUninstallDirGroup 2052 "卸载目录"
LangString DayweaveUninstallDirGroup 1033 "Uninstall Folder"
LangString DayweaveDeleteDataCheck 2052 "同时删除本地应用程序数据（含任务记录、历史与设置）"
LangString DayweaveDeleteDataCheck 1033 "Also delete local application data (tasks, history, and settings)"
LangString DayweaveUninstallBtn 2052 "卸载(&U)"
LangString DayweaveUninstallBtn 1033 "&Uninstall"
LangString DayweaveDirGroupTitle 2052 "安装目录"
LangString DayweaveDirGroupTitle 1033 "Destination Folder"
LangString DayweaveBrowseBtn 2052 "浏览(&B)..."
LangString DayweaveBrowseBtn 1033 "&Browse..."
LangString DayweaveBrowseTitle 2052 "选择 今序 · Dayweave 的安装文件夹"
LangString DayweaveBrowseTitle 1033 "Select the folder to install Dayweave"
LangString DayweaveSpaceReqPrefix 2052 "所需空间："
LangString DayweaveSpaceReqPrefix 1033 "Space required: "
LangString DayweaveSpaceAvailPrefix 2052 "可用空间："
LangString DayweaveSpaceAvailPrefix 1033 "Space available: "
LangString DayweaveSpaceAvailUnknown 2052 "可用空间：--"
LangString DayweaveSpaceAvailUnknown 1033 "Space available: --"
LangString DayweaveShortcutGroupTitle 2052 "快捷方式与启动"
LangString DayweaveShortcutGroupTitle 1033 "Shortcuts & Startup"
LangString DayweaveAutostartCheckText 2052 "开机自动启动"
LangString DayweaveAutostartCheckText 1033 "Launch automatically at Windows startup"
LangString DayweaveDesktopCheckText 2052 "创建桌面图标"
LangString DayweaveDesktopCheckText 1033 "Create desktop shortcut"
LangString DayweaveStartMenuCheckText 2052 "创建开始菜单快捷方式"
LangString DayweaveStartMenuCheckText 1033 "Create Start Menu shortcut"
LangString DayweaveInstallBtn 2052 "安装(&I)"
LangString DayweaveInstallBtn 1033 "&Install"
LangString DayweaveFinishTitle 2052 "安装完成"
LangString DayweaveFinishTitle 1033 "Installation Complete"
LangString DayweaveFinishSubtitle 2052 "今序 · Dayweave 已安装到当前电脑。"
LangString DayweaveFinishSubtitle 1033 "Dayweave has been installed on your computer."
LangString DayweaveFinishText 2052 "今序 · Dayweave 已安装就绪。可按需勾选下方选项，点击“完成”退出向导。"
LangString DayweaveFinishText 1033 "Dayweave is ready to use. Choose an option below and click Finish to close Setup."
LangString DayweaveRunNow 2052 "立即运行 今序 · Dayweave"
LangString DayweaveRunNow 1033 "Launch Dayweave"
LangString DayweaveFinishBtn 2052 "完成(&F)"
LangString DayweaveFinishBtn 1033 "&Finish"
LangString DayweaveAbortWarning 2052 "确定要取消安装 今序 · Dayweave 吗？"
LangString DayweaveAbortWarning 1033 "Are you sure you want to cancel Dayweave Setup?"

Var DayweaveHeaderTitleFont
Var DayweaveInstallFinished

; Helper: adjust a child control of $HWNDPARENT by relative (dx, dy, dw, dh) in client pixels.
; Stack input: top = dh, next = dw, next = dy, next = dx, next = ctrlId.
!macro DAYWEAVE_DEFINE_COMPACT_FUNCS UN
Function ${UN}DayweaveAdjustCtrl
  System::Store "S"
  Pop $4 ; dh
  Pop $3 ; dw
  Pop $2 ; dy
  Pop $1 ; dx
  Pop $0 ; ctrlId
  GetDlgItem $5 $HWNDPARENT $0
  ${If} $5 P= 0
    Goto dayweave_adj_done
  ${EndIf}
  System::Call '*(i 0, i 0, i 0, i 0) p .r6'
  System::Call 'user32::GetWindowRect(p r5, p r6)'
  System::Call 'user32::MapWindowPoints(p 0, p $HWNDPARENT, p r6, i 2)'
  System::Call '*$6(i .r7, i .r8, i .r9, i .R0)'
  System::Free $6
  IntOp $R1 $9 - $7
  IntOp $R2 $R0 - $8
  IntOp $7 $7 + $1
  IntOp $8 $8 + $2
  IntOp $R1 $R1 + $3
  IntOp $R2 $R2 + $4
  ${If} $R1 < 1
    StrCpy $R1 1
  ${EndIf}
  ${If} $R2 < 1
    StrCpy $R2 1
  ${EndIf}
  System::Call 'user32::MoveWindow(p r5, i r7, i r8, i R1, i R2, i 1)'
  dayweave_adj_done:
  System::Store "L"
FunctionEnd

; Compact the overly tall default NSIS dialog proportionally across all DPI scales while
; preserving generous breathing room for Reinstall, InstallOptions, InstFiles, Finish and Uninstall.
Function ${UN}DayweaveCompactDialog
  System::Store "S"
  System::Call '*(i 0, i 0, i 0, i 0) p .r0'
  System::Call 'user32::GetWindowRect(p $HWNDPARENT, p r0)'
  System::Call '*$0(i .r1, i .r2, i .r3, i .r4)'
  System::Call 'user32::GetClientRect(p $HWNDPARENT, p r0)'
  System::Call '*$0(i, i, i .r5, i .r6)'
  System::Free $0

  ; Measure header (1034) and inner page host (1018) to derive DPI-safe deltas
  GetDlgItem $7 $HWNDPARENT 1034
  GetDlgItem $8 $HWNDPARENT 1018
  ${If} $7 P= 0
  ${OrIf} $8 P= 0
    Goto dayweave_compact_done
  ${EndIf}
  System::Call '*(i 0, i 0, i 0, i 0) p .r0'
  System::Call 'user32::GetClientRect(p r7, p r0)'
  System::Call '*$0(i, i, i, i .r9)' ; headerH
  System::Call 'user32::GetClientRect(p r8, p r0)'
  System::Call '*$0(i, i, i, i .R0)' ; innerH
  System::Free $0

  ; Shrink width ~11%, header height ~14%, inner height ~20% (+ slightly tighter vertical margins)
  IntOp $R1 $5 * 11
  IntOp $R1 $R1 / 100     ; dxShrink (>0)
  IntOp $R2 $9 * 14
  IntOp $R2 $R2 / 100     ; dyHeader (>0)
  IntOp $R3 $R0 * 20
  IntOp $R3 $R3 / 100     ; dyInner (>0)
  IntOp $R4 $R2 / 2       ; dyTopGap (>0)
  IntOp $R5 $R2 + $R3
  IntOp $R5 $R5 + $R4     ; dyTotal (>0)

  ; Negative helper values
  IntOp $R6 0 - $R1       ; -dxShrink
  IntOp $R7 0 - $R2       ; -dyHeader
  IntOp $R8 0 - $R3       ; -dyInner
  IntOp $R9 0 - $R5       ; -dyTotal

  ; Header bar (1034), header separator (1036), title (1037), subtitle (1038)
  Push 1034
  Push 0
  Push 0
  Push $R6
  Push $R7
  Call ${UN}DayweaveAdjustCtrl

  Push 1036
  Push 0
  Push $R7
  Push $R6
  Push 0
  Call ${UN}DayweaveAdjustCtrl

  IntOp $7 0 - $R4
  IntOp $8 $7 / 2
  Push 1037
  Push 0
  Push $8
  Push $R6
  Push 0
  Call ${UN}DayweaveAdjustCtrl

  Push 1038
  Push 0
  Push $7
  Push $R6
  Push 0
  Call ${UN}DayweaveAdjustCtrl

  ; Inner page container (1018): shift top up by -(dyHeader + dyTopGap), shrink width & height
  IntOp $7 $R7 - $R4
  Push 1018
  Push 0
  Push $7
  Push $R6
  Push $R8
  Call ${UN}DayweaveAdjustCtrl

  ; Bottom separator (1035) and branding labels (1028, 1256).
  Push 1035
  Push 0
  Push $R9
  Push $R6
  Push 0
  Call ${UN}DayweaveAdjustCtrl

  Push 1028
  Push 0
  Push $R9
  Push $R6
  Push 0
  Call ${UN}DayweaveAdjustCtrl

  Push 1256
  Push 0
  Push $R9
  Push $R6
  Push 0
  Call ${UN}DayweaveAdjustCtrl

  ; Bottom action buttons: Next (1), Cancel (2), Back (3)
  Push 1
  Push $R6
  Push $R9
  Push 0
  Push 0
  Call ${UN}DayweaveAdjustCtrl

  Push 2
  Push $R6
  Push $R9
  Push 0
  Push 0
  Call ${UN}DayweaveAdjustCtrl

  Push 3
  Push $R6
  Push $R9
  Push 0
  Push 0
  Call ${UN}DayweaveAdjustCtrl

  ; Resize outer window and keep it centered at its original midpoint
  IntOp $7 $3 - $1
  IntOp $8 $4 - $2
  IntOp $7 $7 - $R1
  IntOp $8 $8 - $R5
  IntOp $R6 $R1 / 2
  IntOp $R7 $R5 / 2
  IntOp $1 $1 + $R6
  IntOp $2 $2 + $R7
  System::Call 'user32::MoveWindow(p $HWNDPARENT, i r1, i r2, i r7, i r8, i 1)'

  dayweave_compact_done:
  System::Store "L"
FunctionEnd

; Fit built-in InstFiles inner dialog (#32770, Dialog 106) and its child controls
; to the compacted 1018 container so nothing overflows right or covers bottom controls.
Function ${UN}DayweaveFitInstFiles
  System::Store "S"
  FindWindow $0 "#32770" "" $HWNDPARENT
  GetDlgItem $1 $HWNDPARENT 1018
  ${If} $0 P= 0
  ${OrIf} $1 P= 0
    Goto dayweave_fit_done
  ${EndIf}

  System::Call '*(i 0, i 0, i 0, i 0) p .r2'
  System::Call 'user32::GetWindowRect(p r1, p r2)'
  System::Call 'user32::MapWindowPoints(p 0, p $HWNDPARENT, p r2, i 2)'
  System::Call '*$2(i .r3, i .r4, i .r5, i .r6)'
  IntOp $R0 $5 - $3 ; target inner width
  IntOp $R1 $6 - $4 ; target inner height
  System::Call 'user32::MoveWindow(p r0, i r3, i r4, i R0, i R1, i 1)'

  ; Status text (1006): match inner width
  GetDlgItem $7 $0 1006
  ${If} $7 P<> 0
    System::Call 'user32::GetWindowRect(p r7, p r2)'
    System::Call 'user32::MapWindowPoints(p 0, p r0, p r2, i 2)'
    System::Call '*$2(i .r3, i .r4, i .r5, i .r6)'
    IntOp $R2 $R0 - $3
    IntOp $R3 $6 - $4
    ${If} $R2 < 1
      StrCpy $R2 1
    ${EndIf}
    System::Call 'user32::MoveWindow(p r7, i r3, i r4, i R2, i R3, i 1)'
  ${EndIf}

  ; Progress bar (1004): match inner width
  GetDlgItem $7 $0 1004
  ${If} $7 P<> 0
    System::Call 'user32::GetWindowRect(p r7, p r2)'
    System::Call 'user32::MapWindowPoints(p 0, p r0, p r2, i 2)'
    System::Call '*$2(i .r3, i .r4, i .r5, i .r6)'
    IntOp $R2 $R0 - $3
    IntOp $R3 $6 - $4
    ${If} $R2 < 1
      StrCpy $R2 1
    ${EndIf}
    System::Call 'user32::MoveWindow(p r7, i r3, i r4, i R2, i R3, i 1)'
  ${EndIf}

  ; Details list view (1016): match inner width and remaining height
  GetDlgItem $7 $0 1016
  ${If} $7 P<> 0
    System::Call 'user32::GetWindowRect(p r7, p r2)'
    System::Call 'user32::MapWindowPoints(p 0, p r0, p r2, i 2)'
    System::Call '*$2(i .r3, i .r4, i .r5, i .r6)'
    IntOp $R2 $R0 - $3
    IntOp $R3 $R1 - $4
    ${If} $R2 < 1
      StrCpy $R2 1
    ${EndIf}
    ${If} $R3 < 1
      StrCpy $R3 1
    ${EndIf}
    System::Call 'user32::MoveWindow(p r7, i r3, i r4, i R2, i R3, i 1)'
    IntOp $R4 $R2 - 24
    ${If} $R4 > 60
      SendMessage $7 0x101E 0 $R4
    ${EndIf}
  ${EndIf}

  System::Free $2
  System::Call 'user32::InvalidateRect(p $HWNDPARENT, p 0, i 1)'
  dayweave_fit_done:
  System::Store "L"
FunctionEnd
!macroend

!insertmacro DAYWEAVE_DEFINE_COMPACT_FUNCS ""
!insertmacro DAYWEAVE_DEFINE_COMPACT_FUNCS "un."

; Style the standard white top header and hide the redundant 32x32 header icon (control 1039).
!macro DAYWEAVE_STYLE_HEADER UN
  Push $0
  GetDlgItem $0 $HWNDPARENT 1037
  ${If} $0 P<> 0
    CreateFont $DayweaveHeaderTitleFont "Microsoft YaHei UI" "9" "700"
    SendMessage $0 ${WM_SETFONT} $DayweaveHeaderTitleFont 1
    SetCtlColors $0 0x0F172A 0xFFFFFF
  ${EndIf}
  GetDlgItem $0 $HWNDPARENT 1038
  ${If} $0 P<> 0
    SetCtlColors $0 0x475569 0xFFFFFF
  ${EndIf}
  GetDlgItem $0 $HWNDPARENT 1039
  ${If} $0 P<> 0
    ShowWindow $0 ${SW_HIDE}
  ${EndIf}
  Pop $0
  Call ${UN}DayweaveCompactDialog
!macroend

Function DayweaveOnGuiInit
  Call DayweaveRestoreLegacyInstallLocation
  !insertmacro DAYWEAVE_STYLE_HEADER ""
FunctionEnd

Function un.DayweaveOnGuiInit
  !insertmacro DAYWEAVE_STYLE_HEADER "un."
FunctionEnd

Function DayweaveOnAbort
  ${If} $DayweaveInstallFinished != 1
    MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "$(DayweaveAbortWarning)" IDYES +2
    Abort
  ${EndIf}
FunctionEnd

!define DAYWEAVE_STARTUP_NAME "今序 · Dayweave"
!define DAYWEAVE_BINARY_NAME "dayweave.exe"
!define LEGACY_STARTUP_NAME "今序（JinXu）"
!define LEGACY_BINARY_NAME "jinxu.exe"

; Stack input: startup value name. Output: 0 = allowed, 1 = disabled, -1 = read error.
!macro DAYWEAVE_DEFINE_STARTUP_HELPERS UN
Function ${UN}DayweaveGetStartupApprovedState
  Exch $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  StrCpy $6 -1
  System::Call 'advapi32::RegOpenKeyExW(p 0x80000001, w "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run", i 0, i 0x20019, *p .r1) i .r2'
  ${If} $2 == 2
    StrCpy $6 0
  ${ElseIf} $2 == 0
    System::Alloc 16
    Pop $3
    ${If} $3 P<> 0
      StrCpy $4 16
      System::Call 'advapi32::RegQueryValueExW(p r1, w r0, p 0, *i .r5, p r3, *i r4r4) i .r2'
      ${If} $2 == 2
        StrCpy $6 0
      ${ElseIf} $2 == 0
      ${AndIf} $5 == 3
      ${AndIf} $4 >= 1
        System::Call '*$3(i .r5)'
        IntOp $6 $5 & 1
      ${EndIf}
      System::Free $3
    ${EndIf}
    System::Call 'advapi32::RegCloseKey(p r1)'
  ${EndIf}
  StrCpy $0 $6
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Exch $0
FunctionEnd
!macroend

!insertmacro DAYWEAVE_DEFINE_STARTUP_HELPERS ""
!insertmacro DAYWEAVE_DEFINE_STARTUP_HELPERS "un."

Function DayweaveRestoreLegacyInstallLocation
  Push $4
  ReadRegStr $4 HKCU "Software\今序\今序 · Dayweave" ""
  ${If} $4 == ""
  ${AndIf} $INSTDIR == "$LOCALAPPDATA\今序 · Dayweave"
    ReadRegStr $4 HKCU "Software\今序\今序" ""
    ${If} $4 != ""
      IfFileExists "$4\${LEGACY_BINARY_NAME}" 0 dayweave_restore_original
        StrCpy $INSTDIR $4
        Goto dayweave_restore_done
    ${EndIf}
    dayweave_restore_original:
    ReadRegStr $4 HKCU "Software\jinxu\${LEGACY_STARTUP_NAME}" ""
    ${If} $4 != ""
      IfFileExists "$4\${LEGACY_BINARY_NAME}" 0 +2
        StrCpy $INSTDIR $4
    ${EndIf}
  ${EndIf}
  dayweave_restore_done:
  Pop $4
FunctionEnd

!macro NSIS_HOOK_PREINSTALL
  ; GUI restores before the directory page; silent installs use the same check.
  Call DayweaveRestoreLegacyInstallLocation
  ; Do not kill another same-named process; the user must close the old app first.
  nsis_tauri_utils::FindProcessCurrentUser "${LEGACY_BINARY_NAME}"
  Pop $R0
  ${If} $R0 = 0
    IfSilent +2
      MessageBox MB_OK|MB_ICONEXCLAMATION "请先退出旧版今序（包括托盘），再继续安装 Dayweave。"
    Abort
  ${EndIf}
  SetOutPath $INSTDIR
!macroend

!macro DayweaveRemoveLegacyShortcut ShortcutPath
  !insertmacro IsShortcutTarget "${ShortcutPath}" "$INSTDIR\${LEGACY_BINARY_NAME}"
  Pop $0
  ${If} $0 != 1
    !insertmacro IsShortcutTarget "${ShortcutPath}" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $0
  ${EndIf}
  ${If} $0 = 1
    Delete "${ShortcutPath}"
  ${EndIf}
!macroend

!macro DayweaveRemoveLegacyInstall LegacyPublisher LegacyProductName
  ReadRegStr $4 SHCTX "Software\${LegacyPublisher}\${LegacyProductName}" ""
  ; Remove only records, executable and shortcuts for the installation we replaced.
  ${If} $4 == $INSTDIR
    !insertmacro DayweaveRemoveLegacyShortcut "$SMPROGRAMS\${LegacyProductName}.lnk"
    !insertmacro IsShortcutTarget "$DESKTOP\${LegacyProductName}.lnk" "$INSTDIR\${LEGACY_BINARY_NAME}"
    Pop $0
    ${If} $0 != 1
      !insertmacro IsShortcutTarget "$DESKTOP\${LegacyProductName}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
      Pop $0
    ${EndIf}
    ${If} $0 = 1
      Call CreateOrUpdateDesktopShortcut
      Delete "$DESKTOP\${LegacyProductName}.lnk"
    ${EndIf}
    DeleteRegKey SHCTX "Software\Microsoft\Windows\CurrentVersion\Uninstall\${LegacyProductName}"
    DeleteRegKey SHCTX "Software\${LegacyPublisher}\${LegacyProductName}"
  ${EndIf}
!macroend

; Copy StartupApproved's binary value, not just Run: disabled must remain disabled.
; All registers used here are saved because this function runs inside Tauri's installer.
Function DayweaveMigrateAutostart
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  ; Some pre-rename builds already used the current display name but the old binary.
  ; Repair that Run target in place without changing its StartupApproved state.
  ReadRegStr $5 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${DAYWEAVE_STARTUP_NAME}"
  ${If} $5 == '$\"$INSTDIR\${LEGACY_BINARY_NAME}$\" '
  ${OrIf} $5 == '$\"$INSTDIR\${LEGACY_BINARY_NAME}$\"'
  ${OrIf} $5 == "$INSTDIR\${LEGACY_BINARY_NAME} "
  ${OrIf} $5 == "$INSTDIR\${LEGACY_BINARY_NAME}"
    ClearErrors
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${DAYWEAVE_STARTUP_NAME}" '$\"$INSTDIR\${DAYWEAVE_BINARY_NAME}$\" '
    ${If} ${Errors}
      Abort "无法更新开机启动路径。旧设置已保留。"
    ${EndIf}
  ${EndIf}
  ReadRegStr $4 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${LEGACY_STARTUP_NAME}"
  ${If} $4 == '$\"$INSTDIR\${LEGACY_BINARY_NAME}$\" '
  ${OrIf} $4 == '$\"$INSTDIR\${LEGACY_BINARY_NAME}$\"'
  ${OrIf} $4 == "$INSTDIR\${LEGACY_BINARY_NAME} "
  ${OrIf} $4 == "$INSTDIR\${LEGACY_BINARY_NAME}"
  ${OrIf} $4 == '$\"$INSTDIR\${DAYWEAVE_BINARY_NAME}$\" '
  ${OrIf} $4 == '$\"$INSTDIR\${DAYWEAVE_BINARY_NAME}$\"'
  ${OrIf} $4 == "$INSTDIR\${DAYWEAVE_BINARY_NAME} "
  ${OrIf} $4 == "$INSTDIR\${DAYWEAVE_BINARY_NAME}"
    ReadRegStr $5 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${DAYWEAVE_STARTUP_NAME}"
    ${If} $5 == ""
      ; Copy the 12-byte Windows startup approval record only when the new name has none.
      System::Call 'advapi32::RegOpenKeyExW(p 0x80000001, w "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run", i 0, i 3, *p .r0) i .r1'
      ${If} $1 == 0
        System::Call 'advapi32::RegQueryValueExW(p r0, w "${DAYWEAVE_STARTUP_NAME}", p 0, p 0, p 0, *i .r2) i .r1'
        ${If} $1 == 2
          System::Alloc 12
          Pop $3
          StrCpy $2 12
          System::Call 'advapi32::RegQueryValueExW(p r0, w "${LEGACY_STARTUP_NAME}", p 0, *i .r6, p r3, *i r2r2) i .r1'
          ${If} $1 == 0
          ${AndIf} $6 == 3
          ${AndIf} $2 == 12
            System::Call 'advapi32::RegSetValueExW(p r0, w "${DAYWEAVE_STARTUP_NAME}", i 0, i 3, p r3, i 12) i .r1'
            ${If} $1 != 0
              System::Free $3
              System::Call 'advapi32::RegCloseKey(p r0)'
              Abort "无法迁移开机启动状态。旧设置已保留，请关闭旧版后重试。"
            ${EndIf}
          ${ElseIf} $1 != 2
            System::Free $3
            System::Call 'advapi32::RegCloseKey(p r0)'
            Abort "无法读取旧版开机启动状态。旧设置已保留。"
          ${EndIf}
          System::Free $3
        ${ElseIf} $1 != 0
          System::Call 'advapi32::RegCloseKey(p r0)'
          Abort "无法读取开机启动状态。旧设置已保留。"
        ${EndIf}
        System::Call 'advapi32::RegCloseKey(p r0)'
      ${ElseIf} $1 != 2
        Abort "无法打开开机启动设置。旧设置已保留。"
      ${EndIf}
      ClearErrors
      WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${DAYWEAVE_STARTUP_NAME}" '$\"$INSTDIR\${DAYWEAVE_BINARY_NAME}$\" '
      ${If} ${Errors}
        Abort "无法保存开机启动设置。旧设置已保留。"
      ${EndIf}
    ${EndIf}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${LEGACY_STARTUP_NAME}"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "${LEGACY_STARTUP_NAME}"
  ${EndIf}
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

!macro NSIS_HOOK_POSTINSTALL
  Push $4
  Call DayweaveMigrateAutostart
  !insertmacro DayweaveRemoveLegacyInstall "今序" "今序"
  !insertmacro DayweaveRemoveLegacyInstall "jinxu" "${LEGACY_STARTUP_NAME}"
  ; The immediately previous version already used the current display name.
  ; Its registry key is now the current one, so only remove the replaced binary.
  ReadRegStr $4 SHCTX "Software\今序\今序 · Dayweave" ""
  ${If} $4 == $INSTDIR
    Delete "$INSTDIR\${LEGACY_BINARY_NAME}"
  ${EndIf}
  Pop $4
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    DeleteRegKey HKCU "Software\Classes\AppUserModelId\${BUNDLEID}"
    Push $4
    Push $5
    ReadRegStr $4 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${DAYWEAVE_STARTUP_NAME}"
    ${If} $4 == '$\"$INSTDIR\${MAINBINARYNAME}.exe$\" '
    ${OrIf} $4 == '$\"$INSTDIR\${MAINBINARYNAME}.exe$\"'
    ${OrIf} $4 == "$INSTDIR\${MAINBINARYNAME}.exe "
    ${OrIf} $4 == "$INSTDIR\${MAINBINARYNAME}.exe"
      Push "${DAYWEAVE_STARTUP_NAME}"
      Call un.DayweaveGetStartupApprovedState
      Pop $5
      ${If} $DeleteAppDataCheckboxState <> 1
        ${If} $5 == 0
          WriteRegStr HKCU "${MANUPRODUCTKEY}" "AutostartPreference" "1"
        ${ElseIf} $5 == 1
          WriteRegStr HKCU "${MANUPRODUCTKEY}" "AutostartPreference" "0"
        ${EndIf}
      ${EndIf}
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${DAYWEAVE_STARTUP_NAME}"
      ; Keep system approval when data is retained, including when it could not be read.
      ${If} $DeleteAppDataCheckboxState = 1
        DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "${DAYWEAVE_STARTUP_NAME}"
      ${EndIf}
    ${ElseIf} $DeleteAppDataCheckboxState <> 1
      WriteRegStr HKCU "${MANUPRODUCTKEY}" "AutostartPreference" "0"
    ${EndIf}
    Pop $5
    Pop $4
  ${EndIf}
!macroend
