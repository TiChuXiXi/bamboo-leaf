; Check supported Windows versions and ensure WebView2 is ready before BambooLeaf files are copied.
!include "WinVer.nsh"
!include "nsDialogs.nsh"

; Keep installer captions branded while the registry identity remains upgrade-compatible.
Caption "BambooLeaf 安装"
UninstallCaption "BambooLeaf 卸载"

!define BL_WEBVIEW_CLIENT "SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
!define BL_WEBVIEW_DOWNLOAD "https://developer.microsoft.com/microsoft-edge/webview2/"

Var BL_RuntimeVersion
Var BL_RuntimeCandidate
Var BL_DownloadResult
Var BL_InstallResult
Var BL_FailureReason
Var BL_WindowsMajor
Var BL_WindowsMinor

; The messages are used during setup, before the application or its translations are available.
LangString BL_PreflightTitle 2052 "安装前检查"
LangString BL_PreflightTitle 1033 "Installation prerequisites"
LangString BL_PreflightText 2052 "BambooLeaf 目前支持 Windows 10 和 Windows 11 64 位桌面版。$\r$\n$\r$\n点击下一步时，安装程序会检查系统和 Microsoft Edge WebView2 Runtime。若缺少运行时，将尝试联网从微软下载并安装。$\r$\n$\r$\n依赖就绪后，才能继续安装或升级 BambooLeaf。"
LangString BL_PreflightText 1033 "BambooLeaf currently supports 64-bit Windows 10 and Windows 11 desktop editions.$\r$\n$\r$\nWhen you click Next, setup checks Windows and the Microsoft Edge WebView2 Runtime. If the runtime is missing, setup attempts to download and install it from Microsoft.$\r$\n$\r$\nInstallation or upgrade continues once these prerequisites are ready."
LangString BL_UnsupportedWindows 2052 "BambooLeaf 目前仅支持 Windows 10 和 Windows 11（64 位桌面版）。请在受支持的系统上运行安装程序。"
LangString BL_UnsupportedWindows 1033 "BambooLeaf currently supports 64-bit Windows 10 and Windows 11 desktop editions only."
LangString BL_CheckingWebView 2052 "正在检查 Microsoft Edge WebView2 运行时..."
LangString BL_CheckingWebView 1033 "Checking the Microsoft Edge WebView2 Runtime..."
LangString BL_DownloadingWebView 2052 "未检测到 WebView2，正在从微软下载并安装..."
LangString BL_DownloadingWebView 1033 "WebView2 was not found. Downloading and installing it from Microsoft..."
LangString BL_DownloadFailed 2052 "WebView2 下载失败：$BL_DownloadResult。请检查网络和代理设置。"
LangString BL_DownloadFailed 1033 "WebView2 download failed: $BL_DownloadResult. Check the network and proxy settings."
LangString BL_InstallFailed 2052 "WebView2 安装未完成，退出状态：$BL_InstallResult。"
LangString BL_InstallFailed 1033 "WebView2 installation did not finish. Exit status: $BL_InstallResult."
LangString BL_RuntimeMissing 2052 "安装后仍未检测到 WebView2。请重新启动电脑后重试。"
LangString BL_RuntimeMissing 1033 "WebView2 was not detected after installation. Restart the PC and try again."
LangString BL_WebViewHelp 2052 "$BL_FailureReason$\r$\n本次 BambooLeaf 安装未继续。$\r$\n$\r$\n1. 请检查网络后重新运行本安装程序。$\r$\n2. 如果当前电脑无法联网，可在另一台联网电脑打开微软下载页面，下载适用于 x64 的 Evergreen 独立安装程序。$\r$\n3. 将安装程序拷贝到此电脑并运行，完成后重新运行 BambooLeaf 安装程序。$\r$\n$\r$\n下载页面：https://developer.microsoft.com/microsoft-edge/webview2/$\r$\n$\r$\n是否现在打开下载页面？"
LangString BL_WebViewHelp 1033 "$BL_FailureReason$\r$\nThis BambooLeaf installation did not continue.$\r$\n$\r$\n1. Check your network connection and run this installer again.$\r$\n2. If this PC is offline, open the Microsoft download page on another PC and download the x64 Evergreen standalone installer.$\r$\n3. Copy and run it on this PC, then run the BambooLeaf installer again.$\r$\n$\r$\nDownload page: https://developer.microsoft.com/microsoft-edge/webview2/$\r$\n$\r$\nOpen the download page now?"

; Register the prerequisite page before Tauri's upgrade page, which can uninstall an older version.
Page custom BL_CreatePreflight BL_ValidatePreflight

; Reads the machine and current-user runtime registration. Returns its version in BL_RuntimeVersion;
; reads the registry in both views and restores NSIS's default 32-bit view.
Function BL_DetectWebView
  StrCpy $BL_RuntimeVersion ""
  SetRegView 32
  ReadRegStr $BL_RuntimeCandidate HKLM "${BL_WEBVIEW_CLIENT}" "pv"
  ${If} $BL_RuntimeCandidate != ""
  ${AndIf} $BL_RuntimeCandidate != "0.0.0.0"
    StrCpy $BL_RuntimeVersion $BL_RuntimeCandidate
  ${EndIf}
  ${If} $BL_RuntimeVersion == ""
    ReadRegStr $BL_RuntimeCandidate HKCU "${BL_WEBVIEW_CLIENT}" "pv"
    ${If} $BL_RuntimeCandidate != ""
    ${AndIf} $BL_RuntimeCandidate != "0.0.0.0"
      StrCpy $BL_RuntimeVersion $BL_RuntimeCandidate
    ${EndIf}
  ${EndIf}
  ${If} $BL_RuntimeVersion == ""
  ${AndIf} ${RunningX64}
    SetRegView 64
    ReadRegStr $BL_RuntimeCandidate HKCU "${BL_WEBVIEW_CLIENT}" "pv"
    ${If} $BL_RuntimeCandidate != ""
    ${AndIf} $BL_RuntimeCandidate != "0.0.0.0"
      StrCpy $BL_RuntimeVersion $BL_RuntimeCandidate
    ${EndIf}
    SetRegView 32
  ${EndIf}
FunctionEnd

; The shared prerequisite check takes no parameters and installs only the required Microsoft runtime.
; Failure aborts the current page or section. Silent failure also returns a nonzero status.
!macro BL_CHECK_PREREQUISITES
  ${WinVerGetMajor} $BL_WindowsMajor
  ${WinVerGetMinor} $BL_WindowsMinor
  ${If} $BL_WindowsMajor != 10
  ${OrIf} $BL_WindowsMinor != 0
  ${OrIf} ${IsServerOS}
  ${OrIfNot} ${RunningX64}
    IfSilent bl_unsupported_silent
    MessageBox MB_OK|MB_ICONSTOP "$(BL_UnsupportedWindows)"
  bl_unsupported_silent:
    SetErrorLevel 1
    Abort
  ${EndIf}

  DetailPrint "$(BL_CheckingWebView)"
  Call BL_DetectWebView
  ${If} $BL_RuntimeVersion == ""
    DetailPrint "$(BL_DownloadingWebView)"
    InitPluginsDir
    NSISdl::download "https://go.microsoft.com/fwlink/p/?LinkId=2124703" "$PLUGINSDIR\BambooLeaf-WebView2Setup.exe"
    Pop $BL_DownloadResult
    StrCpy $BL_FailureReason "$(BL_DownloadFailed)"
    ${If} $BL_DownloadResult == "success"
      StrCpy $BL_InstallResult "unknown"
      ClearErrors
      ExecWait '"$PLUGINSDIR\BambooLeaf-WebView2Setup.exe" /silent /install' $BL_InstallResult
      StrCpy $BL_FailureReason "$(BL_InstallFailed)"
      ${IfNot} ${Errors}
      ${AndIf} $BL_InstallResult == 0
        Call BL_DetectWebView
        StrCpy $BL_FailureReason "$(BL_RuntimeMissing)"
      ${EndIf}
    ${EndIf}
    ${If} $BL_RuntimeVersion == ""
      IfSilent bl_runtime_silent
      MessageBox MB_YESNO|MB_ICONEXCLAMATION "$(BL_WebViewHelp)" IDYES bl_open_webview IDNO bl_runtime_silent
    bl_open_webview:
      ExecShell "open" "${BL_WEBVIEW_DOWNLOAD}"
    bl_runtime_silent:
      SetErrorLevel 1
      Abort
    ${EndIf}
  ${EndIf}
  SetErrorLevel 0
!macroend

; Displays requirements before any upgrade action. Takes no parameters and creates one installer page.
Function BL_CreatePreflight
  !insertmacro MUI_HEADER_TEXT "$(BL_PreflightTitle)" "$(BL_CheckingWebView)"
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}
  ${NSD_CreateLabel} 0 8u 100% 100u "$(BL_PreflightText)"
  Pop $0
  nsDialogs::Show
FunctionEnd

; Checks requirements when the user continues. Abort keeps the user on this page for a retry.
Function BL_ValidatePreflight
  !insertmacro BL_CHECK_PREREQUISITES
FunctionEnd

; Silent installers skip custom pages, so recheck immediately before copying application files.
!macro NSIS_HOOK_PREINSTALL
  !insertmacro BL_CHECK_PREREQUISITES
!macroend

; Change displayed product names after Tauri has captured the original upgrade registry keys.
!macro NSIS_HOOK_PREFINISHPAGE
  !define /redef PRODUCTNAME "BambooLeaf"
  Name "BambooLeaf"
!macroend
