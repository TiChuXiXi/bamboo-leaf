; Copyright 2019-2024 Tauri Programme within The Commons Conservancy
; SPDX-License-Identifier: MIT
; Adapted from Tauri CLI 2.13.0 (9379ff12ec0d87b969bb3e845acc5e34f19f5b31).
; Custom page asking the user whether to reinstall or uninstall,
; only shown if a previous installation was detected.
;
; The page itself is declared in `installer.nsi` with
; `Page custom PageReinstall PageLeaveReinstall`.
;
; `installer.nsi` also calls `FindWixInstall` from `.onInit`, to compare
; against the same installation this page would when it is skipped.

; Which radio button was selected the last time the page was shown,
; 1 for the first option and 2 for the second one
Var ReinstallPageCheck

; An eligible directory contains a registered BambooLeaf NSIS installation.
; The selection flag is set only when setup will replace files in that directory.
Var BL_UpgradeDirectory
Var BL_DirectUpgrade

LangString BL_UpgradeTitle 2052 "更新 BambooLeaf"
LangString BL_UpgradeTitle 1033 "Update BambooLeaf"
LangString BL_UpgradeHint 2052 "选择如何更新已安装的 BambooLeaf。"
LangString BL_UpgradeHint 1033 "Choose how to update BambooLeaf."
LangString BL_UpgradeMessage 2052 "检测到已安装 BambooLeaf $ExistingVersion。可以直接在原目录更新，保留设置和项目文件。"
LangString BL_UpgradeMessage 1033 "BambooLeaf $ExistingVersion is installed. Update in its current folder to keep your settings and project files."
LangString BL_UpgradeDirect 2052 "直接更新（推荐）"
LangString BL_UpgradeDirect 1033 "Update in place (recommended)"
LangString BL_UpgradeClean 2052 "卸载旧版后重新安装"
LangString BL_UpgradeClean 1033 "Uninstall the old version and reinstall"

; Text of the page controls
Var ReinstallMessage
Var ReinstallFirstOptionText
Var ReinstallSecondOptionText

; Header subtext shown when upgrading or downgrading
Var ChooseHowToInstallText

; Window handles of the page controls
Var ReinstallDialog
Var ReinstallLabel
Var ReinstallFirstOption
Var ReinstallSecondOption

; State of the first radio button, `${BST_CHECKED}` when the user
; selected the first option and 0 when they selected the second one
Var ReinstallSelection

; Values read while looking for a previous WiX installation
Var WixSearchIndex
Var WixSearchKey
Var WixDisplayName
Var WixPublisher
Var WixUninstallString
Var WixMsiexecOffset

; Uninstall registry key of the previous WiX installation `FindWixInstall` found,
; empty if there is none
Var WixSearchResult

; Values of our own uninstall registry key, used to detect a previous
; installation and to compare its version with the one we are installing
Var ExistingUninstallKeyValue
Var ExistingUninstallString

; Whether the previous installation is an `$(older)` or an `$(unknown)` version,
; interpolated into the `olderOrUnknownVersionInstalled` language string
Var ExistingVersionKind

; Command used to uninstall the previous installation and its exit code
Var UninstallCommand
Var UninstallExitCode

; Looks for a previous WiX installation and sets `$WixSearchResult` to its
; uninstall registry key, or to an empty string if there is none.
;
; A WiX installer stores the installation info in registry
; using a UUID and so we have to loop through all keys under
; `HKLM\${WINDOWSUNINSTKEY}`
; and check if `DisplayName` and `Publisher` keys match ${PRODUCTNAME} and ${MANUFACTURER}
;
; This has a potential issue that there maybe another installation that matches
; our ${PRODUCTNAME} and ${MANUFACTURER} but wasn't installed by our WiX installer,
; however, this should be fine since the user will have to confirm the uninstallation
; and they can chose to abort it if doesn't make sense.
Function FindWixInstall
  StrCpy $WixSearchResult ""
  StrCpy $WixSearchIndex 0
  wix_loop:
    EnumRegKey $WixSearchKey HKLM "${WINDOWSUNINSTKEY}" $WixSearchIndex
    StrCmp $WixSearchKey "" wix_loop_done ; Exit loop if there is no more keys to loop on
    IntOp $WixSearchIndex $WixSearchIndex + 1
    ReadRegStr $WixDisplayName HKLM "${WINDOWSUNINSTKEY}\$WixSearchKey" "DisplayName"
    ReadRegStr $WixPublisher HKLM "${WINDOWSUNINSTKEY}\$WixSearchKey" "Publisher"
    StrCmp "$WixDisplayName$WixPublisher" "${PRODUCTNAME}${MANUFACTURER}" 0 wix_loop
    ; Only installations that are uninstalled through `msiexec` were installed by WiX
    ReadRegStr $WixUninstallString HKLM "${WINDOWSUNINSTKEY}\$WixSearchKey" "UninstallString"
    ${StrCase} $WixUninstallString $WixUninstallString "L"
    ${StrLoc} $WixMsiexecOffset $WixUninstallString "msiexec" ">"
    StrCmp $WixMsiexecOffset 0 0 wix_loop_done
    StrCpy $WixSearchResult "${WINDOWSUNINSTKEY}\$WixSearchKey"
  wix_loop_done:
FunctionEnd

; Finds and displays maintenance options for the registered installation.
; Returns no value and initializes the page handles and upgrade state used by its leave callback.
Function PageReinstall
  StrCpy $BL_UpgradeDirectory ""
  StrCpy $WixUninstallKey ""
  ; Uninstall previous WiX installation if exists
  Call FindWixInstall
  ${If} $WixSearchResult != ""
    StrCpy $WixUninstallKey "$WixSearchResult"
    Goto compare_version
  ${EndIf}

  ; Check if there is an existing installation, if not, abort the reinstall page
  ReadRegStr $ExistingUninstallKeyValue SHCTX "${UNINSTKEY}" ""
  ReadRegStr $ExistingUninstallString SHCTX "${UNINSTKEY}" "UninstallString"
  ${IfThen} "$ExistingUninstallKeyValue$ExistingUninstallString" == "" ${|} Abort ${|}

  ; Compare this installar version with the existing installation
  ; and modify the messages presented to the user accordingly
  compare_version:
  StrCpy $ExistingVersionKind "$(older)"
  ${If} $WixUninstallKey != ""
    ReadRegStr $ExistingVersion HKLM "$WixUninstallKey" "DisplayVersion"
  ${Else}
    ReadRegStr $ExistingVersion SHCTX "${UNINSTKEY}" "DisplayVersion"
  ${EndIf}
  ${IfThen} $ExistingVersion == "" ${|} StrCpy $ExistingVersionKind "$(unknown)" ${|}
  ; TODO(v3): only kept for custom language files that interpolate `$R4`
  StrCpy $R4 "$ExistingVersionKind"

  nsis_tauri_utils::SemverCompare "${VERSION}" $ExistingVersion
  Pop $VersionCompareResult

  ; Read the install choice header through `$ChooseHowToInstallText` so a custom language
  ; file that only defines the misspelled `choowHowToInstall` still shows its own text
  ; TODO(v3): remove the `choowHowToInstall` fallback
  StrCpy $ChooseHowToInstallText "$(chooseHowToInstall)"
  ${IfThen} $ChooseHowToInstallText == "" ${|} StrCpy $ChooseHowToInstallText "$(choowHowToInstall)" ${|}

  ; Only offer the direct-update default to a known older release with the same NSIS layout
  ; and main binary. WiX, broken registrations and legacy binary names keep the original flow.
  ${If} $VersionCompareResult = 1
  ${AndIf} $ExistingVersion != ""
  ${AndIf} $WixUninstallKey == ""
    ReadRegStr $0 SHCTX "${MANUPRODUCTKEY}" ""
    ReadRegStr $1 SHCTX "${UNINSTKEY}" "MainBinaryName"
    ${If} $0 != ""
    ${AndIf} $1 == "${MAINBINARYNAME}.exe"
    ${AndIf} $ExistingUninstallString == '$\"$0\uninstall.exe$\"'
    ${AndIf} ${FileExists} "$0\${MAINBINARYNAME}.exe"
    ${AndIf} ${FileExists} "$0\uninstall.exe"
      StrCpy $BL_UpgradeDirectory $0
    ${EndIf}
  ${EndIf}

  ; Reinstalling the same version
  ${If} $VersionCompareResult = 0
    StrCpy $ReinstallMessage "$(alreadyInstalledLong)"
    StrCpy $ReinstallFirstOptionText "$(addOrReinstall)"
    StrCpy $ReinstallSecondOptionText "$(uninstallApp)"
    !insertmacro MUI_HEADER_TEXT "$(alreadyInstalled)" "$(chooseMaintenanceOption)"
  ; Upgrading
  ${ElseIf} $VersionCompareResult = 1
    ${If} $BL_UpgradeDirectory != ""
      StrCpy $ReinstallMessage "$(BL_UpgradeMessage)"
      StrCpy $ReinstallFirstOptionText "$(BL_UpgradeDirect)"
      StrCpy $ReinstallSecondOptionText "$(BL_UpgradeClean)"
      !insertmacro MUI_HEADER_TEXT "$(BL_UpgradeTitle)" "$(BL_UpgradeHint)"
    ${Else}
      StrCpy $ReinstallMessage "$(olderOrUnknownVersionInstalled)"
      StrCpy $ReinstallFirstOptionText "$(uninstallBeforeInstalling)"
      StrCpy $ReinstallSecondOptionText "$(dontUninstall)"
      !insertmacro MUI_HEADER_TEXT "$(alreadyInstalled)" "$ChooseHowToInstallText"
    ${EndIf}
  ; Downgrading
  ${ElseIf} $VersionCompareResult = -1
    StrCpy $ReinstallMessage "$(newerVersionInstalled)"
    StrCpy $ReinstallFirstOptionText "$(uninstallBeforeInstalling)"
    !if "${ALLOWDOWNGRADES}" == "true"
      StrCpy $ReinstallSecondOptionText "$(dontUninstall)"
    !else
      StrCpy $ReinstallSecondOptionText "$(dontUninstallDowngrade)"
    !endif
    !insertmacro MUI_HEADER_TEXT "$(alreadyInstalled)" "$ChooseHowToInstallText"
  ${Else}
    Abort
  ${EndIf}

  ; Skip showing the page if passive
  ;
  ; Note that we don't call this earlier at the beginning
  ; of this function because we need to populate some variables
  ; related to current installed version if detected and whether
  ; we are downgrading or not.
  ${If} $PassiveMode = 1
    Call PageLeaveReinstall
  ${Else}
    nsDialogs::Create 1018
    Pop $ReinstallDialog
    ${IfThen} $(^RTL) = 1 ${|} nsDialogs::SetRTL $(^RTL) ${|}

    ; Dialog units scale with the installer font. Reserve space for Chinese glyph descenders.
    ${NSD_CreateLabel} 0 0 100% 36u $ReinstallMessage
    Pop $ReinstallLabel

    ${NSD_CreateRadioButton} 30u 50u -30u 14u $ReinstallFirstOptionText
    Pop $ReinstallFirstOption
    ${NSD_OnClick} $ReinstallFirstOption PageReinstallUpdateSelection

    ${NSD_CreateRadioButton} 30u 70u -30u 14u $ReinstallSecondOptionText
    Pop $ReinstallSecondOption
    ; Disable this radio button if downgrading and downgrades are disabled
    !if "${ALLOWDOWNGRADES}" == "false"
      ${IfThen} $VersionCompareResult = -1 ${|} EnableWindow $ReinstallSecondOption 0 ${|}
    !endif
    ${NSD_OnClick} $ReinstallSecondOption PageReinstallUpdateSelection

    ; Check the first radio button if this the first time
    ; we enter this page or if the second button wasn't
    ; selected the last time we were on this page
    ${If} $ReinstallPageCheck <> 2
      SendMessage $ReinstallFirstOption ${BM_SETCHECK} ${BST_CHECKED} 0
    ${Else}
      SendMessage $ReinstallSecondOption ${BM_SETCHECK} ${BST_CHECKED} 0
    ${EndIf}

    ${NSD_SetFocus} $ReinstallFirstOption
    nsDialogs::Show
  ${EndIf}
FunctionEnd

Function PageReinstallUpdateSelection
  ${NSD_GetState} $ReinstallFirstOption $ReinstallSelection
  ${If} $ReinstallSelection == ${BST_CHECKED}
    StrCpy $ReinstallPageCheck 1
  ${Else}
    StrCpy $ReinstallPageCheck 2
  ${EndIf}
FunctionEnd

; Applies the selected maintenance route. May run the registered uninstaller only for that route.
Function PageLeaveReinstall
  StrCpy $BL_DirectUpgrade 0
  ${NSD_GetState} $ReinstallFirstOption $ReinstallSelection

  ; If migrating from Wix, always uninstall
  ${If} $WixUninstallKey != ""
    Goto reinst_uninstall
  ${EndIf}

  ; In update mode, always proceeds without uninstalling
  ${If} $UpdateMode = 1
    Goto reinst_done
  ${EndIf}

  ; The first option for a verified NSIS upgrade is an overwrite of the known installation.
  ${If} $BL_UpgradeDirectory != ""
    ${If} $ReinstallSelection = 1
    ${OrIf} $PassiveMode = 1
      StrCpy $INSTDIR $BL_UpgradeDirectory
      StrCpy $BL_DirectUpgrade 1
      Goto reinst_done
    ${EndIf}
    Goto reinst_uninstall
  ${EndIf}

  ${If} $VersionCompareResult = 0  ; Same version, proceed
    ${If} $ReinstallSelection = 1  ; User chose to add/reinstall
      Goto reinst_done
    ${Else}                        ; User chose to uninstall
      Goto reinst_uninstall
    ${EndIf}
  ${ElseIf} $VersionCompareResult = 1 ; Upgrading
    ${If} $ReinstallSelection = 1  ; User chose to uninstall
      Goto reinst_uninstall
    ${Else}
      Goto reinst_done             ; User chose NOT to uninstall
    ${EndIf}
  ${ElseIf} $VersionCompareResult = -1 ; Downgrading
    ${If} $ReinstallSelection = 1  ; User chose to uninstall
      Goto reinst_uninstall
    ${Else}
      Goto reinst_done             ; User chose NOT to uninstall
    ${EndIf}
  ${EndIf}

  reinst_uninstall:
    HideWindow
    ClearErrors

    ${If} $WixUninstallKey != ""
      ReadRegStr $UninstallCommand HKLM "$WixUninstallKey" "UninstallString"
      ExecWait '$UninstallCommand' $UninstallExitCode
    ${Else}
      ReadRegStr $PreviousInstallDir SHCTX "${MANUPRODUCTKEY}" ""
      ReadRegStr $UninstallCommand SHCTX "${UNINSTKEY}" "UninstallString"
      ${IfThen} $UpdateMode = 1 ${|} StrCpy $UninstallCommand "$UninstallCommand /UPDATE" ${|} ; append /UPDATE
      ${IfThen} $PassiveMode = 1 ${|} StrCpy $UninstallCommand "$UninstallCommand /P" ${|} ; append /P
      StrCpy $UninstallCommand "$UninstallCommand _?=$PreviousInstallDir" ; append uninstall directory
      ExecWait '$UninstallCommand' $UninstallExitCode
    ${EndIf}

    BringToFront

    ${IfThen} ${Errors} ${|} StrCpy $UninstallExitCode 2 ${|} ; ExecWait failed, set fake exit code

    ${If} $UninstallExitCode <> 0
    ${OrIf} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
      ; User cancelled wix uninstaller? return to select un/reinstall page
      ${If} $WixUninstallKey != ""
      ${AndIf} $UninstallExitCode = 1602
        Abort
      ${EndIf}

      ; User cancelled NSIS uninstaller? return to select un/reinstall page
      ${If} $UninstallExitCode = 1
        Abort
      ${EndIf}

      ; Other errors? show generic error message and return to select un/reinstall page
      MessageBox MB_ICONEXCLAMATION "$(unableToUninstall)"
      Abort
    ${EndIf}

    ; The NSIS uninstaller was run in place (`_?=`), so it cannot delete itself
    ; and the install directory, clean them up here once the uninstall succeeded
    ; https://nsis.sourceforge.io/Docs/Chapter3.html#:~:text=path%20contains%20spaces.-,3.2.3%20Examples,-installer.exe%20/NCRC
    ${If} $WixUninstallKey == ""
    ${AndIf} $PreviousInstallDir != ""
      Delete "$PreviousInstallDir\uninstall.exe"
      RMDir "$PreviousInstallDir"
    ${EndIf}
  reinst_done:
FunctionEnd

; Skips directory selection for an in-place upgrade. Other installs use Tauri's normal page rules.
Function BL_SkipDirectoryForUpgrade
  ${IfThen} $BL_DirectUpgrade = 1 ${|} Abort ${|}
  Call SkipIfPassive
FunctionEnd
