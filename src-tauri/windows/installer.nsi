Target {{installer_target}}
Unicode {{unicode}}
ManifestDPIAware true
; Add in `dpiAwareness` `PerMonitorV2` to manifest for Windows 10 1607+ (note this should not affect lower versions since they should be able to ignore this and pick up `dpiAware` `true` set by `ManifestDPIAware true`)
; Currently undocumented on NSIS's website but is in the Docs folder of source tree, see
; https://github.com/kichik/nsis/blob/5fc0b87b819a9eec006df4967d08e522ddd651c9/Docs/src/attributes.but#L286-L300
; https://github.com/tauri-apps/tauri/pull/10106
ManifestDPIAwareness PerMonitorV2

!if "{{compression}}" == "none"
  SetCompress off
!else
  ; Set the compression algorithm. We default to LZMA.
  SetCompressor /SOLID "{{compression}}"
!endif

; Keep above !include to stay ahead of any plugin command
; see https://github.com/tauri-apps/tauri/pull/15422#discussion_r3289239624
{{#if signed_plugins_path}}
!addplugindir "{{signed_plugins_path}}"
{{else}}
{{#each additional_plugins_paths}}
!addplugindir "{{this}}"
{{/each}}
{{/if}}

!include MUI2.nsh
!include FileFunc.nsh
!include x64.nsh
!include WordFunc.nsh
!include "FileAssociation.nsh"
!include "Win\COM.nsh"
!include "Win\Propkey.nsh"
!include "Win\RestartManager.nsh"
!include "StrFunc.nsh"
${StrCase}
${StrLoc}

; The tauri directory, i.e. the one holding `tauri.conf.json`. Defined here
; rather than with the other defines below because the installer hooks are
; included on the next line and a hook can only use what is already defined,
; and pointing at a file kept next to the config is what a hook needs it for:
;   !define MUI_UNICON "${TAURIDIR}\nsis\uninstall.ico"
{{#if tauri_dir}}
!define TAURIDIR "{{tauri_dir}}"
{{/if}}

{{#if installer_hooks}}
!include "{{installer_hooks}}"
{{/if}}

!define MANUFACTURER "{{manufacturer}}"
!define PRODUCTNAME "{{product_name}}"
!define VERSION "{{version}}"
!define VERSIONWITHBUILD "{{version_with_build}}"
!define HOMEPAGE "{{homepage}}"
!define INSTALLMODE "{{install_mode}}"
!define LICENSE "{{license}}"
!define INSTALLERICON "{{installer_icon}}"
!define SIDEBARIMAGE "{{sidebar_image}}"
!define HEADERIMAGE "{{header_image}}"
!define UNINSTALLERICON "{{uninstaller_icon}}"
!define UNINSTALLERHEADERIMAGE "{{uninstaller_header_image}}"
!define MAINBINARYNAME "{{main_binary_name}}"
!define MAINBINARYSRCPATH "{{main_binary_path}}"
!define BUNDLEID "{{bundle_id}}"
!define COPYRIGHT "{{copyright}}"
!define OUTFILE "{{out_file}}"
!define ARCH "{{arch}}"
!define ALLOWDOWNGRADES "{{allow_downgrades}}"
!define DISPLAYLANGUAGESELECTOR "{{display_language_selector}}"
!define INSTALLWEBVIEW2MODE "{{install_webview2_mode}}"
!define WEBVIEW2INSTALLERARGS "{{webview2_installer_args}}"
!define WEBVIEW2BOOTSTRAPPERPATH "{{webview2_bootstrapper_path}}"
!define WEBVIEW2INSTALLERPATH "{{webview2_installer_path}}"
!define MINIMUMWEBVIEW2VERSION "{{minimum_webview2_version}}"
!define WINDOWSUNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall"
!define UNINSTKEY "${WINDOWSUNINSTKEY}\${PRODUCTNAME}"
!define MANUKEY "Software\${MANUFACTURER}"
!define MANUPRODUCTKEY "${MANUKEY}\${PRODUCTNAME}"
!define UNINSTALLERSIGNCOMMAND "{{uninstaller_sign_cmd}}"
!define ESTIMATEDSIZE "{{estimated_size}}"
!define STARTMENUFOLDER "{{start_menu_folder}}"

# additional plugins
;
; Keep above the includes below, they use plugin commands
!addplugindir "${ADDITIONALPLUGINSPATH}"

; Command line flags, set to 1 when the flag was passed to the installer
Var PassiveMode    ; /P
Var UpdateMode     ; /UPDATE
Var NoShortcutMode ; /NS

; Start menu folder picked in the start menu page,
; also used by the uninstaller to find the shortcut to delete
Var AppStartMenuFolder

; Uninstall registry key of a previous WiX installation,
; empty when we are not migrating away from WiX
Var WixUninstallKey

; Install directory of a previous installation, read from the registry
Var PreviousInstallDir

; Main binary name of a previous installation, read from the registry.
; We used to use the product name as main binary name,
; so this is not necessarily `${MAINBINARYNAME}.exe`
Var OldMainBinaryName

; Install directory passed with `/D=`, empty if there is none.
; Kept because `MULTIUSER_INIT` overwrites $INSTDIR when install mode is `both`
Var CmdLineInstallDir

; Version of a previous installation, empty if there is none
Var ExistingVersion

; How ${VERSION} compares to the version of a previous installation,
; 0 if equal, 1 if we are upgrading and -1 if we are downgrading
Var VersionCompareResult

; Macros and variables only, with no instructions and no dependency on installer
; state, so that they stay safe to include from anywhere in a template
!include "console.nsh"
!include "context.nsh"
!include "dpi.nsh"
!include "process.nsh"
!include "shell.nsh"

; Functions built on top of the macros above
!include "shortcuts.nsh"

Name "${PRODUCTNAME}"
BrandingText "${COPYRIGHT}"
OutFile "${OUTFILE}"

; We don't actually use this value as default install path,
; it's just for nsis to append the product name folder in the directory selector
; https://nsis.sourceforge.io/Reference/InstallDir
!define PLACEHOLDER_INSTALL_DIR "placeholder\${PRODUCTNAME}"
InstallDir "${PLACEHOLDER_INSTALL_DIR}"

VIProductVersion "${VERSIONWITHBUILD}"
VIAddVersionKey "ProductName" "${PRODUCTNAME}"
VIAddVersionKey "FileDescription" "${PRODUCTNAME}"
VIAddVersionKey "LegalCopyright" "${COPYRIGHT}"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"

; Uninstaller signing command
!if "${UNINSTALLERSIGNCOMMAND}" != ""
  !uninstfinalize '${UNINSTALLERSIGNCOMMAND}'
!endif

; Handle install mode, `perUser`, `perMachine` or `both`
!if "${INSTALLMODE}" == "perMachine"
  RequestExecutionLevel admin
!endif

!if "${INSTALLMODE}" == "currentUser"
  RequestExecutionLevel user
!endif

!if "${INSTALLMODE}" == "both"
  !define MULTIUSER_MUI
  !define MULTIUSER_INSTALLMODE_INSTDIR "${PRODUCTNAME}"
  !define MULTIUSER_INSTALLMODE_COMMANDLINE
  !if "${ARCH}" == "x64"
    !define MULTIUSER_USE_PROGRAMFILES64
  !else if "${ARCH}" == "arm64"
    !define MULTIUSER_USE_PROGRAMFILES64
  !endif
  !define MULTIUSER_INSTALLMODE_DEFAULT_REGISTRY_KEY "${UNINSTKEY}"
  !define MULTIUSER_INSTALLMODE_DEFAULT_REGISTRY_VALUENAME "CurrentUser"
  !define MULTIUSER_INSTALLMODEPAGE_SHOWUSERNAME
  !define MULTIUSER_INSTALLMODE_FUNCTION SetMultiUserInstallLocation
  !define MULTIUSER_EXECUTIONLEVEL Highest
  !include MultiUser.nsh
!endif

; Installer icon, unless an installer hook already defined one
!if "${INSTALLERICON}" != ""
  !ifndef MUI_ICON
    !define MUI_ICON "${INSTALLERICON}"
  !endif
!endif

; Direction A: no sidebar or header bitmap logos (window titlebar icon only)

; Uninstaller icon, unless an installer hook already defined one
!if "${UNINSTALLERICON}" != ""
  !ifndef MUI_UNICON
    !define MUI_UNICON "${UNINSTALLERICON}"
  !endif
!endif

; Define registry key to store installer language
!define MUI_LANGDLL_REGISTRY_ROOT "HKCU"
!define MUI_LANGDLL_REGISTRY_KEY "${MANUPRODUCTKEY}"
!define MUI_LANGDLL_REGISTRY_VALUENAME "Installer Language"

; Installer pages (Direction A: no Welcome page, no sidebar, full-width native pages)
; 1. License Page (if defined)
!if "${LICENSE}" != ""
  !define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
  !insertmacro MUI_PAGE_LICENSE "${LICENSE}"
!endif

; 2. Install mode (if it is set to `both`)
!if "${INSTALLMODE}" == "both"
  !define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
  !insertmacro MULTIUSER_PAGE_INSTALLMODE
!endif

; 3. Existing-installation handling:
;    - Upgrading an existing NSIS install skips straight to Install Options for direct in-place upgrade
;    - Same-version reinstall offers Repair/Reinstall vs Uninstall
;    - Downgrading (or migrating from WiX) asks to uninstall the existing version first
Page custom DayweavePageReinstall DayweaveLeaveReinstall

; 4. Install options page: install directory + Desktop & Start Menu shortcut checkboxes
Page custom PageInstallOptions PageLeaveInstallOptions

; 5. Installation progress page (fitted to the compacted dialog container)
!define MUI_PAGE_CUSTOMFUNCTION_SHOW DayweaveFitInstFiles
!insertmacro MUI_PAGE_INSTFILES

; 6. Full-width Finish page (no sidebar, no duplicate logos)
Page custom PageFinish PageLeaveFinish

; User choices captured on Reinstall / InstallOptions / Finish pages
Var DayweaveCreateDesktop
Var DayweaveCreateStartMenu
Var DayweaveAutostart
Var DayweaveInitialAutostart
Var DayweaveAutostartInitialized
Var DayweaveRunAfterInstall
Var DayweaveUpgradeMode
Var DayweaveReinstallChoice
Var DayweaveReinstallPageShown

; Kept for Tauri's generated language files (SimpChinese.nsh / English.nsh) which interpolate `$ExistingVersionKind`
Var ExistingVersionKind

; WiX lookup & uninstall state
Var WixSearchIndex
Var WixSearchKey
Var WixDisplayName
Var WixPublisher
Var WixUninstallString
Var WixMsiexecOffset
Var WixSearchResult
Var ExistingUninstallKeyValue
Var ExistingUninstallString
Var UninstallCommand
Var UninstallExitCode

Var DayweaveReinstDialog
Var DayweaveReinstLead
Var DayweaveReinstRadio1
Var DayweaveReinstRadio2
Var DayweaveOptsDialog
Var DayweaveOptsLead
Var DayweaveDirGroup
Var DayweaveDirEdit
Var DayweaveDirBrowse
Var DayweaveSpaceReqLabel
Var DayweaveSpaceAvailLabel
Var DayweaveShortcutGroup
Var DayweaveDesktopCheck
Var DayweaveStartMenuCheck
Var DayweaveAutostartCheck
Var DayweaveFinishDialog
Var DayweaveFinishLead
Var DayweaveRunCheck

; Looks for a previous WiX installation and sets `$WixSearchResult` to its uninstall registry key.
Function FindWixInstall
  StrCpy $WixSearchResult ""
  StrCpy $WixSearchIndex 0
  wix_loop:
    EnumRegKey $WixSearchKey HKLM "${WINDOWSUNINSTKEY}" $WixSearchIndex
    StrCmp $WixSearchKey "" wix_loop_done
    IntOp $WixSearchIndex $WixSearchIndex + 1
    ReadRegStr $WixDisplayName HKLM "${WINDOWSUNINSTKEY}\$WixSearchKey" "DisplayName"
    ReadRegStr $WixPublisher HKLM "${WINDOWSUNINSTKEY}\$WixSearchKey" "Publisher"
    StrCmp "$WixDisplayName$WixPublisher" "${PRODUCTNAME}${MANUFACTURER}" 0 wix_loop
    ReadRegStr $WixUninstallString HKLM "${WINDOWSUNINSTKEY}\$WixSearchKey" "UninstallString"
    ${StrCase} $WixUninstallString $WixUninstallString "L"
    ${StrLoc} $WixMsiexecOffset $WixUninstallString "msiexec" ">"
    StrCmp $WixMsiexecOffset 0 0 wix_loop_done
    StrCpy $WixSearchResult "${WINDOWSUNINSTKEY}\$WixSearchKey"
  wix_loop_done:
FunctionEnd

Function DayweaveOnReinstRadioClick
  Push $0
  ${NSD_GetState} $DayweaveReinstRadio1 $0
  ${If} $0 = ${BST_CHECKED}
    StrCpy $DayweaveReinstallChoice 1
  ${Else}
    StrCpy $DayweaveReinstallChoice 2
  ${EndIf}
  Pop $0
FunctionEnd

Function DayweavePageReinstall
  StrCpy $DayweaveUpgradeMode 0
  StrCpy $DayweaveReinstallPageShown 0
  StrCpy $WixUninstallKey ""
  StrCpy $ExistingVersion ""
  StrCpy $ExistingVersionKind "$(older)"
  StrCpy $VersionCompareResult ""
  StrCpy $DayweaveReinstRadio1 0
  StrCpy $DayweaveReinstRadio2 0

  Call FindWixInstall
  ${If} $WixSearchResult != ""
    StrCpy $WixUninstallKey "$WixSearchResult"
    ReadRegStr $ExistingVersion HKLM "$WixUninstallKey" "DisplayVersion"
  ${Else}
    ReadRegStr $ExistingUninstallKeyValue SHCTX "${UNINSTKEY}" ""
    ReadRegStr $ExistingUninstallString SHCTX "${UNINSTKEY}" "UninstallString"
    ${If} "$ExistingUninstallKeyValue$ExistingUninstallString" == ""
      Abort
    ${EndIf}
    ReadRegStr $ExistingVersion SHCTX "${UNINSTKEY}" "DisplayVersion"
  ${EndIf}

  ${If} $ExistingVersion == ""
    StrCpy $ExistingVersionKind "$(unknown)"
  ${EndIf}

  nsis_tauri_utils::SemverCompare "${VERSION}" $ExistingVersion
  Pop $VersionCompareResult

  ; Direct in-place upgrade for NSIS installs when installing a newer version:
  ; no extra uninstall choice screen and no separate uninstaller popup.
  ${If} $WixUninstallKey == ""
  ${AndIf} $VersionCompareResult = 1
    StrCpy $DayweaveUpgradeMode 1
    Abort
  ${EndIf}

  ; Passive or update mode never shows interactive choice UI.
  ${If} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
    ${If} $WixUninstallKey != ""
      Call DayweaveLeaveReinstall
    ${EndIf}
    Abort
  ${EndIf}

  ${If} $VersionCompareResult <> 0
  ${AndIf} $VersionCompareResult <> -1
  ${AndIf} $WixUninstallKey == ""
    Abort
  ${EndIf}

  StrCpy $DayweaveReinstallPageShown 1
  SendMessage $mui.Button.Next ${WM_SETTEXT} 0 "STR:$(^NextBtn)"

  nsDialogs::Create 1018
  Pop $DayweaveReinstDialog
  ${If} $DayweaveReinstDialog == error
    Abort
  ${EndIf}
  ${IfThen} $(^RTL) = 1 ${|} nsDialogs::SetRTL $(^RTL) ${|}

  ${If} $WixUninstallKey != ""
    !insertmacro MUI_HEADER_TEXT "$(DayweaveMaintTitle)" "$(DayweaveDowngradeSubtitle)"
    ${NSD_CreateLabel} 0 0 100% 30u "$(DayweaveDowngradeLeadPrefix)$ExistingVersion$(DayweaveDowngradeLeadMid)${VERSION}$(DayweaveDowngradeLeadSuffix)"
    Pop $DayweaveReinstLead
    ${NSD_CreateRadioButton} 10u 40u -10u 14u "$(DayweaveDowngradeUninstall)"
    Pop $DayweaveReinstRadio1
    ${NSD_Check} $DayweaveReinstRadio1
    StrCpy $DayweaveReinstallChoice 1
  ${ElseIf} $VersionCompareResult = 0
    !insertmacro MUI_HEADER_TEXT "$(DayweaveMaintTitle)" "$(DayweaveMaintSubtitle)"
    ${NSD_CreateLabel} 0 0 100% 24u "$(DayweaveMaintLeadPrefix)${VERSION}$(DayweaveMaintLeadSuffix)"
    Pop $DayweaveReinstLead

    ${NSD_CreateRadioButton} 10u 34u -10u 14u "$(DayweaveMaintReinstall)"
    Pop $DayweaveReinstRadio1
    ${NSD_OnClick} $DayweaveReinstRadio1 DayweaveOnReinstRadioClick

    ${NSD_CreateRadioButton} 10u 54u -10u 14u "$(DayweaveMaintUninstall)"
    Pop $DayweaveReinstRadio2
    ${NSD_OnClick} $DayweaveReinstRadio2 DayweaveOnReinstRadioClick

    ${If} $DayweaveReinstallChoice <> 2
      ${NSD_Check} $DayweaveReinstRadio1
      StrCpy $DayweaveReinstallChoice 1
    ${Else}
      ${NSD_Check} $DayweaveReinstRadio2
    ${EndIf}
  ${Else}
    ; Downgrading ($VersionCompareResult = -1)
    !insertmacro MUI_HEADER_TEXT "$(DayweaveDowngradeTitle)" "$(DayweaveDowngradeSubtitle)"
    ${NSD_CreateLabel} 0 0 100% 32u "$(DayweaveDowngradeLeadPrefix)$ExistingVersion$(DayweaveDowngradeLeadMid)${VERSION}$(DayweaveDowngradeLeadSuffix)"
    Pop $DayweaveReinstLead

    ${NSD_CreateRadioButton} 10u 42u -10u 14u "$(DayweaveDowngradeUninstall)"
    Pop $DayweaveReinstRadio1
    ${NSD_OnClick} $DayweaveReinstRadio1 DayweaveOnReinstRadioClick

    !if "${ALLOWDOWNGRADES}" == "true"
      ${NSD_CreateRadioButton} 10u 62u -10u 14u "$(DayweaveDowngradeKeep)"
      Pop $DayweaveReinstRadio2
      ${NSD_OnClick} $DayweaveReinstRadio2 DayweaveOnReinstRadioClick
      ${If} $DayweaveReinstallChoice <> 2
        ${NSD_Check} $DayweaveReinstRadio1
        StrCpy $DayweaveReinstallChoice 1
      ${Else}
        ${NSD_Check} $DayweaveReinstRadio2
      ${EndIf}
    !else
      ${NSD_Check} $DayweaveReinstRadio1
      StrCpy $DayweaveReinstallChoice 1
    !endif
  ${EndIf}

  ${NSD_SetFocus} $DayweaveReinstRadio1
  nsDialogs::Show
FunctionEnd

Function DayweaveLeaveReinstall
  ; Migrating from WiX always uninstalls first
  ${If} $WixUninstallKey != ""
    Goto dayweave_reinst_uninstall
  ${EndIf}

  ${If} $VersionCompareResult = 0
    ${If} $DayweaveReinstallChoice = 1
      Goto dayweave_reinst_done
    ${Else}
      Goto dayweave_reinst_uninstall
    ${EndIf}
  ${ElseIf} $VersionCompareResult = -1
    !if "${ALLOWDOWNGRADES}" == "true"
      ${If} $DayweaveReinstallChoice = 2
        Goto dayweave_reinst_done
      ${EndIf}
    !endif
    Goto dayweave_reinst_uninstall
  ${Else}
    Goto dayweave_reinst_done
  ${EndIf}

  dayweave_reinst_uninstall:
    HideWindow
    ClearErrors

    ${If} $WixUninstallKey != ""
      ReadRegStr $UninstallCommand HKLM "$WixUninstallKey" "UninstallString"
      ExecWait '$UninstallCommand' $UninstallExitCode
    ${Else}
      ReadRegStr $PreviousInstallDir SHCTX "${MANUPRODUCTKEY}" ""
      ReadRegStr $UninstallCommand SHCTX "${UNINSTKEY}" "UninstallString"
      ${IfThen} $UpdateMode = 1 ${|} StrCpy $UninstallCommand "$UninstallCommand /UPDATE" ${|}
      ${IfThen} $PassiveMode = 1 ${|} StrCpy $UninstallCommand "$UninstallCommand /P" ${|}
      StrCpy $UninstallCommand "$UninstallCommand _?=$PreviousInstallDir"
      ExecWait '$UninstallCommand' $UninstallExitCode
    ${EndIf}

    BringToFront

    ${IfThen} ${Errors} ${|} StrCpy $UninstallExitCode 2 ${|}

    ${If} $UninstallExitCode <> 0
    ${OrIf} ${FileExists} "$PreviousInstallDir\${MAINBINARYNAME}.exe"
      ${If} $WixUninstallKey != ""
      ${AndIf} $UninstallExitCode = 1602
        Abort
      ${EndIf}
      ${If} $UninstallExitCode = 1
        Abort
      ${EndIf}
      MessageBox MB_ICONEXCLAMATION "$(unableToUninstall)"
      Abort
    ${EndIf}

    ${If} $WixUninstallKey == ""
    ${AndIf} $PreviousInstallDir != ""
      Delete "$PreviousInstallDir\uninstall.exe"
      RMDir "$PreviousInstallDir"
    ${EndIf}

    ; On same-version maintenance, choosing Uninstall ends after uninstalling cleanly.
    ${If} $WixUninstallKey == ""
    ${AndIf} $VersionCompareResult = 0
    ${AndIf} $DayweaveReinstallChoice = 2
      StrCpy $DayweaveInstallFinished 1
      Quit
    ${EndIf}

  dayweave_reinst_done:
FunctionEnd

Function DayweaveUpdateAvailSpace
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  ${NSD_GetText} $DayweaveDirEdit $0
  ${If} $0 == ""
    EnableWindow $mui.Button.Next 0
    SendMessage $DayweaveSpaceAvailLabel ${WM_SETTEXT} 0 "STR:$(DayweaveSpaceAvailUnknown)"
    Goto dayweave_space_done
  ${EndIf}
  EnableWindow $mui.Button.Next 1
  ; Extract drive root (e.g. "C:\") from path
  StrCpy $1 $0 3
  StrCpy $2 $1 2 1
  ${If} $2 != ":\"
    SendMessage $DayweaveSpaceAvailLabel ${WM_SETTEXT} 0 "STR:$(DayweaveSpaceAvailUnknown)"
    Goto dayweave_space_done
  ${EndIf}
  ${DriveSpace} "$1" "/D=F /S=M" $3
  ${If} $3 == ""
    SendMessage $DayweaveSpaceAvailLabel ${WM_SETTEXT} 0 "STR:$(DayweaveSpaceAvailUnknown)"
  ${ElseIf} $3 >= 1024
    IntOp $4 $3 * 10
    IntOp $4 $4 / 1024
    IntOp $2 $4 / 10
    IntOp $4 $4 % 10
    SendMessage $DayweaveSpaceAvailLabel ${WM_SETTEXT} 0 "STR:$(DayweaveSpaceAvailPrefix)$2.$4 GB"
  ${Else}
    SendMessage $DayweaveSpaceAvailLabel ${WM_SETTEXT} 0 "STR:$(DayweaveSpaceAvailPrefix)$3 MB"
  ${EndIf}
  dayweave_space_done:
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

Function DayweaveOnDirChange
  Call DayweaveUpdateAvailSpace
FunctionEnd

Function DayweaveOnBrowseDir
  Push $0
  Push $1
  Push $2
  ${NSD_GetText} $DayweaveDirEdit $0
  nsDialogs::SelectFolderDialog "$(DayweaveBrowseTitle)" "$0"
  Pop $1
  ${If} $1 != "error"
  ${AndIf} $1 != ""
    StrLen $2 $1
    ${If} $2 > 3
      StrCpy $0 $1 1 -1
      ${If} $0 == "\"
        IntOp $2 $2 - 1
        StrCpy $1 $1 $2
      ${EndIf}
    ${EndIf}
    ${GetFileName} "$1" $0
    ${If} $0 != "${PRODUCTNAME}"
      StrCpy $0 $1 1 -1
      ${If} $0 == "\"
        StrCpy $1 "$1${PRODUCTNAME}"
      ${Else}
        StrCpy $1 "$1\${PRODUCTNAME}"
      ${EndIf}
    ${EndIf}
    ${NSD_SetText} $DayweaveDirEdit "$1"
    Call DayweaveUpdateAvailSpace
  ${EndIf}
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

Function DayweaveInitAutostartChoice
  ${If} $DayweaveAutostartInitialized = 1
    Return
  ${EndIf}
  StrCpy $DayweaveAutostartInitialized 1
  Push $0
  Push $1
  StrCpy $DayweaveAutostart 0
  Push "${DAYWEAVE_STARTUP_NAME}"
  Call DayweaveGetStartupApprovedState
  Pop $1
  ${If} $1 == 0
    ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${DAYWEAVE_STARTUP_NAME}"
    ${If} $0 != ""
      StrCpy $DayweaveAutostart 1
    ${Else}
      ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${LEGACY_STARTUP_NAME}"
      ${If} $0 != ""
        Push "${LEGACY_STARTUP_NAME}"
        Call DayweaveGetStartupApprovedState
        Pop $1
        ${If} $1 == 0
          StrCpy $DayweaveAutostart 1
        ${EndIf}
      ${Else}
        ReadRegStr $0 HKCU "${MANUPRODUCTKEY}" "AutostartPreference"
        ${If} $0 == "1"
          StrCpy $DayweaveAutostart 1
        ${EndIf}
      ${EndIf}
    ${EndIf}
  ${EndIf}
  StrCpy $DayweaveInitialAutostart $DayweaveAutostart
  Pop $1
  Pop $0
FunctionEnd

Function PageInstallOptions
  ${If} $PassiveMode = 1
    Abort
  ${EndIf}
  Call DayweaveInitAutostartChoice

  ${If} $DayweaveReinstallPageShown = 1
    ShowWindow $mui.Button.Back ${SW_SHOW}
  ${Else}
    ShowWindow $mui.Button.Back ${SW_HIDE}
  ${EndIf}

  ${If} $DayweaveUpgradeMode = 1
    !insertmacro MUI_HEADER_TEXT "$(DayweaveUpgradeTitle)" "$(DayweaveUpgradeSubtitle)"
    SendMessage $mui.Button.Next ${WM_SETTEXT} 0 "STR:$(DayweaveUpgradeBtn)"
  ${Else}
    !insertmacro MUI_HEADER_TEXT "$(DayweaveSetupTitle)" "$(DayweaveSetupSubtitle)"
    SendMessage $mui.Button.Next ${WM_SETTEXT} 0 "STR:$(DayweaveInstallBtn)"
  ${EndIf}

  nsDialogs::Create 1018
  Pop $DayweaveOptsDialog
  ${If} $DayweaveOptsDialog == error
    Abort
  ${EndIf}
  ${IfThen} $(^RTL) = 1 ${|} nsDialogs::SetRTL $(^RTL) ${|}

  ${If} $DayweaveUpgradeMode = 1
  ${AndIf} $ExistingVersion != ""
    ${NSD_CreateLabel} 0 0 100% 18u "$(DayweaveUpgradeLeadPrefix)$ExistingVersion$(DayweaveUpgradeLeadMid)${VERSION}$(DayweaveUpgradeLeadSuffix)"
  ${Else}
    ${NSD_CreateLabel} 0 0 100% 18u "$(DayweaveSetupLead)"
  ${EndIf}
  Pop $DayweaveOptsLead

  ${NSD_CreateGroupBox} 0 20u 100% 44u "$(DayweaveDirGroupTitle)"
  Pop $DayweaveDirGroup

  ${NSD_CreateDirRequest} 9u 31u -68u 14u "$INSTDIR"
  Pop $DayweaveDirEdit
  ${NSD_OnChange} $DayweaveDirEdit DayweaveOnDirChange

  ${NSD_CreateBrowseButton} -54u 30u 45u 15u "$(DayweaveBrowseBtn)"
  Pop $DayweaveDirBrowse
  ${NSD_OnClick} $DayweaveDirBrowse DayweaveOnBrowseDir

  Push $0
  IntOp $0 ${ESTIMATEDSIZE} + 512
  IntOp $0 $0 / 1024
  ${If} $0 < 1
    StrCpy $0 1
  ${EndIf}
  ${NSD_CreateLabel} 9u 49u 110u 10u "$(DayweaveSpaceReqPrefix)$0 MB"
  Pop $DayweaveSpaceReqLabel
  Pop $0

  ${NSD_CreateLabel} 124u 49u 130u 10u ""
  Pop $DayweaveSpaceAvailLabel
  Call DayweaveUpdateAvailSpace

  ${NSD_CreateGroupBox} 0 68u 100% 42u "$(DayweaveShortcutGroupTitle)"
  Pop $DayweaveShortcutGroup

  ${NSD_CreateCheckbox} 9u 80u 105u 12u "$(DayweaveDesktopCheckText)"
  Pop $DayweaveDesktopCheck
  ${If} $DayweaveCreateDesktop = 1
    ${NSD_Check} $DayweaveDesktopCheck
  ${EndIf}

  ${NSD_CreateCheckbox} 120u 80u 135u 12u "$(DayweaveStartMenuCheckText)"
  Pop $DayweaveStartMenuCheck
  ${If} $DayweaveCreateStartMenu = 1
    ${NSD_Check} $DayweaveStartMenuCheck
  ${EndIf}

  ${NSD_CreateCheckbox} 9u 95u 240u 12u "$(DayweaveAutostartCheckText)"
  Pop $DayweaveAutostartCheck
  ${If} $DayweaveAutostart = 1
    ${NSD_Check} $DayweaveAutostartCheck
  ${EndIf}

  nsDialogs::Show
FunctionEnd

Function PageLeaveInstallOptions
  Push $0
  ${NSD_GetText} $DayweaveDirEdit $0
  ${If} $0 == ""
    Pop $0
    Abort
  ${EndIf}
  StrCpy $INSTDIR "$0"

  ${NSD_GetState} $DayweaveDesktopCheck $0
  ${If} $0 = ${BST_CHECKED}
    StrCpy $DayweaveCreateDesktop 1
  ${Else}
    StrCpy $DayweaveCreateDesktop 0
  ${EndIf}

  ${NSD_GetState} $DayweaveStartMenuCheck $0
  ${If} $0 = ${BST_CHECKED}
    StrCpy $DayweaveCreateStartMenu 1
  ${Else}
    StrCpy $DayweaveCreateStartMenu 0
  ${EndIf}

  ${NSD_GetState} $DayweaveAutostartCheck $0
  StrCpy $DayweaveAutostart 0
  ${If} $0 = ${BST_CHECKED}
    StrCpy $DayweaveAutostart 1
  ${EndIf}
  Pop $0
FunctionEnd

Function PageFinish
  ${If} $PassiveMode = 1
    Abort
  ${EndIf}

  StrCpy $DayweaveInstallFinished 1
  !insertmacro MUI_HEADER_TEXT "$(DayweaveFinishTitle)" "$(DayweaveFinishSubtitle)"
  EnableWindow $mui.Button.Back 0
  EnableWindow $mui.Button.Cancel 0
  SendMessage $mui.Button.Next ${WM_SETTEXT} 0 "STR:$(DayweaveFinishBtn)"

  nsDialogs::Create 1018
  Pop $DayweaveFinishDialog
  ${If} $DayweaveFinishDialog == error
    Abort
  ${EndIf}
  ${IfThen} $(^RTL) = 1 ${|} nsDialogs::SetRTL $(^RTL) ${|}

  ${NSD_CreateLabel} 0 4u 100% 24u "$(DayweaveFinishText)"
  Pop $DayweaveFinishLead

  ${NSD_CreateCheckbox} 0 36u 100% 12u "$(DayweaveRunNow)"
  Pop $DayweaveRunCheck
  ${If} $DayweaveRunAfterInstall = 1
    ${NSD_Check} $DayweaveRunCheck
  ${EndIf}

  nsDialogs::Show
FunctionEnd

Function PageLeaveFinish
  Push $0
  ${NSD_GetState} $DayweaveRunCheck $0
  ${If} $0 = ${BST_CHECKED}
    StrCpy $DayweaveRunAfterInstall 1
    Call RunMainBinary
  ${Else}
    StrCpy $DayweaveRunAfterInstall 0
  ${EndIf}
  Pop $0
FunctionEnd

Function RunMainBinary
  nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" ""
FunctionEnd

; Uninstaller Pages
; 1. Custom responsive Confirm uninstall page (fits compacted 1018 container cleanly)
Var DeleteAppDataCheckboxState
Var DayweaveUninstDialog
Var DayweaveUninstLead
Var DayweaveUninstDirGroup
Var DayweaveUninstDirEdit
Var DayweaveDeleteDataCheck

UninstPage custom un.PageUninstallConfirm un.PageLeaveUninstallConfirm

; 2. Uninstalling Page (fitted to compacted 1018 container)
!define MUI_PAGE_CUSTOMFUNCTION_SHOW un.DayweaveFitInstFiles
!insertmacro MUI_UNPAGE_INSTFILES

Function un.PageUninstallConfirm
  ${If} $PassiveMode = 1
    Abort
  ${EndIf}

  !insertmacro MUI_HEADER_TEXT "$(DayweaveUninstallTitle)" "$(DayweaveUninstallSubtitle)"
  SendMessage $mui.Button.Next ${WM_SETTEXT} 0 "STR:$(DayweaveUninstallBtn)"

  nsDialogs::Create 1018
  Pop $DayweaveUninstDialog
  ${If} $DayweaveUninstDialog == error
    Abort
  ${EndIf}
  ${IfThen} $(^RTL) = 1 ${|} nsDialogs::SetRTL $(^RTL) ${|}

  ${NSD_CreateLabel} 0 0 100% 22u "$(DayweaveUninstallLead)"
  Pop $DayweaveUninstLead

  ${NSD_CreateGroupBox} 0 26u 100% 36u "$(DayweaveUninstallDirGroup)"
  Pop $DayweaveUninstDirGroup

  ${NSD_CreateText} 9u 40u -18u 14u "$INSTDIR"
  Pop $DayweaveUninstDirEdit
  SendMessage $DayweaveUninstDirEdit ${EM_SETREADONLY} 1 0

  ${NSD_CreateCheckbox} 0 72u 100% 14u "$(DayweaveDeleteDataCheck)"
  Pop $DayweaveDeleteDataCheck
  ${If} $DeleteAppDataCheckboxState = 1
    ${NSD_Check} $DayweaveDeleteDataCheck
  ${EndIf}

  nsDialogs::Show
FunctionEnd

Function un.PageLeaveUninstallConfirm
  Push $0
  ${NSD_GetState} $DayweaveDeleteDataCheck $0
  ${If} $0 = ${BST_CHECKED}
    StrCpy $DeleteAppDataCheckboxState 1
  ${Else}
    StrCpy $DeleteAppDataCheckboxState 0
  ${EndIf}
  Pop $0
FunctionEnd

;Languages
; PageReinstall reads the misspelled `choowHowToInstall` as a fallback, and makensis warns
; about a language string that is read but never set, so default it to an empty string for
; every language. This runs before the language files are included, so a custom language
; file that only defines the old spelling overrides the default and the fallback shows its
; text. `0` as the language id means the language inserted right above.
; TODO: remove the `choowHowToInstall` fallback in a future major version
{{#each languages}}
!insertmacro MUI_LANGUAGE "{{this}}"
LangString choowHowToInstall 0 ""
{{/each}}
!insertmacro MUI_RESERVEFILE_LANGDLL
{{#each language_files}}
  !include "{{this}}"
{{/each}}

Function .onInit
  ${GetOptions} $CMDLINE "/P" $PassiveMode
  ${IfNot} ${Errors}
    StrCpy $PassiveMode 1
  ${EndIf}

  StrCpy $DayweaveCreateDesktop 1
  StrCpy $DayweaveCreateStartMenu 1
  StrCpy $DayweaveRunAfterInstall 1
  StrCpy $DayweaveAutostart 0
  StrCpy $DayweaveInitialAutostart 0
  StrCpy $DayweaveAutostartInitialized 0
  StrCpy $DayweaveInstallFinished 0

  ${GetOptions} $CMDLINE "/NS" $NoShortcutMode
  ${IfNot} ${Errors}
    StrCpy $NoShortcutMode 1
    StrCpy $DayweaveCreateDesktop 0
    StrCpy $DayweaveCreateStartMenu 0
  ${EndIf}

  ${GetOptions} $CMDLINE "/UPDATE" $UpdateMode
  ${IfNot} ${Errors}
    StrCpy $UpdateMode 1
  ${EndIf}

  !if "${DISPLAYLANGUAGESELECTOR}" == "true"
    !insertmacro MUI_LANGDLL_DISPLAY
  !endif

  !insertmacro SetContext

  ${If} $INSTDIR != "${PLACEHOLDER_INSTALL_DIR}"
    ; Remember the install dir passed with `/D=`,
    ; `MULTIUSER_INIT` overwrites $INSTDIR when install mode is `both`
    StrCpy $CmdLineInstallDir $INSTDIR
  ${Else}
    ; Set default install location
    !if "${INSTALLMODE}" == "perMachine"
      ${If} ${RunningX64}
        !if "${ARCH}" == "x64"
          StrCpy $INSTDIR "$PROGRAMFILES64\${PRODUCTNAME}"
        !else if "${ARCH}" == "arm64"
          StrCpy $INSTDIR "$PROGRAMFILES64\${PRODUCTNAME}"
        !else
          StrCpy $INSTDIR "$PROGRAMFILES32\${PRODUCTNAME}"
        !endif
      ${Else}
        StrCpy $INSTDIR "$PROGRAMFILES\${PRODUCTNAME}"
      ${EndIf}
    !else if "${INSTALLMODE}" == "currentUser"
      StrCpy $INSTDIR "$LOCALAPPDATA\${PRODUCTNAME}"
    !endif

    Call RestorePreviousInstallLocation
  ${EndIf}


  !if "${INSTALLMODE}" == "both"
    !insertmacro MULTIUSER_INIT
  !endif

  ; Abort downgrades if they are disabled, in the modes that skip the reinstall page choice:
  ; silent, passive and update
  !if "${ALLOWDOWNGRADES}" == "false"
  ${If} ${Silent}
  ${OrIf} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
    ; Compare with the same installation the reinstall page would: a WiX one first
    Call FindWixInstall
    ${If} $WixSearchResult != ""
      ReadRegStr $ExistingVersion HKLM "$WixSearchResult" "DisplayVersion"
    ${Else}
      ReadRegStr $ExistingVersion SHCTX "${UNINSTKEY}" "DisplayVersion"
    ${EndIf}
    nsis_tauri_utils::SemverCompare "${VERSION}" $ExistingVersion
    Pop $VersionCompareResult
    ; If downgrading
    ${If} $VersionCompareResult = -1
      ${If} ${Silent}
        !insertmacro WriteErrorToConsole "$(silentDowngrades)"
      ${Else}
        MessageBox MB_ICONSTOP "$(silentDowngrades)"
      ${EndIf}
      Abort
    ${EndIf}
  ${EndIf}
  !endif
FunctionEnd

; Sections run in the order they are declared,
; so this has to stay above `Section Install`
!include "webview2.nsh"

; Size of the installation in KB and the amount of files and directories
; it contains, only the size is used but `${GetSize}` needs all three
Var InstalledSize
Var InstalledFileCount
Var InstalledDirCount

Section Install
  ; Capture previous install directory before overwriting registry, to clean up on folder relocation
  ReadRegStr $PreviousInstallDir SHCTX "${MANUPRODUCTKEY}" ""

  SetOutPath $INSTDIR

  !ifmacrodef NSIS_HOOK_PREINSTALL
    !insertmacro NSIS_HOOK_PREINSTALL
  !endif

  ${If} $PreviousInstallDir != ""
  ${AndIf} $PreviousInstallDir != $INSTDIR
    !insertmacro CheckIfAppIsRunning "$PreviousInstallDir\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
  ${EndIf}
  !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"

  ; Copy main executable
  File "${MAINBINARYSRCPATH}"

  ; Copy resources
  {{#each resources_dirs}}
    CreateDirectory "$INSTDIR\\{{this}}"
  {{/each}}
  {{#each resources}}
    File /a "/oname={{this.[1]}}" "{{no-escape @key}}"
  {{/each}}

  ; Copy external binaries
  {{#each binaries}}
    File /a "/oname={{this}}" "{{no-escape @key}}"
  {{/each}}

  ; Create file associations
  {{#each file_associations as |association| ~}}
    {{#each association.ext as |ext| ~}}
       !insertmacro APP_ASSOCIATE "{{ext}}" "{{or association.name ext}}" "{{association-description association.description ext}}" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0" "Open with ${PRODUCTNAME}" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
    {{/each}}
  {{/each}}

  ; Register deep links
  {{#each deep_link_protocols as |protocol| ~}}
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}" "URL Protocol" ""
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}" "" "URL:${BUNDLEID} protocol"
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}\DefaultIcon" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
    WriteRegStr SHCTX "Software\Classes\\{{protocol}}\shell\open\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
  {{/each}}

  ; Create uninstaller
  WriteUninstaller "$INSTDIR\uninstall.exe"

  ; Save $INSTDIR in registry for future installations
  WriteRegStr SHCTX "${MANUPRODUCTKEY}" "" $INSTDIR

  !if "${INSTALLMODE}" == "both"
    ; Save install mode to be selected by default for the next installation such as updating
    ; or when uninstalling
    WriteRegStr SHCTX "${UNINSTKEY}" $MultiUser.InstallMode 1
  !endif

  ; Remove old main binary if it doesn't match new main binary name
  ReadRegStr $OldMainBinaryName SHCTX "${UNINSTKEY}" "MainBinaryName"
  ${If} $OldMainBinaryName != ""
  ${AndIf} $OldMainBinaryName != "${MAINBINARYNAME}.exe"
    Delete "$INSTDIR\$OldMainBinaryName"
  ${EndIf}

  ; Save current MAINBINARYNAME for future updates
  WriteRegStr SHCTX "${UNINSTKEY}" "MainBinaryName" "${MAINBINARYNAME}.exe"

  ; Registry information for add/remove programs
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayName" "${PRODUCTNAME}"
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayIcon" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\""
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr SHCTX "${UNINSTKEY}" "Publisher" "${MANUFACTURER}"
  WriteRegStr SHCTX "${UNINSTKEY}" "InstallLocation" "$\"$INSTDIR$\""
  WriteRegStr SHCTX "${UNINSTKEY}" "UninstallString" "$\"$INSTDIR\uninstall.exe$\""
  WriteRegDWORD SHCTX "${UNINSTKEY}" "NoModify" "1"
  WriteRegDWORD SHCTX "${UNINSTKEY}" "NoRepair" "1"

  ${GetSize} "$INSTDIR" "/M=uninstall.exe /S=0K /G=0" $InstalledSize $InstalledFileCount $InstalledDirCount
  IntOp $InstalledSize $InstalledSize + ${ESTIMATEDSIZE}
  IntFmt $InstalledSize "0x%08X" $InstalledSize
  WriteRegDWORD SHCTX "${UNINSTKEY}" "EstimatedSize" "$InstalledSize"

  !if "${HOMEPAGE}" != ""
    WriteRegStr SHCTX "${UNINSTKEY}" "URLInfoAbout" "${HOMEPAGE}"
    WriteRegStr SHCTX "${UNINSTKEY}" "URLUpdateInfo" "${HOMEPAGE}"
    WriteRegStr SHCTX "${UNINSTKEY}" "HelpLink" "${HOMEPAGE}"
  !endif

  ; Create shortcuts according to user checkboxes (or defaults in silent/passive mode)
  ${If} $PassiveMode = 1
  ${OrIf} ${Silent}
    Call CreateOrUpdateStartMenuShortcut
    Call CreateOrUpdateDesktopShortcut
  ${Else}
    ${If} $DayweaveCreateStartMenu = 1
      Call CreateOrUpdateStartMenuShortcut
    ${EndIf}
    ${If} $DayweaveCreateDesktop = 1
      Call CreateOrUpdateDesktopShortcut
    ${EndIf}
  ${EndIf}

  !ifmacrodef NSIS_HOOK_POSTINSTALL
    !insertmacro NSIS_HOOK_POSTINSTALL
  !endif

  ; If user upgraded into a different folder, remove old binaries from the previous folder safely
  ; (non-recursive RMDir only removes the folder if completely empty) and update existing autostart/shortcuts.
  ${If} $PreviousInstallDir != ""
    Push $0
    Push $1
    StrLen $0 $PreviousInstallDir
    ${If} $0 > 3
      StrCpy $1 $PreviousInstallDir 1 -1
      ${If} $1 == "\"
        IntOp $0 $0 - 1
        StrCpy $PreviousInstallDir $PreviousInstallDir $0
      ${EndIf}
    ${EndIf}
    ${If} $PreviousInstallDir != $INSTDIR
      Delete "$PreviousInstallDir\${MAINBINARYNAME}.exe"
      Delete "$PreviousInstallDir\uninstall.exe"
      RMDir "$PreviousInstallDir"

      !insertmacro IsShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$PreviousInstallDir\${MAINBINARYNAME}.exe"
      Pop $ShortcutTargetMatches
      ${If} $ShortcutTargetMatches = 1
        !insertmacro SetShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
      ${EndIf}

      !insertmacro IsShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$PreviousInstallDir\${MAINBINARYNAME}.exe"
      Pop $ShortcutTargetMatches
      ${If} $ShortcutTargetMatches = 1
        !insertmacro SetShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
      ${EndIf}

      ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${DAYWEAVE_STARTUP_NAME}"
      ${If} $0 == '$\"$PreviousInstallDir\${MAINBINARYNAME}.exe$\" '
      ${OrIf} $0 == '$\"$PreviousInstallDir\${MAINBINARYNAME}.exe$\"'
      ${OrIf} $0 == "$PreviousInstallDir\${MAINBINARYNAME}.exe "
      ${OrIf} $0 == "$PreviousInstallDir\${MAINBINARYNAME}.exe"
        WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${DAYWEAVE_STARTUP_NAME}" '$\"$INSTDIR\${MAINBINARYNAME}.exe$\" '
      ${EndIf}
    ${EndIf}
    Pop $1
    Pop $0
  ${EndIf}

  ${If} $PassiveMode <> 1
  ${AndIfNot} ${Silent}
    Push $0
    Push $1
    ${If} $DayweaveAutostart = 1
      Push "${DAYWEAVE_STARTUP_NAME}"
      Call DayweaveGetStartupApprovedState
      Pop $1
      ${If} $1 == 0
        WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${DAYWEAVE_STARTUP_NAME}" '$\"$INSTDIR\${MAINBINARYNAME}.exe$\" '
        WriteRegStr HKCU "${MANUPRODUCTKEY}" "AutostartPreference" "1"
      ${EndIf}
    ${Else}
      ${If} $DayweaveInitialAutostart = 1
        ; If an existing registration was moved, the path was updated above.
        ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${DAYWEAVE_STARTUP_NAME}"
        ${If} $0 == '$\"$INSTDIR\${MAINBINARYNAME}.exe$\" '
        ${OrIf} $0 == '$\"$INSTDIR\${MAINBINARYNAME}.exe$\"'
        ${OrIf} $0 == "$INSTDIR\${MAINBINARYNAME}.exe "
        ${OrIf} $0 == "$INSTDIR\${MAINBINARYNAME}.exe"
          DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${DAYWEAVE_STARTUP_NAME}"
        ${EndIf}
      ${EndIf}
      WriteRegStr HKCU "${MANUPRODUCTKEY}" "AutostartPreference" "0"
    ${EndIf}
    Pop $1
    Pop $0
  ${EndIf}

  ; Advance automatically to Finish when installation succeeds; errors still stay on the log page.
  SetAutoClose true
SectionEnd

; Arguments passed with the `/ARGS` flag,
; forwarded to the app when it is started by the installer
Var LaunchArgs

Function .onInstSuccess
  ; Check for `/R` flag only in silent and passive installers because
  ; GUI installer has a toggle for the user to (re)start the app
  ${If} $PassiveMode = 1
  ${OrIf} ${Silent}
    ${GetOptions} $CMDLINE "/R" $LaunchArgs
    ${IfNot} ${Errors}
      ${GetOptions} $CMDLINE "/ARGS" $LaunchArgs
      nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" "$LaunchArgs"
    ${EndIf}
  ${EndIf}
FunctionEnd

Function un.onInit
  !insertmacro SetContext

  !if "${INSTALLMODE}" == "both"
    !insertmacro MULTIUSER_UNINIT
  !endif

  !if "${DISPLAYLANGUAGESELECTOR}" == "true"
    !insertmacro MUI_UNGETLANGUAGE
  !endif

  ${GetOptions} $CMDLINE "/P" $PassiveMode
  ${IfNot} ${Errors}
    StrCpy $PassiveMode 1
  ${EndIf}

  ${GetOptions} $CMDLINE "/UPDATE" $UpdateMode
  ${IfNot} ${Errors}
    StrCpy $UpdateMode 1
  ${EndIf}

  ; Delete app data without user interaction (e.g. in silent or passive mode),
  ; also pre-checks the `Delete app data` check box in interactive mode
  ${GetOptions} $CMDLINE "/DELETEAPPDATA" $DeleteAppDataCheckboxState
  ${IfNot} ${Errors}
    StrCpy $DeleteAppDataCheckboxState 1
  ${EndIf}
FunctionEnd

{{#if deep_link_protocols}}
; Command a deep link protocol is registered to open,
; used to check whether the protocol belongs to this app
Var DeepLinkCommand
{{/if}}

Section Uninstall

  !ifmacrodef NSIS_HOOK_PREUNINSTALL
    !insertmacro NSIS_HOOK_PREUNINSTALL
  !endif

  !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"

  ; Delete the app directory and its content from disk
  ; Copy main executable
  Delete "$INSTDIR\${MAINBINARYNAME}.exe"

  ; Delete resources
  {{#each resources}}
    Delete "$INSTDIR\\{{this.[1]}}"
  {{/each}}

  ; Delete external binaries
  {{#each binaries}}
    Delete "$INSTDIR\\{{this}}"
  {{/each}}

  ; Delete app associations
  {{#each file_associations as |association| ~}}
    {{#each association.ext as |ext| ~}}
      !insertmacro APP_UNASSOCIATE "{{ext}}" "{{or association.name ext}}"
    {{/each}}
  {{/each}}

  ; Delete deep links
  {{#each deep_link_protocols as |protocol| ~}}
    ReadRegStr $DeepLinkCommand SHCTX "Software\Classes\\{{protocol}}\shell\open\command" ""
    ${If} $DeepLinkCommand == "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
      DeleteRegKey SHCTX "Software\Classes\\{{protocol}}"
    ${EndIf}
  {{/each}}


  ; Delete uninstaller
  Delete "$INSTDIR\uninstall.exe"

  {{#each resources_ancestors}}
  RMDir /REBOOTOK "$INSTDIR\\{{this}}"
  {{/each}}
  RMDir "$INSTDIR"

  ; Remove shortcuts if not updating
  ${If} $UpdateMode <> 1
    !insertmacro DeleteAppUserModelId

    ; Remove start menu shortcut
    StrCpy $AppStartMenuFolder ""
    !insertmacro IsShortcutTarget "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $ShortcutTargetMatches
    ${If} $ShortcutTargetMatches = 1
      !insertmacro UnpinShortcut "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
      Delete "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
      RMDir "$SMPROGRAMS\$AppStartMenuFolder"
    ${EndIf}
    !insertmacro IsShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $ShortcutTargetMatches
    ${If} $ShortcutTargetMatches = 1
      !insertmacro UnpinShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk"
      Delete "$SMPROGRAMS\${PRODUCTNAME}.lnk"
    ${EndIf}

    ; Remove desktop shortcuts
    !insertmacro IsShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    Pop $ShortcutTargetMatches
    ${If} $ShortcutTargetMatches = 1
      !insertmacro UnpinShortcut "$DESKTOP\${PRODUCTNAME}.lnk"
      Delete "$DESKTOP\${PRODUCTNAME}.lnk"
    ${EndIf}
  ${EndIf}

  ; Remove registry information for add/remove programs
  !if "${INSTALLMODE}" == "both"
    DeleteRegKey SHCTX "${UNINSTKEY}"
  !else if "${INSTALLMODE}" == "perMachine"
    DeleteRegKey HKLM "${UNINSTKEY}"
  !else
    DeleteRegKey HKCU "${UNINSTKEY}"
  !endif

  ; Removes the Autostart entry for ${PRODUCTNAME} from the HKCU Run key if it exists.
  ; This ensures the program does not launch automatically after uninstallation if it exists.
  ; If it doesn't exist, it does nothing.
  ; We do this when not updating (to preserve the registry value on updates)
  ${If} $UpdateMode <> 1
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCTNAME}"
  ${EndIf}

  ; Delete app data if the checkbox is selected
  ; and if not updating
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    ; Clear the install location $INSTDIR from registry
    DeleteRegKey SHCTX "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty SHCTX "${MANUKEY}"

    ; Clear the install language from registry
    DeleteRegValue HKCU "${MANUPRODUCTKEY}" "Installer Language"
    DeleteRegKey /ifempty HKCU "${MANUPRODUCTKEY}"
    DeleteRegKey /ifempty HKCU "${MANUKEY}"

    SetShellVarContext current
    RmDir /r "$APPDATA\${BUNDLEID}"
    RmDir /r "$LOCALAPPDATA\${BUNDLEID}"
  ${EndIf}

  !ifmacrodef NSIS_HOOK_POSTUNINSTALL
    !insertmacro NSIS_HOOK_POSTUNINSTALL
  !endif

  ; Auto close if passive mode or updating
  ${If} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
    SetAutoClose true
  ${EndIf}
SectionEnd

!if "${INSTALLMODE}" == "both"
Function SetMultiUserInstallLocation
  ; MultiUser defaults to the installer's Program Files folder. Use the app's
  ; architecture when a native x64 installer contains a 32-bit application.
  !if "${ARCH}" == "x86"
    ${If} $MultiUser.InstallMode == "AllUsers"
      StrCpy $INSTDIR "$PROGRAMFILES32\${PRODUCTNAME}"
    ${EndIf}
  !endif

  Call RestorePreviousInstallLocation
FunctionEnd
!endif

Function RestorePreviousInstallLocation
  ; Install dir passed with `/D=` takes precedence
  ${If} $CmdLineInstallDir != ""
    StrCpy $INSTDIR $CmdLineInstallDir
    Return
  ${EndIf}

  ReadRegStr $PreviousInstallDir SHCTX "${MANUPRODUCTKEY}" ""
  StrCmp $PreviousInstallDir "" +2 0
    StrCpy $INSTDIR $PreviousInstallDir
FunctionEnd

Function SkipIfPassive
  ${IfThen} $PassiveMode = 1  ${|} Abort ${|}
FunctionEnd