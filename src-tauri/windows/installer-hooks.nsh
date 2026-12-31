; Keep the standard NSIS font, dialog dimensions and wizard artwork.
Caption "$(DayweaveSetupCaption)"
UninstallCaption "$(DayweaveUninstallCaption)"
!define MUI_CUSTOMFUNCTION_GUIINIT DayweaveRestoreLegacyInstallLocation
!define MUI_CUSTOMFUNCTION_ABORT DayweaveOnAbort

LangString DayweaveSetupCaption 2052 "今序 · Dayweave 安装"
LangString DayweaveSetupCaption 1033 "Dayweave Setup"
LangString DayweaveUninstallCaption 2052 "今序 · Dayweave 卸载"
LangString DayweaveUninstallCaption 1033 "Dayweave Uninstall"
LangString DayweaveWelcomeTitle 2052 "欢迎使用今序安装程序"
LangString DayweaveWelcomeTitle 1033 "Welcome to Dayweave Setup"
LangString DayweaveWelcome 2052 "此向导将帮助你安装 今序 · Dayweave。$\r$\n$\r$\n仅为当前用户安装，无需管理员权限。$\r$\n$\r$\n点击“下一步”选择安装位置。"
LangString DayweaveWelcome 1033 "This wizard will install Dayweave for your Windows account. You do not need administrator rights.$\r$\n$\r$\nClick Next to choose where to install Dayweave."
LangString DayweaveUpgradeWelcome 2052 "升级今序后，原有的任务、历史记录和设置都会保留。$\r$\n$\r$\n点击“下一步”确认安装位置。"
LangString DayweaveUpgradeWelcome 1033 "Setup will upgrade Dayweave and keep your local tasks, history and settings.$\r$\n$\r$\nClick Next to confirm the installation folder."
LangString DayweaveDirectorySubtitle 2052 "选择今序的安装文件夹。"
LangString DayweaveDirectorySubtitle 1033 "Choose where to install Dayweave."
LangString DayweaveDirectoryText 2052 "今序将安装到以下文件夹。如需更改位置，请点击“浏览”。$\r$\n$\r$\n点击“下一步”设置快捷方式和开机启动。"
LangString DayweaveDirectoryText 1033 "Dayweave will be installed in the folder below. Click Browse to change it.$\r$\n$\r$\nClick Next to choose shortcuts and startup options."
LangString DayweaveOptionsTitle 2052 "选择安装选项"
LangString DayweaveOptionsTitle 1033 "Installation Options"
LangString DayweaveOptionsSubtitle 2052 "设置今序的快捷方式和启动方式。"
LangString DayweaveOptionsSubtitle 1033 "Choose shortcuts and startup preferences for Dayweave."
LangString DayweaveSetupLead 2052 "确认选项后点击“安装”，或点击“上一步”更改安装位置。"
LangString DayweaveSetupLead 1033 "Click Install to begin, or Back to change the installation folder."
LangString DayweaveUpgradeLead 2052 "确认选项后点击“升级”，或点击“上一步”更改安装位置。"
LangString DayweaveUpgradeLead 1033 "Click Upgrade to continue, or Back to change the installation folder."
LangString DayweaveUpgradeBtn 2052 "升级(&U)"
LangString DayweaveUpgradeBtn 1033 "&Upgrade"
LangString DayweaveShortcutGroupTitle 2052 "快捷方式和启动"
LangString DayweaveShortcutGroupTitle 1033 "Shortcuts and startup"
LangString DayweaveDesktopCheckText 2052 "创建桌面快捷方式(&D)"
LangString DayweaveDesktopCheckText 1033 "Create a &desktop shortcut"
LangString DayweaveStartMenuCheckText 2052 "创建开始菜单快捷方式(&M)"
LangString DayweaveStartMenuCheckText 1033 "Create a Start &menu shortcut"
LangString DayweaveAutostartCheckText 2052 "开机自动启动(&A)"
LangString DayweaveAutostartCheckText 1033 "Start Dayweave &automatically when I sign in"
LangString DayweaveInstalling 2052 "正在安装今序，请稍候。"
LangString DayweaveInstalling 1033 "Please wait while Dayweave is installed."
LangString DayweaveUpgradingTitle 2052 "正在升级"
LangString DayweaveUpgradingTitle 1033 "Upgrading"
LangString DayweaveUpgrading 2052 "正在升级今序，请稍候。"
LangString DayweaveUpgrading 1033 "Please wait while Dayweave is upgraded."
LangString DayweaveFinishTitle 2052 "今序 · Dayweave 安装完成"
LangString DayweaveFinishTitle 1033 "Dayweave has been installed"
LangString DayweaveUpgradeFinishTitle 2052 "今序 · Dayweave 升级完成"
LangString DayweaveUpgradeFinishTitle 1033 "Dayweave has been upgraded"
LangString DayweaveFinishText 2052 "点击“完成”退出安装程序。"
LangString DayweaveFinishText 1033 "Click Finish to close Setup."
LangString DayweaveRunNow 2052 "立即运行今序(&R)"
LangString DayweaveRunNow 1033 "&Run Dayweave now"
LangString DayweaveAbortWarning 2052 "确定要取消安装今序吗？"
LangString DayweaveAbortWarning 1033 "Are you sure you want to cancel Dayweave Setup?"

LangString DayweaveMaintTitle 2052 "维护 今序 · Dayweave"
LangString DayweaveMaintTitle 1033 "Maintain Dayweave"
LangString DayweaveMaintSubtitle 2052 "本机已安装相同版本的今序。"
LangString DayweaveMaintSubtitle 1033 "This version of Dayweave is already installed."
LangString DayweaveMaintLead 2052 "选择需要执行的操作，然后点击“下一步”。"
LangString DayweaveMaintLead 1033 "Choose an action, then click Next."
LangString DayweaveMaintReinstall 2052 "重新安装或修复今序，保留本地数据和设置"
LangString DayweaveMaintReinstall 1033 "Reinstall or repair Dayweave and keep local data and settings"
LangString DayweaveMaintUninstall 2052 "卸载今序，默认保留本地数据"
LangString DayweaveMaintUninstall 1033 "Uninstall Dayweave and keep local data by default"
LangString DayweaveDowngradeTitle 2052 "确认安装旧版"
LangString DayweaveDowngradeTitle 1033 "Confirm Downgrade"
LangString DayweaveDowngradeSubtitle 2052 "本机已安装更新版本的今序。"
LangString DayweaveDowngradeSubtitle 1033 "A newer version of Dayweave is already installed."
LangString DayweaveDowngradeLead 2052 "旧版可能无法读取新版数据。建议先备份数据，再继续安装。"
LangString DayweaveDowngradeLead 1033 "Older versions may not read newer data. Back up your data before continuing."
LangString DayweaveMigrationSubtitle 2052 "本机的今序使用了旧的安装方式。"
LangString DayweaveMigrationSubtitle 1033 "Dayweave was installed with a different installer."
LangString DayweaveMigrationLead 2052 "需要先卸载现有程序。点击“下一步”打开卸载向导。"
LangString DayweaveMigrationLead 1033 "The existing installation must be removed first. Click Next to open the uninstaller."
LangString DayweaveDowngradeUninstall 2052 "先卸载当前版本，再继续安装"
LangString DayweaveDowngradeUninstall 1033 "Uninstall the current version before continuing"
LangString DayweaveDowngradeKeep 2052 "不卸载，直接覆盖安装"
LangString DayweaveDowngradeKeep 1033 "Install over the current version without uninstalling"

LangString DayweaveUninstallTitle 2052 "卸载 今序 · Dayweave"
LangString DayweaveUninstallTitle 1033 "Uninstall Dayweave"
LangString DayweaveUninstallSubtitle 2052 "从本机移除今序。"
LangString DayweaveUninstallSubtitle 1033 "Remove Dayweave from this computer."
LangString DayweaveUninstallLead 2052 "点击“卸载”移除程序。默认保留本地数据，重新安装后仍可使用。"
LangString DayweaveUninstallLead 1033 "Click Uninstall to remove the application. Local data is kept by default."
LangString DayweaveUninstallDirGroup 2052 "卸载目录"
LangString DayweaveUninstallDirGroup 1033 "Uninstall Folder"
LangString DayweaveDeleteDataCheck 2052 "同时删除本地数据（包括任务、历史记录和设置）"
LangString DayweaveDeleteDataCheck 1033 "Also delete local data, including tasks, history and settings"
LangString DayweaveUninstallBtn 2052 "卸载(&U)"
LangString DayweaveUninstallBtn 1033 "&Uninstall"

Var DayweaveInstallFinished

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
